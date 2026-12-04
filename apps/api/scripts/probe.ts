// Checks what the app assumes about its providers, with real calls (about $0.22):
//   1. On fal, FLUX.2 [dev] and GPT Image 2 (medium quality) each render three of the app's sizes,
//      square, wide and tall, at exactly that size. The times are what IMAGE_MODELS' measuredSeconds
//      should say. Three FLUX.2 renders at $0.012 and three GPT Image 2 at about $0.06.
//   2. The router's classifier (Haiku through Singular) answers with JSON the app can parse.
//   3. The classifier can look at a photo (image input on chat), which photo edits rely on.
// Writes evals/results/probe-<date>.json. Run on a machine with FAL_KEY and SINGULAR_API_KEY in .env:
//   npm run probe
// Add --no-images to skip the renders (then it costs a fraction of a cent and needs no FAL_KEY).

import path from 'node:path';
import { Effect } from 'effect';
import sharp from 'sharp';
import { AppConfig } from '../src/config';
import { isModelError } from '../src/errors';
import { makeDir, readBytes, writeJsonFile } from '../src/files';
import { previewUri } from '../src/images';
import { chatCostUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { PRESETS } from '@dream-study/contract/presets';
import { Fal } from '../src/fal';
import { classifierMessages, parseClassifierAnswer } from '../src/router';
import { Singular } from '../src/singular';
import { requireSet, runScript } from './runtime';

type Check = { name: string; ok: boolean; ms?: number; costUsd?: number; detail: unknown };

function errorDetail(err: unknown) {
  if (isModelError(err)) return { code: err.code, status: err.status, message: err.detail || err.message };
  return { message: String((err as Error)?.message ?? err) };
}

const program = Effect.gen(function* () {
  yield* requireSet('SINGULAR_API_KEY');
  const withImages = !process.argv.includes('--no-images');
  if (withImages) yield* requireSet('FAL_KEY');
  const { routerModel } = yield* AppConfig;
  const singular = yield* Singular;
  const fal = yield* Fal;
  const checks: Check[] = [];

  const render = (model: 'flux-2-dev' | 'gpt-image-2', size: string) => {
    const name = `render ${model} ${size}`;
    const price = IMAGE_MODELS[model].pricePerImageUsd;
    const [width, height] = size.split('x').map(Number);
    return fal.generateImage({ model, prompt: 'A lighthouse on a cliff at dusk, waves below', width, height }).pipe(
      Effect.flatMap((out) =>
        Effect.tryPromise(() => sharp(out.bytes).metadata()).pipe(
          Effect.map((meta): Check => {
            const got = `${meta.width}x${meta.height}`;
            return { name, ok: got === size, ms: out.ms, costUsd: price, detail: { got, format: meta.format } };
          }),
          // Rendered and paid for, but not an image sharp can read.
          Effect.catch((err) => Effect.succeed<Check>({ name, ok: false, ms: out.ms, costUsd: price, detail: errorDetail(err) })),
        ),
      ),
      Effect.catch((err) => Effect.succeed<Check>({ name, ok: false, costUsd: err.billed ? price : 0, detail: errorDetail(err) })),
      Effect.map((check) => void checks.push(check)),
    );
  };

  const classify = (name: string, prompt: string, image?: string) =>
    singular.chat({ model: routerModel, maxTokens: 300, messages: classifierMessages(prompt, image) }).pipe(
      Effect.map((out): Check => {
        let parsed: unknown = null;
        let ok = true;
        try {
          parsed = parseClassifierAnswer(out.text, out.finishReason);
        } catch (err) {
          ok = false;
          parsed = { parseError: String((err as Error).message).slice(0, 200), raw: out.text.slice(0, 300) };
        }
        return {
          name,
          ok,
          ms: out.ms,
          costUsd: chatCostUsd(routerModel, out.promptTokens, out.completionTokens),
          detail: { answer: parsed, promptTokens: out.promptTokens, completionTokens: out.completionTokens },
        };
      }),
      Effect.catch((err) => Effect.succeed<Check>({ name, ok: false, detail: errorDetail(err) })),
      Effect.map((check) => void checks.push(check)),
    );

  for (const p of PRESETS) yield* classify(`classify ${p.id}`, p.prompt);
  const hands = yield* readBytes(path.join('seed', 'dream', 'hands.jpg'));
  const twoPeople = yield* readBytes(path.join('seed', 'dream', 'two-people.jpg'));
  yield* classify('classify with photo: hands, watercolor', 'Make it a watercolor painting', yield* previewUri(hands));
  yield* classify('classify with photo: two people, add a sign', 'Add a shop sign behind them that says "TAKSIM"', yield* previewUri(twoPeople));

  if (withImages) {
    for (const size of ['1024x1024', '1280x720', '864x1152']) yield* render('flux-2-dev', size);
    for (const size of ['1024x1024', '720x1280', '1248x832']) yield* render('gpt-image-2', size);
  }

  const report = {
    ranAt: new Date().toISOString(),
    routerModel,
    spentUsd: Number(checks.reduce((s, c) => s + (c.costUsd ?? 0), 0).toFixed(4)),
    checks,
  };
  const dir = path.join('evals', 'results');
  yield* makeDir(dir);
  const file = path.join(dir, `probe-${report.ranAt.slice(0, 10)}.json`);
  yield* writeJsonFile(file, report);
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ms ? ` (${(c.ms / 1000).toFixed(1)} s)` : ''}: ${JSON.stringify(c.detail).slice(0, 400)}`);
  console.log(`spent about $${report.spentUsd}; wrote ${file}`);
});

runScript(program);
