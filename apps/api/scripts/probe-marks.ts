// Checks marked edits against fal with real calls (about $0.20), before they go live:
//   1. SAM 3 picks out the umbrella under a point, once named and once with no name ($0.005 each):
//      what fal answers, and whether the app can trace an object mask from it.
//   2. FLUX.1 Fill [pro] adds a dog in a brushed spot on the street ($0.05).
//   3. A point on the umbrella, picked out by SAM 3, then FLUX.1 Fill [pro] makes it red ($0.055).
//   4. GPT Image 2 with a mask writes new words on a boxed shop sign ($0.08).
// Each edit runs the app's own path (regions.ts editMarkedArea). For each one: the size fal answered
// at, and how much its answer differs from the crop that was sent, inside the mask and outside it.
// Much more inside means white marks the area to change; more outside means the mask is read the
// other way round. Writes evals/results/probe-marks-<date>.json, and the crops, masks, answers and
// results to evals/results/probe-marks-<date>/. Run on a machine with FAL_KEY in .env:
//   npm run probe:marks

import path from 'node:path';
import { Clock, Effect } from 'effect';
import sharp from 'sharp';
import { BRUSH_SIZES, type Mark, type MarkArea, type Region } from '@dream-study/contract/marks';
import { MASK_MODELS, SEGMENT_MODEL, type MaskModelId } from '@dream-study/contract/models';
import { isModelError } from '../src/errors';
import { buildSegmentInput, decodeDataUri, Fal } from '../src/fal';
import { makeDir, readBytes, writeBytes, writeJsonFile } from '../src/files';
import { editSource } from '../src/images';
import { maskEditPrompt } from '../src/prompts';
import { editMarkedArea, imageSize, maskShare, objectMask, type Mask } from '../src/regions';
import { requireSet, runScript, SomeFailed } from './runtime';

type Check = { name: string; ok: boolean; ms?: number; costUsd: number; detail: unknown };

const round = (n: number, places = 3) => Number(n.toFixed(places));

function errorDetail(err: unknown) {
  if (isModelError(err)) return { code: err.code, status: err.status, billed: err.billed, message: err.detail || err.message };
  return { message: String((err as Error)?.message ?? err) };
}

/** fal's answer with long strings (data URIs, links) cut short, for the report. */
const shorten = (json: unknown): unknown =>
  JSON.parse(JSON.stringify(json, (_k, v: unknown) => (typeof v === 'string' && v.length > 120 ? `${v.slice(0, 80)}... (${v.length} chars)` : v)));

const seed = (file: string) => readBytes(path.join('seed', 'dream', file));

const pngOf = (m: Mask) => Effect.tryPromise(() => sharp(m.data, { raw: { width: m.width, height: m.height, channels: 1 } }).png().toBuffer());

