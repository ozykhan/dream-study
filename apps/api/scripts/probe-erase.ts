// Compares two ways to remove something from a marked area on fal, with real calls (about $0.08 to $0.10):
//   1. FLUX Erase (fal-ai/flux-pro/v1/erase, about $0.03): Black Forest Labs' removal model. It takes
//      the image and the mask and no prompt.
//   2. FLUX.1 Fill [pro] ($0.05): what the app uses today, with the prompt it wrote on 2026-12-06.
// The case is the removal that kept failing on 2026-12-06: a tea branch drawn in ink with a faint
// leaf and faint words above it, and the visitor's own brush stroke over them. Both models get the
// same crop and mask, cut by the app's own code (regions.ts), and each answer is pasted back the
// way the app does it. For each: the size fal answered at, how many pixels inside the marks are
// still darker than the paper (faint marks and ink), and how much changed outside the mask.
// Writes evals/results/probe-erase-<date>.json and the crop, mask, answers and results to
// evals/results/probe-erase-<date>/. Run on a machine with FAL_KEY in .env:
//   npm run probe:erase                      (downloads the image from the live app; that is free)
//   npm run probe:erase -- --image file.jpg  (uses a local copy instead)
//   npm run probe:erase -- --only erase      (or fill)

import path from 'node:path';
import { Clock, Effect } from 'effect';
import sharp from 'sharp';
import type { Mark } from '@dream-study/contract/marks';
import { MASK_MODELS } from '@dream-study/contract/models';
import { isModelError } from '../src/errors';
import { decodeDataUri, Fal } from '../src/fal';
import { makeDir, readBytes, writeBytes, writeJsonFile } from '../src/files';
import { maskEditPrompt } from '../src/prompts';
import { cutRegion, FEATHER, GROW, growMask, imageSize, maskBounds, paintMarks, pasteBack, planCrop, pointRadius, type Mask } from '../src/regions';
import { requireSet, runScript, ScriptError, SomeFailed } from './runtime';

/** The image the removal was tried on, as the live app serves it (images need no access code). */
const IMAGE_URL = 'https://dream-study-vercel-proxy.vercel.app/api/images/75872973-bfbd-4c19-ae31-33fbf7a363c2';
/** The visitor's marks on it: one medium brush stroke over the faint leaf and words, and a small dab below. */
const MARKS: Mark[] = [
  {
    tool: 'brush',
    size: 0.06,
    points: [
      [0.5017, 0.3155], [0.4977, 0.3188], [0.4938, 0.3214], [0.4911, 0.3247], [0.4885, 0.328], [0.4859, 0.332], [0.4832, 0.3353], [0.4819, 0.3392],
      [0.4819, 0.3438], [0.4845, 0.3471], [0.4885, 0.3498], [0.4918, 0.3524], [0.4924, 0.3564], [0.4924, 0.361], [0.4918, 0.3649], [0.4878, 0.3669],
      [0.4839, 0.3676], [0.4799, 0.3682], [0.476, 0.3689], [0.472, 0.3682], [0.4681, 0.3669], [0.4641, 0.3663], [0.4595, 0.3656], [0.4568, 0.3623],
      [0.4595, 0.3583], [0.4621, 0.3544], [0.4608, 0.359], [0.4588, 0.363], [0.4568, 0.3669], [0.4549, 0.3709], [0.4536, 0.3755], [0.4522, 0.3801],
      [0.4516, 0.3841], [0.4509, 0.388], [0.4496, 0.392], [0.4489, 0.3959], [0.4483, 0.3999], [0.447, 0.4038], [0.4456, 0.4078],
    ],
  },
  { tool: 'brush', size: 0.03, points: [[0.447, 0.444], [0.447, 0.4486], [0.447, 0.4533], [0.4476, 0.4572]] },
];
/** What the agent wrote for the marked area that day. */
const FILL_PROMPT = 'plain cream paper background';
const ERASE = { endpoint: 'fal-ai/flux-pro/v1/erase', listUsd: 0.03 };

type Check = { name: string; ok: boolean; ms?: number; costUsd: number; detail: unknown };
const round = (n: number, places = 3) => Number(n.toFixed(places));

