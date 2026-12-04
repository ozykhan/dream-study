// Checks what the app assumes about Singular, with real calls (about $0.12):
//   1. FLUX.2 [dev] renders non-square sizes (16:9 and 3:4) and GPT Image 2 renders 1536x1024.
//   2. The router's classifier (Haiku through Singular) answers with JSON the app can parse.
//   3. The classifier can look at a photo (image input on chat), which photo edits rely on.
// Writes evals/results/probe-<date>.json. Run on a machine with SINGULAR_API_KEY in .env:
//   npm run probe
// Add --no-images to skip the renders (then it costs a fraction of a cent).

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../lib/config';
import { previewUri } from '../lib/images';
import { chatCostUsd, IMAGE_MODELS } from '../lib/models';
import { PRESETS } from '../lib/presets';
import { ClassifierAnswer, ROUTER_SYSTEM_PROMPT } from '../lib/router';
import { chat, extractJson, generateImage, SingularError } from '../lib/singular';
import { isSet, loadEnv } from './env';

loadEnv();

type Check = { name: string; ok: boolean; ms?: number; costUsd?: number; detail: unknown };
const checks: Check[] = [];

function errorDetail(err: unknown) {
  if (err instanceof SingularError) return { code: err.code, status: err.status, message: err.detail || err.message };
  return { message: String((err as Error)?.message ?? err) };
}

async function render(model: 'flux-2-dev' | 'gpt-image-2', size: string) {
  const name = `render ${model} ${size}`;
  try {
    const out = await generateImage({ model, prompt: 'A lighthouse on a cliff at dusk, waves below', size });
    const meta = await sharp(out.bytes).metadata();
    checks.push({ name, ok: `${meta.width}x${meta.height}` === size, ms: out.ms, costUsd: IMAGE_MODELS[model].pricePerImageUsd, detail: { got: `${meta.width}x${meta.height}`, format: meta.format } });
  } catch (err) {
    checks.push({ name, ok: false, costUsd: err instanceof SingularError && err.maybeBilled ? IMAGE_MODELS[model].pricePerImageUsd : 0, detail: errorDetail(err) });
  }
}

async function classify(name: string, prompt: string, image?: string) {
  const { routerModel } = config();
  const text = `Prompt:\n<<<\n${prompt}\n>>>`;
  try {
    const out = await chat({
      model: routerModel,
      maxTokens: 300,
      messages: [
        { role: 'system', content: ROUTER_SYSTEM_PROMPT },
        {
          role: 'user',
          content: image
            ? [
                { type: 'text', text: `${text}\nThe attached image is the photo this prompt edits.` },
                { type: 'image_url', image_url: { url: image } },
              ]
            : text,
        },
      ],
    });
    let parsed: unknown = null;
    let ok = true;
    try {
      parsed = ClassifierAnswer.parse(extractJson(out.text));
    } catch (err) {
      ok = false;
      parsed = { parseError: String((err as Error).message).slice(0, 200), raw: out.text.slice(0, 300) };
    }
    checks.push({
      name,
      ok,
      ms: out.ms,
      costUsd: chatCostUsd(routerModel, out.promptTokens, out.completionTokens),
      detail: { answer: parsed, promptTokens: out.promptTokens, completionTokens: out.completionTokens },
    });
  } catch (err) {
    checks.push({ name, ok: false, detail: errorDetail(err) });
  }
}

async function main() {
  if (!isSet('SINGULAR_API_KEY')) throw new Error('SINGULAR_API_KEY is not set in .env');
  const withImages = !process.argv.includes('--no-images');

  for (const p of PRESETS) await classify(`classify ${p.id}`, p.prompt);
  const hands = await readFile(path.join('compare', 'dream', 'hands.jpg'));
  const twoPeople = await readFile(path.join('compare', 'dream', 'two-people.jpg'));
  await classify('classify with photo: hands, watercolor', 'Make it a watercolor painting', await previewUri(hands));
  await classify('classify with photo: two people, add a sign', 'Add a shop sign behind them that says "TAKSIM"', await previewUri(twoPeople));

  if (withImages) {
    await render('flux-2-dev', '1280x720');
    await render('flux-2-dev', '864x1152');
    await render('gpt-image-2', '1536x1024');
  }

  const report = {
    ranAt: new Date().toISOString(),
    routerModel: config().routerModel,
    spentUsd: Number(checks.reduce((s, c) => s + (c.costUsd ?? 0), 0).toFixed(4)),
    checks,
  };
  const dir = path.join('evals', 'results');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `probe-${report.ranAt.slice(0, 10)}.json`);
  await writeFile(file, JSON.stringify(report, null, 2) + '\n');
  for (const c of checks) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ms ? ` (${(c.ms / 1000).toFixed(1)} s)` : ''}: ${JSON.stringify(c.detail).slice(0, 400)}`);
  console.log(`spent about $${report.spentUsd}; wrote ${file}`);
}

main().catch((err) => {
  console.error(String((err as Error)?.message ?? err));
  process.exit(1);
});
