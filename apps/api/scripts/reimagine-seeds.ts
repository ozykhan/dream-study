// Remakes the three Dream images from the 2026-12-04 comparison on both photo edit models on fal,
// the way Reimagine does it: the critic (Haiku through Singular) looks at the old image and lists
// what is wrong, then the old image goes in with the fixes and its prompt as the guide. Six edits,
// about $0.31 on fal and a fraction of a cent on Singular. Saves seed/fal-<model>-<preset>.jpg and
// seed/reimagine.json, which the app loads on start (a new version replaces the loaded remakes).
//   npm run reimagine-seeds                        (needs FAL_KEY and SINGULAR_API_KEY in .env)
//   npm run reimagine-seeds -- --only hands,two-people   (remake just those; the rest are kept)
// If the critic gives no usable answer for an image, that image is skipped rather than remade with
// the general prompt, which hands the image back unchanged (seed/first-try/). --allow-generic
// remakes it anyway. New remakes are not on show in the app until someone looks at them and marks
// the better one under "checked" in seed/reimagine.json (and changes "version").

import { existsSync } from 'node:fs';
import path from 'node:path';
import { Effect } from 'effect';
import sharp from 'sharp';
import { AppConfig } from '../src/config';
import { CRITIC_MAX_TOKENS, criticMessages, CritiqueUnreadable, parseCritique, type Critique } from '../src/critic';
import { isModelError } from '../src/errors';
import { Fal } from '../src/fal';
import { readBytes, readJsonFile, writeBytes, writeJsonFile } from '../src/files';
import { editSourceUri } from '../src/images';
import { BEST_EDIT_MODEL, chatCostUsd, EDIT_MODELS, FAST_EDIT_MODEL, type EditModelId } from '@dream-study/contract/models';
import { PRESETS } from '@dream-study/contract/presets';
import { reimagineEditPrompt } from '../src/prompts';
import { Singular } from '../src/singular';
import { requireSet, runScript, ScriptError, SomeFailed } from './runtime';

type Run = {
  preset: string;
  model: EditModelId;
  at: string;
  ok: boolean;
  ms?: number;
  file?: string;
  size?: string;
  format?: string;
  prompt: string;
  error?: { code: string; status: number; detail: string };
};

type Manifest = {
  about: string;
  version: string;
  spentUsd: { fal: number; singular: number };
  critiques: Record<string, Critique & { ms: number }>;
  checked: Record<string, { better: EditModelId | null; notes?: Partial<Record<EditModelId, string>> }>;
  runs: Run[];
};

const FATAL = ['no_key', 'auth', 'balance'];
const args = process.argv.slice(2);
const onlyArg = args.indexOf('--only') >= 0 ? args[args.indexOf('--only') + 1] : undefined;
const only = onlyArg
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const allowGeneric = args.includes('--allow-generic');

function errorOf(err: unknown) {
  return isModelError(err)
    ? { code: err.code, status: err.status, detail: err.detail || err.message }
    : { code: 'error', status: 0, detail: String((err as Error)?.message ?? err) };
}