/** Mean colour difference (0 to 255) between the crop sent and the answer, inside the mask and outside it. */
const maskDiff = (sentUri: string, maskUri: string, answer: Buffer, w: number, h: number) =>
  Effect.tryPromise(async () => {
    const rgb = (b: Buffer) => sharp(b).resize(w, h, { fit: 'fill' }).removeAlpha().toColourspace('srgb').raw().toBuffer();
    const [a, b] = await Promise.all([rgb(decodeDataUri(sentUri)!), rgb(answer)]);
    const m = await sharp(decodeDataUri(maskUri)!).resize(w, h, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
    let inSum = 0;
    let inN = 0;
    let outSum = 0;
    let outN = 0;
    for (let i = 0; i < w * h; i++) {
      const d = (Math.abs(a[i * 3] - b[i * 3]) + Math.abs(a[i * 3 + 1] - b[i * 3 + 1]) + Math.abs(a[i * 3 + 2] - b[i * 3 + 2])) / 3;
      if (m[i] >= 128) {
        inSum += d;
        inN++;
      } else {
        outSum += d;
        outN++;
      }
    }
    const inside = inN ? inSum / inN : 0;
    const outside = outN ? outSum / outN : 0;
    const reading = inside > 1.5 * outside ? 'white is the area to change' : outside > inside ? 'mask read the other way round?' : 'unclear';
    return { inside: round(inside, 1), outside: round(outside, 1), maskShareOfCrop: round(inN / (w * h)), reading };
  });

const program = Effect.gen(function* () {
  yield* requireSet('FAL_KEY');
  const fal = yield* Fal;
  const checks: Check[] = [];
  const ranAt = new Date().toISOString();
  const dir = path.join('evals', 'results', `probe-marks-${ranAt.slice(0, 10)}`);
  yield* makeDir(dir);
  const save = (file: string, bytes: Uint8Array) => writeBytes(path.join(dir, file), bytes).pipe(Effect.as(path.join(dir, file)));

  // 1. SAM 3 on its own: what it answers for a point on the umbrella, named and unnamed.
  const people = yield* seed('two-people.jpg');
  const peopleSize = yield* imageSize(people);
  const sent = yield* editSource(people);
  const umbrella = [0.5, 0.2] as const;
  for (const object of ['umbrella', '']) {
    const name = `SAM 3 point on the umbrella, ${object ? 'named' : 'no name'}`;
    let answer: unknown = null;
    const check = yield* fal
      .run({
        endpoint: SEGMENT_MODEL.endpoint,
        input: buildSegmentInput({ imageUri: sent.uri, x: umbrella[0] * sent.width, y: umbrella[1] * sent.height, object }),
        timeoutMs: 60_000,
        pick: (json) => {
          answer = shorten(json);
          return json.masks?.[0]?.url ?? json.image?.url;
        },
      })
      .pipe(
        Effect.flatMap((out) =>
          Effect.gen(function* () {
            const meta = yield* Effect.tryPromise(() => sharp(out.bytes).metadata());
            const raw = yield* save(`sam-${object || 'unnamed'}-answer.${meta.format ?? 'bin'}`, out.bytes);
            const mask = yield* objectMask(out.bytes, umbrella, peopleSize.width, peopleSize.height);
            const traced = mask ? yield* save(`sam-${object || 'unnamed'}-traced.png`, yield* pngOf(mask)) : null;
            return {
              name,
              ok: mask != null,
              ms: out.ms,
              costUsd: SEGMENT_MODEL.pricePerCallUsd,
              detail: {
                sent: `${sent.width}x${sent.height}, point at ${Math.round(umbrella[0] * sent.width)},${Math.round(umbrella[1] * sent.height)}`,
                answer,
                file: { format: meta.format, width: meta.width, height: meta.height, channels: meta.channels },
                tracedShareOfImage: mask ? round(maskShare(mask)) : null,
                files: [raw, traced].filter(Boolean),
              },
            } satisfies Check;
          }),
        ),
        Effect.catch((err) =>
          Effect.succeed<Check>({ name, ok: false, costUsd: isModelError(err) && err.billed ? SEGMENT_MODEL.pricePerCallUsd : 0, detail: { ...errorDetail(err), answer } }),
        ),
      );
    checks.push(check);
  }

  // 2 to 4. Marked edits through the app's own path.
  const edit = (name: string, file: string, marks: Mark[], area: MarkArea, object: string | null, model: MaskModelId, what: string) =>
    Effect.gen(function* () {
      const source = yield* seed(file);
      const region: Region = { marks, area, object };
      const spent = { usd: 0 };
      const price = MASK_MODELS[model].pricePerImageUsd;
      const started = yield* Clock.currentTimeMillis;
      const check = yield* editMarkedArea({ source, region, model, prompt: maskEditPrompt(model, what), spent }).pipe(
        Effect.flatMap((out) =>
          Effect.gen(function* () {
            const ms = (yield* Clock.currentTimeMillis) - started;
            if (!out) return { name, ok: false, ms, costUsd: spent.usd, detail: { message: 'The marks cover nothing.' } } satisfies Check;
            const { crop } = out;
            const meta = yield* Effect.tryPromise(() => sharp(out.answer).metadata());
            const got = `${meta.width}x${meta.height}`;
            const expected = `${crop.outW}x${crop.outH}`;
            const diff = yield* maskDiff(out.sent.imageUri, out.sent.maskUri, out.answer, crop.outW, crop.outH);
            const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
            const files = [
              yield* save(`${slug}-1-sent.jpg`, decodeDataUri(out.sent.imageUri)!),
              yield* save(`${slug}-2-mask.png`, decodeDataUri(out.sent.maskUri)!),
              yield* save(`${slug}-3-answer.${meta.format ?? 'bin'}`, out.answer),
              yield* save(`${slug}-4-result.jpg`, out.image),
            ];
            return {
              name,
              ok: got === expected && diff.reading === 'white is the area to change' && (region.area === 'spot' || out.fallbacks === 0),
              ms,
              costUsd: round(price + spent.usd, 4),
              detail: {
                model,
                crop: `${crop.width}x${crop.height} at ${crop.left},${crop.top}, sent at ${expected}`,
                answeredAt: got,
                diff,
                segmented: out.segmented,
                fallbacks: out.fallbacks,
                files,
              },
            } satisfies Check;
          }),
        ),
        Effect.catch((err) =>
          Effect.succeed<Check>({ name, ok: false, costUsd: round(spent.usd + (isModelError(err) && err.billed ? price : 0), 4), detail: { model, ...errorDetail(err) } }),
        ),
      );
      checks.push(check);
    });

  yield* edit(
    'Fill brush dog',
    'two-people.jpg',
    [
      {
        tool: 'brush',
        size: BRUSH_SIZES.large,
        points: [
          [0.54, 0.84],
          [0.57, 0.86],
          [0.6, 0.88],
          [0.57, 0.9],
          [0.54, 0.92],
        ],
      },
    ],
    'spot',
    null,
    'flux-fill-pro',
    'a small brown dog sitting on the wet street',
  );
  yield* edit('Fill point umbrella', 'two-people.jpg', [{ tool: 'point', at: [umbrella[0], umbrella[1]] }], 'object', 'umbrella', 'flux-fill-pro', 'a red umbrella');
  yield* edit('GPT box sign', 'shop-sign.jpg', [{ tool: 'box', box: [0.32, 0.17, 0.64, 0.28] }], 'object', 'sign', 'gpt-image-2-mask', 'a wooden sign that says "CAFE NOVA"');

  const report = { ranAt, spentUsd: round(checks.reduce((s, c) => s + c.costUsd, 0), 4), checks };
  const file = path.join('evals', 'results', `probe-marks-${ranAt.slice(0, 10)}.json`);
  yield* writeJsonFile(file, report);
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ms ? ` (${(c.ms / 1000).toFixed(1)} s)` : ''}: ${JSON.stringify(c.detail).slice(0, 500)}`);
  console.log(`spent about $${report.spentUsd}; wrote ${file} and the images in ${dir}`);
  if (checks.some((c) => !c.ok)) return yield* new SomeFailed();
});

runScript(program);