function errorDetail(err: unknown) {
  if (isModelError(err)) return { code: err.code, status: err.status, billed: err.billed, message: err.detail || err.message };
  return { message: String((err as Error)?.message ?? err) };
}

const flag = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? '') : null;
};

const rgbOf = (bytes: Uint8Array, w: number, h: number) => Effect.tryPromise(() => sharp(bytes).resize(w, h, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer());

/**
 * What is left inside the marks: pixels darker than the paper around them by more than 6 (a faint
 * ghost), 20 and 60 (ink) levels of 255. The paper's level is the median of the crop.
 */
function leftInside(rgb: Buffer, painted: Mask, box: { left: number; top: number; width: number; height: number }) {
  const lum = (i: number) => 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] + 0.114 * rgb[i * 3 + 2];
  const levels: number[] = [];
  for (let y = box.top; y < box.top + box.height; y += 3) for (let x = box.left; x < box.left + box.width; x += 3) levels.push(lum(y * painted.width + x));
  levels.sort((a, b) => a - b);
  const paper = levels[Math.floor(levels.length / 2)];
  let marked = 0;
  let faint = 0;
  let mid = 0;
  let ink = 0;
  for (let i = 0; i < painted.data.length; i++) {
    if (painted.data[i] < 128) continue;
    marked++;
    const d = paper - lum(i);
    if (d > 6) faint++;
    if (d > 20) mid++;
    if (d > 60) ink++;
  }
  return { paper: round(paper, 1), markedPixels: marked, faint, mid, ink, inkShare: round(ink / marked), faintShare: round(faint / marked) };
}

/** Mean colour difference (0 to 255) between two images outside the mask, inside the crop. */
function changedOutside(a: Buffer, b: Buffer, mask: Mask, box: { left: number; top: number; width: number; height: number }) {
  let sum = 0;
  let n = 0;
  for (let y = box.top; y < box.top + box.height; y++)
    for (let x = box.left; x < box.left + box.width; x++) {
      const i = y * mask.width + x;
      if (mask.data[i] >= 128) continue;
      sum += (Math.abs(a[i * 3] - b[i * 3]) + Math.abs(a[i * 3 + 1] - b[i * 3 + 1]) + Math.abs(a[i * 3 + 2] - b[i * 3 + 2])) / 3;
      n++;
    }
  return round(n ? sum / n : 0, 2);
}