const program = Effect.gen(function* () {
  yield* requireSet('FAL_KEY');
  yield* requireSet('SINGULAR_API_KEY', ' (the critic runs through Singular)');
  const presets = only ? PRESETS.filter((p) => only.includes(p.id)) : PRESETS;
  if (only && presets.length !== only.length) {
    return yield* new ScriptError({ message: `unknown preset in --only; known: ${PRESETS.map((p) => p.id).join(', ')}` });
  }
  const { routerModel } = yield* AppConfig;
  const singular = yield* Singular;
  const fal = yield* Fal;

  // With --only, the other presets' remakes and critiques are kept from the last run.
  const file = path.join('seed', 'reimagine.json');
  const previous = only && existsSync(file) ? yield* readJsonFile<Manifest>(file) : null;
  const keep = (id: string) => !presets.some((p) => p.id === id);
  const runs: Run[] = previous ? previous.runs.filter((r) => keep(r.preset)) : [];
  const critiques: Manifest['critiques'] = previous ? Object.fromEntries(Object.entries(previous.critiques ?? {}).filter(([id]) => keep(id))) : {};
  // A check is about the images it looked at, so remade presets lose theirs.
  const checked: Manifest['checked'] = previous ? Object.fromEntries(Object.entries(previous.checked ?? {}).filter(([id]) => keep(id))) : {};
  let singularUsd = 0;
  let falUsd = 0;
  let failed = false;

  /** Asks the critic about one image. Null when it gave no usable answer; `fatal` when Singular can't be used. */
  const critique = (presetId: string, prompt: string, imageUri: string) =>
    singular.chat({ model: routerModel, maxTokens: CRITIC_MAX_TOKENS, messages: criticMessages(prompt, imageUri) }).pipe(
      Effect.flatMap((out) => {
        singularUsd += chatCostUsd(routerModel, out.promptTokens, out.completionTokens);
        return Effect.try({ try: () => parseCritique(out.text, out.finishReason), catch: (err) => err as CritiqueUnreadable }).pipe(
          Effect.map((c) => {
            critiques[presetId] = { ...c, ms: out.ms };
            console.log(`critic ${presetId} (${(out.ms / 1000).toFixed(1)} s, ${out.completionTokens} tokens): ${JSON.stringify(c)}`);
            return { critique: c as Critique | null, fatal: false };
          }),
        );
      }),
      Effect.catch((err) => {
        failed = true;
        if (err instanceof CritiqueUnreadable) console.log(`critic ${presetId} UNREADABLE, finish_reason ${err.finishReason}: ${err.head}`);
        else console.log(`critic ${presetId} FAILED: ${JSON.stringify(errorOf(err))}`);
        return Effect.succeed({ critique: null, fatal: isModelError(err) && FATAL.includes(err.code) });
      }),
    );

  /** One edit on fal, saved as a JPEG. Returns whether the run must stop. */
  const remake = (presetId: string, model: EditModelId, prompt: string, imageUri: string) => {
    const at = new Date().toISOString();
    return fal.editImage({ model, prompt, imageUri, aspect: '1:1' }).pipe(
      Effect.flatMap((out) => {
        falUsd += EDIT_MODELS[model].pricePerImageUsd;
        const name = `fal-${model}-${presetId}.jpg`;
        return Effect.tryPromise(async () => {
          const meta = await sharp(out.bytes).metadata();
          const jpg = meta.format === 'jpeg' ? out.bytes : await sharp(out.bytes).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
          return { meta, jpg };
        }).pipe(
          Effect.tap(({ jpg }) => writeBytes(path.join('seed', name), jpg)),
          Effect.map(({ meta }) => {
            runs.push({ preset: presetId, model, at, ok: true, ms: out.ms, file: name, size: `${meta.width}x${meta.height}`, format: meta.format, prompt });
            console.log(`ok   ${presetId} on ${EDIT_MODELS[model].label}: ${(out.ms / 1000).toFixed(1)} s, ${meta.width}x${meta.height} ${meta.format}`);
            return false;
          }),
        );
      }),
      Effect.catch((err) => {
        failed = true;
        const e = errorOf(err);
        if (e.code === 'moderation') falUsd += EDIT_MODELS[model].pricePerImageUsd;
        runs.push({ preset: presetId, model, at, ok: false, prompt, error: e });
        console.log(`FAIL ${presetId} on ${EDIT_MODELS[model].label}: ${JSON.stringify(e)}`);
        return Effect.succeed(FATAL.includes(e.code));
      }),
    );
  };

  outer: for (const preset of presets) {
    const dream = yield* readBytes(path.join('seed', 'dream', `${preset.id}.jpg`));
    const imageUri = yield* editSourceUri(dream);

    const said = yield* critique(preset.id, preset.prompt, imageUri);
    if (said.fatal) break outer;
    if (!said.critique && !allowGeneric) {
      console.log(`skip ${preset.id}: no fix list, so no edits (pass --allow-generic to remake it anyway)`);
      continue;
    }
    const prompt = reimagineEditPrompt(preset.prompt, said.critique);

    for (const model of [FAST_EDIT_MODEL, BEST_EDIT_MODEL]) {
      if (yield* remake(preset.id, model, prompt, imageUri)) break outer;
    }
  }

  const order = (r: Run) => PRESETS.findIndex((p) => p.id === r.preset);
  const manifest: Manifest = {
    about:
      "The three Dream images from the 2026-12-04 comparison, remade on fal's two photo edit models the way Reimagine does it: " +
      'the critic lists what the old image got wrong, then the old image goes in with those fixes and its prompt as the guide. ' +
      "Times are wall-clock through fal's queue. `checked` is what was seen comparing each remake with the Dream image by eye; " +
      'only a remake marked better replaces the pair rendered from the prompt.',
    version: new Date().toISOString().slice(0, 16),
    spentUsd: {
      fal: Number(((previous?.spentUsd?.fal ?? 0) + falUsd).toFixed(3)),
      singular: Number(((previous?.spentUsd?.singular ?? 0) + singularUsd).toFixed(4)),
    },
    critiques,
    checked,
    runs: runs.sort((a, b) => order(a) - order(b)),
  };
  yield* writeJsonFile(file, manifest);
  console.log(`this run: about $${falUsd.toFixed(3)} on fal and $${singularUsd.toFixed(4)} on Singular; wrote ${file}`);
  if (failed) return yield* new SomeFailed();
});

runScript(program);
