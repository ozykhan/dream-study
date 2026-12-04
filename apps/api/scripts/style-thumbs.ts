// Renders one thumbnail per style on fal (FLUX.2 [dev] text to image) and saves it as a small
// WebP in apps/web/public/styles/<style id>.webp, which the Create page's style grid shows in
// place of the gradient swatch. Each style gets its own subject so the grid reads as a set of
// different pictures, and the style's suffix is added the way a real prompt gets it.
// fal bills FLUX.2 [dev] at $0.012 a megapixel, rounded up, so a 768 px square is $0.012.
//   npm run style-thumbs                       (needs FAL_KEY in .env; skips styles that have one)
//   npm run style-thumbs -- --only anime,pixel (render just those, replacing what is there)
//   npm run style-thumbs -- --force            (render them all again)
// Stops before going over $0.25 in one run.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Effect } from 'effect';
import sharp from 'sharp';
import { applyStyle, STYLES } from '@dream-study/contract/styles';
import { isModelError } from '../src/errors';
import { Fal } from '../src/fal';
import { makeDir, writeBytes } from '../src/files';
import { requireSet, runScript, ScriptError, SomeFailed } from './runtime';

const ENDPOINT = 'fal-ai/flux-2';
const RENDER_PX = 768;
const THUMB_PX = 384;
const USD_PER_IMAGE = 0.012;
const MAX_USD = 0.25;
const OUT_DIR = fileURLToPath(new URL('../../web/public/styles/', import.meta.url));

/** The picture each style's thumbnail shows. Our own subjects, one per style. */
export const THUMB_SUBJECTS: Record<string, string> = {
  none: 'A red fox curled up asleep in tall autumn grass',
  realistic: 'An old stone lighthouse on a rocky coast under a stormy sky',
  'golden-hour': 'A lone oak tree in a wheat field on a gentle hill',
  anime: 'A girl with a yellow umbrella standing on a rooftop above a city at dusk',
  watercolor: 'A hummingbird hovering beside a pink hibiscus flower',
  oil: 'A still life of lemons and a copper jug on a wooden table',
  comic: 'A small robot leaping between two city rooftops',
  pixel: 'A tiny castle on a floating island with a waterfall',
  '3d': 'A snail with a little mushroom house on its back',
  line: 'An owl perched on a bare branch',
  neon: 'A ramen stand on a rainy narrow street at night',
  poster: 'A mountain range with a big setting sun',
  isometric: 'A cosy corner bookshop with a cat in the window',
  fantasy: 'A dragon flying over a misty valley with a castle',
};

const FATAL = ['no_key', 'auth', 'balance'];
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only') >= 0 ? args[args.indexOf('--only') + 1] : undefined;
const only = onlyArg
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const force = args.includes('--force');

const program = Effect.gen(function* () {
  yield* requireSet('FAL_KEY');
  const missing = STYLES.filter((s) => !THUMB_SUBJECTS[s.id]).map((s) => s.id);
  if (missing.length) return yield* new ScriptError({ message: `no thumbnail subject for: ${missing.join(', ')}` });
  const picked = only ? STYLES.filter((s) => only.includes(s.id)) : STYLES;
  if (only && picked.length !== only.length) {
    return yield* new ScriptError({ message: `unknown style in --only; known: ${STYLES.map((s) => s.id).join(', ')}` });
  }
  const file = (id: string) => path.join(OUT_DIR, `${id}.webp`);
  const todo = picked.filter((s) => only || force || !existsSync(file(s.id)));
  if (todo.length === 0) {
    console.log('every style has a thumbnail already; pass --force or --only to render again');
    return;
  }
  yield* makeDir(OUT_DIR);
  const fal = yield* Fal;
  let spent = 0;
  let failed = false;

  for (const style of todo) {
    if (spent + USD_PER_IMAGE > MAX_USD + 1e-9) {
      console.log(`stop: the next image would take this run over $${MAX_USD.toFixed(2)}`);
      failed = true;
      break;
    }
    const prompt = applyStyle(THUMB_SUBJECTS[style.id], style.id);
    const out = yield* fal
      .run({
        endpoint: ENDPOINT,
        input: {
          prompt,
          image_size: { width: RENDER_PX, height: RENDER_PX },
          num_images: 1,
          output_format: 'png',
          enable_safety_checker: true,
          sync_mode: true,
        },
      })
      .pipe(Effect.result);
    if (out._tag === 'Failure') {
      failed = true;
      const err = out.failure;
      const code = isModelError(err) ? err.code : 'error';
      // A request fal queued is billed even when it fails afterwards.
      if (isModelError(err) && err.billed) spent += USD_PER_IMAGE;
      console.log(`FAIL ${style.id}: ${code} ${isModelError(err) ? err.detail || err.message : String(err)}`);
      if (FATAL.includes(code)) break;
      continue;
    }
    spent += USD_PER_IMAGE;
    const webp = yield* Effect.tryPromise({
      try: () => sharp(out.success.bytes).resize(THUMB_PX, THUMB_PX, { fit: 'cover' }).webp({ quality: 82 }).toBuffer(),
      catch: (err) => new ScriptError({ message: `could not read the image for ${style.id}: ${String(err)}` }),
    });
    yield* writeBytes(file(style.id), webp);
    console.log(`ok   ${style.id}: ${(out.success.ms / 1000).toFixed(1)} s, ${(webp.length / 1024).toFixed(0)} KB`);
  }

  console.log(`this run: about $${spent.toFixed(3)} on fal; thumbnails in apps/web/public/styles/`);
  if (failed) return yield* new SomeFailed();
});

runScript(program);