const program = Effect.gen(function* () {
  yield* requireSet('FAL_KEY');
  const fal = yield* Fal;
  const only = flag('--only');
  if (only !== null && only !== 'erase' && only !== 'fill') return yield* new ScriptError({ message: '--only takes erase or fill' });
  const file = flag('--image');
  const ranAt = new Date().toISOString();
  const dir = path.join('evals', 'results', `probe-erase-${ranAt.slice(0, 10)}`);
  yield* makeDir(dir);
  const save = (name: string, bytes: Uint8Array) => writeBytes(path.join(dir, name), bytes).pipe(Effect.as(path.join(dir, name)));

  // The image: a local file, or the live app's copy. Nothing is spent before it is in hand.
  const source = file
    ? Buffer.from(yield* readBytes(file))
    : yield* Effect.tryPromise({
        try: async () => {
          const res = await fetch(IMAGE_URL, { signal: AbortSignal.timeout(30_000) });
          if (!res.ok) throw new Error(`the live app answered ${res.status}`);
          return Buffer.from(await res.arrayBuffer());
        },
        catch: (err) => new ScriptError({ message: `Could not download the image (${String((err as Error).message)}). Pass a copy with --image <file>. Nothing was spent.` }),
      });
  const { width, height } = yield* imageSize(source);
  const short = Math.min(width, height);
  const painted = yield* paintMarks(MARKS, width, height, pointRadius('object'));
  const grown = yield* growMask(painted, GROW * short);
  const bounds = maskBounds(grown);
  if (!bounds) return yield* new ScriptError({ message: 'The marks cover nothing on this image. Nothing was spent.' });
  const crop = planCrop(bounds, width, height);
  const box = { left: crop.left, top: crop.top, width: crop.width, height: crop.height };
  const cut = yield* cutRegion(source, grown, crop);
  const sourceRgb = yield* rgbOf(source, width, height);
  const view = (bytes: Uint8Array) => Effect.tryPromise(() => sharp(bytes).extract(box).resize(crop.width * 2, crop.height * 2, { kernel: 'lanczos3' }).jpeg({ quality: 90 }).toBuffer());
  yield* save('0-source.jpg', source);
  yield* save('0-source-view.jpg', yield* view(source));
  yield* save('1-sent.jpg', decodeDataUri(cut.imageUri)!);
  yield* save('2-mask.png', decodeDataUri(cut.maskUri)!);
  const before = leftInside(sourceRgb, painted, box);
  const checks: Check[] = [];

  const attempt = (name: string, slug: string, listUsd: number, call: Effect.Effect<{ bytes: Buffer; ms: number; requestId?: string }, unknown>, about: Record<string, unknown>) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis;
      const check = yield* call.pipe(
        Effect.flatMap((out) =>
          Effect.gen(function* () {
            const ms = (yield* Clock.currentTimeMillis) - started;
            const meta = yield* Effect.tryPromise(() => sharp(out.bytes).metadata());
            const result = yield* pasteBack(source, out.bytes, grown, crop, FEATHER * short);
            const resultRgb = yield* rgbOf(result, width, height);
            const files = [yield* save(`${slug}-3-answer.${meta.format ?? 'bin'}`, out.bytes), yield* save(`${slug}-4-result.jpg`, result), yield* save(`${slug}-5-view.jpg`, yield* view(result))];
            const after = leftInside(resultRgb, painted, box);
            return {
              name,
              // The answer has the crop's shape, and less is left inside the marks than before.
              ok: !!meta.width && !!meta.height && Math.abs(meta.width / meta.height - crop.outW / crop.outH) < 0.02 && after.ink < before.ink,
              ms,
              costUsd: listUsd,
              detail: {
                ...about,
                crop: `${crop.width}x${crop.height} at ${crop.left},${crop.top}, sent at ${crop.outW}x${crop.outH}`,
                answeredAt: `${meta.width}x${meta.height}`,
                falMs: out.ms,
                requestId: out.requestId,
                insideMarksBefore: before,
                insideMarksAfter: after,
                changedOutsideMask: changedOutside(sourceRgb, resultRgb, grown, box),
                files,
              },
            } satisfies Check;
          }),
        ),
        Effect.catch((err) => Effect.succeed<Check>({ name, ok: false, costUsd: isModelError(err) && err.billed ? listUsd : 0, detail: { ...about, ...errorDetail(err) } })),
      );
      checks.push(check);
    });

  if (only !== 'fill') {
    // dilate_pixels 0: the app's mask is already grown past the marks.
    const input = { image_url: cut.imageUri, mask_url: cut.maskUri, dilate_pixels: 0, output_format: 'jpeg', sync_mode: true };
    yield* attempt('FLUX Erase', 'erase', ERASE.listUsd, fal.run({ endpoint: ERASE.endpoint, input, timeoutMs: 180_000 }), { endpoint: ERASE.endpoint, dilatePixels: 0 });
  }
  if (only !== 'erase') {
    const model = 'flux-fill-pro' as const;
    const prompt = maskEditPrompt(model, FILL_PROMPT);
    yield* attempt(
      'FLUX.1 Fill [pro]',
      'fill',
      MASK_MODELS[model].pricePerImageUsd,
      fal.maskEdit({ model, prompt, imageUri: cut.imageUri, maskUri: cut.maskUri, width: crop.outW, height: crop.outH, timeoutMs: 180_000 }),
      { endpoint: MASK_MODELS[model].endpoint, prompt },
    );
  }

  const report = { ranAt, image: file ?? IMAGE_URL, size: `${width}x${height}`, spentUsd: round(checks.reduce((s, c) => s + c.costUsd, 0), 4), note: 'Costs are list prices; fal returns none with an answer.', checks };
  const out = path.join('evals', 'results', `probe-erase-${ranAt.slice(0, 10)}.json`);
  yield* writeJsonFile(out, report);
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ms ? ` (${(c.ms / 1000).toFixed(1)} s)` : ''}: ${JSON.stringify(c.detail).slice(0, 700)}`);
  console.log(`spent about $${report.spentUsd} at list prices; wrote ${out} and the images in ${dir}`);
  if (checks.some((c) => !c.ok)) return yield* new SomeFailed();
});

runScript(program);
