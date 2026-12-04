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
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../lib/config';
import { CRITIC_MAX_TOKENS, criticMessages, CritiqueUnreadable, parseCritique, type Critique } from '../lib/critic';
import { ModelError } from '../lib/errors';
import { editImage } from '../lib/fal';
import { editSourceUri } from '../lib/images';
import { chatCostUsd, EDIT_MODELS, FAST_EDIT_MODEL, BEST_EDIT_MODEL, type EditModelId } from '../lib/models';
import { PRESETS } from '../lib/presets';
import { reimagineEditPrompt } from '../lib/prompts';
import { chat } from '../lib/singular';
import { isSet, loadEnv } from './env';

loadEnv();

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
const only = onlyArg?.split(',').map((s) => s.trim()).filter(Boolean);
const allowGeneric = args.includes('--allow-generic');

function errorOf(err: unknown) {
  return err instanceof ModelError ? { code: err.code, status: err.status, detail: err.detail || err.message } : { code: 'error', status: 0, detail: String((err as Error)?.message ?? err) };
}

async function main() {
  if (!isSet('FAL_KEY')) throw new Error('FAL_KEY is not set in .env');
  if (!isSet('SINGULAR_API_KEY')) throw new Error('SINGULAR_API_KEY is not set in .env (the critic runs through Singular)');
  const presets = only ? PRESETS.filter((p) => only.includes(p.id)) : PRESETS;
  if (only && presets.length !== only.length) throw new Error(`unknown preset in --only; known: ${PRESETS.map((p) => p.id).join(', ')}`);

  // With --only, the other presets' remakes and critiques are kept from the last run.
  const file = path.join('seed', 'reimagine.json');
  const previous: Manifest | null = only && existsSync(file) ? JSON.parse(await readFile(file, 'utf8')) : null;
  const keep = (id: string) => !presets.some((p) => p.id === id);
  const runs: Run[] = previous ? previous.runs.filter((r) => keep(r.preset)) : [];
  const critiques: Manifest['critiques'] = previous ? Object.fromEntries(Object.entries(previous.critiques ?? {}).filter(([id]) => keep(id))) : {};
  // A check is about the images it looked at, so remade presets lose theirs.
  const checked: Manifest['checked'] = previous ? Object.fromEntries(Object.entries(previous.checked ?? {}).filter(([id]) => keep(id))) : {};
  const { routerModel } = config();
  let singularUsd = 0;
  let falUsd = 0;
  let failed = false;

  outer: for (const preset of presets) {
    const dream = await readFile(path.join('compare', 'dream', `${preset.id}.jpg`));
    const imageUri = await editSourceUri(dream);

    let critique: Critique | null = null;
    try {
      const out = await chat({ model: routerModel, maxTokens: CRITIC_MAX_TOKENS, messages: criticMessages(preset.prompt, imageUri) });
      singularUsd += chatCostUsd(routerModel, out.promptTokens, out.completionTokens);
      critique = parseCritique(out.text, out.finishReason);
      critiques[preset.id] = { ...critique, ms: out.ms };
      console.log(`critic ${preset.id} (${(out.ms / 1000).toFixed(1)} s, ${out.completionTokens} tokens): ${JSON.stringify(critique)}`);
    } catch (err) {
      failed = true;
      if (err instanceof CritiqueUnreadable) console.log(`critic ${preset.id} UNREADABLE, finish_reason ${err.finishReason}: ${err.head}`);
      else console.log(`critic ${preset.id} FAILED: ${JSON.stringify(errorOf(err))}`);
      if (err instanceof ModelError && FATAL.includes(err.code)) break outer;
      if (!allowGeneric) {
        console.log(`skip ${preset.id}: no fix list, so no edits (pass --allow-generic to remake it anyway)`);
        continue;
      }
    }
    const prompt = reimagineEditPrompt(preset.prompt, critique);

    for (const model of [FAST_EDIT_MODEL, BEST_EDIT_MODEL]) {
      const at = new Date().toISOString();
      try {
        const out = await editImage({ model, prompt, imageUri, aspect: '1:1' });
        falUsd += EDIT_MODELS[model].pricePerImageUsd;
        const meta = await sharp(out.bytes).metadata();
        const jpg = meta.format === 'jpeg' ? out.bytes : await sharp(out.bytes).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
        const name = `fal-${model}-${preset.id}.jpg`;
        await writeFile(path.join('seed', name), jpg);
        runs.push({ preset: preset.id, model, at, ok: true, ms: out.ms, file: name, size: `${meta.width}x${meta.height}`, format: meta.format, prompt });
        console.log(`ok   ${preset.id} on ${EDIT_MODELS[model].label}: ${(out.ms / 1000).toFixed(1)} s, ${meta.width}x${meta.height} ${meta.format}`);
      } catch (err) {
        failed = true;
        const e = errorOf(err);
        if (e.code === 'moderation') falUsd += EDIT_MODELS[model].pricePerImageUsd;
        runs.push({ preset: preset.id, model, at, ok: false, prompt, error: e });
        console.log(`FAIL ${preset.id} on ${EDIT_MODELS[model].label}: ${JSON.stringify(e)}`);
        if (FATAL.includes(e.code)) break outer;
      }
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
  await writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
  console.log(`this run: about $${falUsd.toFixed(3)} on fal and $${singularUsd.toFixed(4)} on Singular; wrote ${file}`);
  if (failed) process.exit(2);
}

main().catch((err) => {
  console.error(String((err as Error)?.message ?? err));
  process.exit(1);
});
