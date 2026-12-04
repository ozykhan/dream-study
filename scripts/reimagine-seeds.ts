// Remakes the three Dream images from the 2026-12-04 comparison on both photo edit models on fal,
// the way Reimagine does it: the critic (Haiku through Singular) looks at the old image and lists
// what is wrong, then the old image goes in with the fixes and its prompt as the guide. Six edits,
// about $0.31 on fal and a fraction of a cent on Singular. Saves seed/fal-<model>-<preset>.jpg and
// seed/reimagine.json, which the app loads on start (a new version replaces the loaded remakes).
//   npm run reimagine-seeds   (needs FAL_KEY and SINGULAR_API_KEY in .env)
// The first try, without the critic, is kept in seed/first-try/: both models handed the images back
// almost unchanged.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../lib/config';
import { criticMessages, parseCritique, type Critique } from '../lib/critic';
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

function errorOf(err: unknown) {
  return err instanceof ModelError ? { code: err.code, status: err.status, detail: err.detail || err.message } : { code: 'error', status: 0, detail: String(err) };
}

async function main() {
  if (!isSet('FAL_KEY')) throw new Error('FAL_KEY is not set in .env');
  if (!isSet('SINGULAR_API_KEY')) throw new Error('SINGULAR_API_KEY is not set in .env (the critic runs through Singular)');
  const { routerModel } = config();
  const runs: Run[] = [];
  const critiques: Record<string, Critique & { ms: number }> = {};
  let singularUsd = 0;

  outer: for (const preset of PRESETS) {
    const dream = await readFile(path.join('compare', 'dream', `${preset.id}.jpg`));
    const imageUri = await editSourceUri(dream);

    let critique: Critique | null = null;
    try {
      const out = await chat({ model: routerModel, maxTokens: 400, messages: criticMessages(preset.prompt, imageUri) });
      singularUsd += chatCostUsd(routerModel, out.promptTokens, out.completionTokens);
      critique = parseCritique(out.text);
      critiques[preset.id] = { ...critique, ms: out.ms };
      console.log(`critic ${preset.id} (${(out.ms / 1000).toFixed(1)} s): ${JSON.stringify(critique)}`);
    } catch (err) {
      console.log(`critic ${preset.id} FAILED: ${JSON.stringify(errorOf(err))}`);
      if (err instanceof ModelError && ['no_key', 'auth', 'balance'].includes(err.code)) break outer;
    }
    const prompt = reimagineEditPrompt(preset.prompt, critique);

    for (const model of [FAST_EDIT_MODEL, BEST_EDIT_MODEL]) {
      const at = new Date().toISOString();
      try {
        const out = await editImage({ model, prompt, imageUri, aspect: '1:1' });
        const meta = await sharp(out.bytes).metadata();
        const jpg = meta.format === 'jpeg' ? out.bytes : await sharp(out.bytes).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
        const file = `fal-${model}-${preset.id}.jpg`;
        await writeFile(path.join('seed', file), jpg);
        runs.push({ preset: preset.id, model, at, ok: true, ms: out.ms, file, size: `${meta.width}x${meta.height}`, format: meta.format, prompt });
        console.log(`ok   ${preset.id} on ${EDIT_MODELS[model].label}: ${(out.ms / 1000).toFixed(1)} s, ${meta.width}x${meta.height} ${meta.format}`);
      } catch (err) {
        const e = errorOf(err);
        runs.push({ preset: preset.id, model, at, ok: false, prompt, error: e });
        console.log(`FAIL ${preset.id} on ${EDIT_MODELS[model].label}: ${JSON.stringify(e)}`);
        if (['no_key', 'auth', 'balance'].includes(e.code)) break outer;
      }
    }
  }
  const falUsd = runs.filter((r) => r.ok || r.error?.code === 'moderation').reduce((s, r) => s + EDIT_MODELS[r.model].pricePerImageUsd, 0);
  const manifest = {
    about:
      "The three Dream images from the 2026-12-04 comparison, remade on fal's two photo edit models the way Reimagine does it: " +
      'the critic lists what the old image got wrong, then the old image goes in with those fixes and its prompt as the guide. ' +
      "Times are wall-clock through fal's queue.",
    version: new Date().toISOString().slice(0, 16),
    spentUsd: { fal: Number(falUsd.toFixed(3)), singular: Number(singularUsd.toFixed(4)) },
    critiques,
    runs,
  };
  await writeFile(path.join('seed', 'reimagine.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`about $${manifest.spentUsd.fal} on fal and $${manifest.spentUsd.singular} on Singular; wrote seed/reimagine.json`);
  if (runs.some((r) => !r.ok) || Object.keys(critiques).length < PRESETS.length) process.exit(2);
}

main().catch((err) => {
  console.error(String((err as Error)?.message ?? err));
  process.exit(1);
});
