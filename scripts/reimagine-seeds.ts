// Remakes the three Dream images from the 2026-12-04 comparison on both photo edit models on fal,
// the way Reimagine does it: the old image goes in, with its prompt as the guide. Six edits,
// about $0.31. Saves seed/fal-<model>-<preset>.jpg and seed/reimagine.json, which the app loads
// on start, and doubles as the first timing of the two edit models.
//   npm run reimagine-seeds   (needs FAL_KEY in .env)

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ModelError } from '../lib/errors';
import { editImage } from '../lib/fal';
import { editSourceUri } from '../lib/images';
import { EDIT_MODELS, FAST_EDIT_MODEL, BEST_EDIT_MODEL, type EditModelId } from '../lib/models';
import { PRESETS } from '../lib/presets';
import { reimagineEditPrompt } from '../lib/prompts';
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
  error?: { code: string; status: number; detail: string };
};

async function main() {
  if (!isSet('FAL_KEY')) throw new Error('FAL_KEY is not set in .env');
  const runs: Run[] = [];
  outer: for (const preset of PRESETS) {
    const dream = await readFile(path.join('compare', 'dream', `${preset.id}.jpg`));
    const imageUri = await editSourceUri(dream);
    for (const model of [FAST_EDIT_MODEL, BEST_EDIT_MODEL]) {
      const at = new Date().toISOString();
      try {
        const out = await editImage({ model, prompt: reimagineEditPrompt(preset.prompt), imageUri, aspect: '1:1' });
        const meta = await sharp(out.bytes).metadata();
        const jpg = meta.format === 'jpeg' ? out.bytes : await sharp(out.bytes).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
        const file = `fal-${model}-${preset.id}.jpg`;
        await writeFile(path.join('seed', file), jpg);
        runs.push({ preset: preset.id, model, at, ok: true, ms: out.ms, file, size: `${meta.width}x${meta.height}`, format: meta.format });
        console.log(`ok   ${preset.id} on ${EDIT_MODELS[model].label}: ${(out.ms / 1000).toFixed(1)} s, ${meta.width}x${meta.height} ${meta.format}`);
      } catch (err) {
        const e = err instanceof ModelError ? { code: err.code, status: err.status, detail: err.detail || err.message } : { code: 'error', status: 0, detail: String(err) };
        runs.push({ preset: preset.id, model, at, ok: false, error: e });
        console.log(`FAIL ${preset.id} on ${EDIT_MODELS[model].label}: ${JSON.stringify(e)}`);
        if (['no_key', 'auth', 'balance'].includes(e.code)) break outer;
      }
    }
  }
  const spent = runs.filter((r) => r.ok || r.error?.code === 'moderation').reduce((s, r) => s + EDIT_MODELS[r.model].pricePerImageUsd, 0);
  const manifest = {
    about:
      "The three Dream images from the 2026-12-04 comparison, remade on fal's two photo edit models the way Reimagine does it: the old image goes in, with its prompt as the guide. Times are wall-clock through fal's queue.",
    prompt: reimagineEditPrompt('<the original prompt>'),
    spentUsd: Number(spent.toFixed(3)),
    runs,
  };
  await writeFile(path.join('seed', 'reimagine.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(`about $${manifest.spentUsd} on fal; wrote seed/reimagine.json`);
  if (runs.some((r) => !r.ok)) process.exit(2);
}

main().catch((err) => {
  console.error(String((err as Error)?.message ?? err));
  process.exit(1);
});
