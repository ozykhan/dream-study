// Renders every prompt in evals/prompts.json once on each Singular model at 1024x1024, has a vision
// model read the text back, routes each prompt with the rules and with the classifier, scores the
// labelled router set (evals/router.ts), and writes evals/results/<run>.json and latest.json for the
// /evals page. Full images go to .data/evals/<run>/ (not committed), 512 px thumbnails to
// public/evals/<run>/. Running again on the same day resumes: renders and readings already saved
// are not paid for twice, and failed ones are tried again.
//   npm run eval                     (needs SINGULAR_API_KEY in .env; about $2 for the 22 prompts)
//   npm run eval -- --dry-run        (prints the plan and the most it can spend; calls nothing)
//   npm run eval -- --only mug,fox   (just those prompts, for a first look; leaves latest.json alone)
// It stops before going over EVAL_MAX_USD (default 2.10) for the run.

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { z } from 'zod';
import { config } from '../lib/config';
import { isTextKind, scoreText, summarize, type EvalItem, type EvalRender, type EvalReport } from '../lib/evals';
import { chatCostUsd, formatUsd, IMAGE_MODELS, type ImageModelId } from '../lib/models';
import { chat, extractJson, generateImage, SingularError } from '../lib/singular';
import { isSet, loadEnv } from '../scripts/env';
import { pool, routeBoth, runRouterEval, type Routed } from './router';

loadEnv();

const MODELS: ImageModelId[] = ['flux-2-dev', 'gpt-image-2'];
const SIZE = '1024x1024';
const FATAL = ['no_key', 'auth', 'balance'];

export const JUDGE_SYSTEM_PROMPT = `You read the writing in images for an evaluation. Transcribe every piece of writing you can see, exactly as it appears, letter by letter: keep misspellings, missing, extra or swapped letters, accents and dots on letters, and odd characters. Do not correct, complete or guess words, and leave out writing you cannot make out. Reply with one JSON object and nothing else: {"text": ["each separate piece of writing, in reading order"]}. Use {"text": []} if there is no writing.`;

const PromptFile = z.object({
  prompts: z.array(
    z.object({
      id: z.string().regex(/^[a-z0-9-]+$/),
      kind: z.enum(['text', 'long-text', 'object', 'plain']),
      prompt: z.string(),
      expected: z.string().nullable(),
    }),
  ),
});
type Prompt = z.infer<typeof PromptFile>['prompts'][number];

/** One render as saved on disk. `read` is undefined until the judge has read it. */
type Saved = { ok: boolean; ms: number | null; costUsd: number; error: string | null; read?: string; judgeError?: string | null; judgeUsd?: number };

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const value = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

const runId = value('--run') ?? new Date().toISOString().slice(0, 10);
const only = value('--only')
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const maxUsd = Number(process.env.EVAL_MAX_USD || 2.1);
const judgeModel = process.env.EVAL_JUDGE_MODEL || config().routerModel;
const workDir = path.join('.data', 'evals', runId);
const thumbDir = path.join('public', 'evals', runId);
const recordPath = (id: string, model: ImageModelId) => path.join(workDir, `${id}.${model}.json`);
const imagePath = (id: string, model: ImageModelId) => path.join(workDir, `${id}.${model}.jpg`);
const thumbName = (id: string, model: ImageModelId) => `${id}.${model}.webp`;

let spent = 0;
let stop: string | null = null;

const errText = (err: unknown) => (err instanceof SingularError ? `${err.code}: ${err.detail || err.message}` : String((err as Error)?.message ?? err)).slice(0, 300);
const isFatal = (err: unknown) => err instanceof SingularError && FATAL.includes(err.code);

async function readJson<T>(file: string): Promise<T | null> {
  return existsSync(file) ? (JSON.parse(await readFile(file, 'utf8')) as T) : null;
}

async function render(p: Prompt, model: ImageModelId): Promise<Saved> {
  const file = recordPath(p.id, model);
  let saved = await readJson<Saved>(file);
  if (saved?.ok) return saved;
  if (stop) return saved ?? { ok: false, ms: null, costUsd: 0, error: `not run: ${stop}` };
  const price = IMAGE_MODELS[model].pricePerImageUsd;
  if (spent + price > maxUsd) return saved ?? { ok: false, ms: null, costUsd: 0, error: `not run: it would go over EVAL_MAX_USD ($${maxUsd})` };
  spent += price; // reserved now, so the other lane sees it
  const before = saved?.costUsd ?? 0;
  try {
    const out = await generateImage({ model, prompt: p.prompt, size: SIZE });
    await writeFile(imagePath(p.id, model), await sharp(out.bytes).jpeg({ quality: 92, mozjpeg: true }).toBuffer());
    await sharp(out.bytes).resize({ width: 512, height: 512, fit: 'inside' }).webp({ quality: 80 }).toFile(path.join(thumbDir, thumbName(p.id, model)));
    saved = { ok: true, ms: out.ms, costUsd: before + price, error: null };
  } catch (err) {
    const billed = err instanceof SingularError && err.maybeBilled;
    if (!billed) spent -= price;
    if (isFatal(err)) stop = errText(err);
    saved = { ok: false, ms: null, costUsd: before + (billed ? price : 0), error: errText(err) };
  }
  await writeFile(file, JSON.stringify(saved, null, 2));
  return saved;
}

async function judge(p: Prompt, model: ImageModelId, saved: Saved): Promise<Saved> {
  if (!saved.ok || !isTextKind(p.kind) || (saved.read !== undefined && !saved.judgeError) || stop) return saved;
  const jpg = await sharp(await readFile(imagePath(p.id, model))).jpeg({ quality: 88 }).toBuffer();
  try {
    const out = await chat({
      model: judgeModel,
      // Busy images (a protest, a street of signs) need room; 300 tokens cut three readings off.
      maxTokens: 1500,
      messages: [
        { role: 'system', content: JUDGE_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Transcribe the writing in this image.' },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpg.toString('base64')}` } },
          ],
        },
      ],
    });
    const cost = chatCostUsd(judgeModel, out.promptTokens, out.completionTokens);
    spent += cost;
    saved.judgeUsd = (saved.judgeUsd ?? 0) + cost;
    try {
      const answer = z.object({ text: z.array(z.string()).catch([]) }).parse(extractJson(out.text));
      saved.read = answer.text.map((t) => t.trim()).filter(Boolean).join(' / ');
      saved.judgeError = null;
    } catch {
      saved.judgeError = `unreadable answer (finish_reason ${out.finishReason ?? 'none'}): ${out.text.slice(0, 200).replace(/\s+/g, ' ')}`;
    }
  } catch (err) {
    if (isFatal(err)) stop = errText(err);
    saved.judgeError = errText(err);
  }
  await writeFile(recordPath(p.id, model), JSON.stringify(saved, null, 2));
  return saved;
}

async function main() {
  const all = PromptFile.parse(JSON.parse(await readFile(path.join('evals', 'prompts.json'), 'utf8'))).prompts;
  const prompts = only ? all.filter((p) => only.includes(p.id)) : all;
  if (only && prompts.length !== only.length) throw new Error(`unknown prompt id in --only; known: ${all.map((p) => p.id).join(', ')}`);
  await mkdir(workDir, { recursive: true });
  await mkdir(thumbDir, { recursive: true });

  // What this run id has cost so far, from the records an earlier attempt saved.
  const routesFile = path.join(workDir, 'routes.json');
  const routes: Record<string, Routed> = (await readJson<Record<string, Routed>>(routesFile)) ?? {};
  spent += Object.values(routes).reduce((s, r) => s + r.costUsd, 0);
  let pending = 0;
  let pendingUsd = 0;
  for (const p of prompts) {
    for (const m of MODELS) {
      const s = await readJson<Saved>(recordPath(p.id, m));
      spent += (s?.costUsd ?? 0) + (s?.judgeUsd ?? 0);
      if (!s?.ok) {
        pending++;
        pendingUsd += IMAGE_MODELS[m].pricePerImageUsd;
      }
    }
  }
  const chatGuess = prompts.length * 0.0003 + prompts.filter((p) => isTextKind(p.kind)).length * 2 * 0.0006 + (only ? 0 : 0.01);
  console.log(
    `run ${runId}: ${prompts.length} prompts, ${pending} renders to make (${formatUsd(pendingUsd)}), about ${formatUsd(chatGuess)} of chat calls; ` +
      `spent so far ${formatUsd(spent)}, cap ${formatUsd(maxUsd)}; judge ${judgeModel}`,
  );
  if (flag('--dry-run')) return;
  if (!isSet('SINGULAR_API_KEY')) throw new Error('SINGULAR_API_KEY is not set in .env');

  // Route every prompt both ways (cheap, and kept so a resumed run routes the same way).
  await pool(
    prompts.filter((p) => !routes[p.id]),
    4,
    async (p) => {
      const r = await routeBoth(p.prompt);
      routes[p.id] = r;
      spent += r.costUsd;
    },
  );
  await writeFile(routesFile, JSON.stringify(routes, null, 2));

  // One lane per model, so neither model's times include waiting on the other.
  const results: Record<string, Partial<Record<ImageModelId, Saved>>> = {};
  await Promise.all(
    MODELS.map(async (model) => {
      for (const p of prompts) {
        const saved = await judge(p, model, await render(p, model));
        (results[p.id] ??= {})[model] = saved;
        const extra = isTextKind(p.kind) && saved.read !== undefined ? ` read "${saved.read}"` : '';
        console.log(`${saved.ok ? 'ok  ' : 'FAIL'} ${model.padEnd(11)} ${p.id.padEnd(14)} ${saved.ms ? `${(saved.ms / 1000).toFixed(1)} s` : saved.error}${extra}`);
      }
    }),
  );

  const items: EvalItem[] = prompts.map((p) => {
    const r = routes[p.id];
    const renders = Object.fromEntries(
      MODELS.map((m) => {
        const s = results[p.id][m]!;
        const scored = s.ok && isTextKind(p.kind) && p.expected && s.read !== undefined ? scoreText(p.expected, s.read) : null;
        const out: EvalRender = {
          ms: s.ok ? s.ms : null,
          costUsd: s.costUsd,
          thumb: s.ok ? `/evals/${runId}/${thumbName(p.id, m)}` : null,
          read: isTextKind(p.kind) ? (s.read ?? null) : null,
          exact: scored ? scored.exact : null,
          cer: scored ? scored.cer : null,
          error: s.error ?? (s.judgeError ? `judge: ${s.judgeError}` : null),
        };
        return [m, out];
      }),
    ) as Record<ImageModelId, EvalRender>;
    return {
      id: p.id,
      kind: p.kind,
      prompt: p.prompt,
      expected: p.expected,
      route: { rules: r.rules, classifier: r.classifier ? { ...r.classifier, costUsd: r.costUsd } : null, classifierError: r.classifierError },
      renders,
    };
  });

  let router: EvalReport['router'] = null;
  if (!only && !stop) {
    const scored = await runRouterEval();
    router = scored.router;
    spent += scored.spendUsd;
  }

  const report: EvalReport = {
    ranAt: new Date().toISOString(),
    judgeModel,
    routerModel: config().routerModel,
    note:
      `One render per prompt and model at ${SIZE}, so a single prompt moves a row by several points. ` +
      'The judge is a small vision model and can tidy up a near miss, so the images are below to check by eye.',
    items,
    modes: summarize(items),
    router,
    spendUsd: Number(spent.toFixed(4)),
  };
  const dir = path.join('evals', 'results');
  await mkdir(dir, { recursive: true });
  const out = path.join(dir, only ? `${runId}-only.json` : `${runId}.json`);
  await writeFile(out, JSON.stringify(report, null, 2) + '\n');
  if (!only) await writeFile(path.join(dir, 'latest.json'), JSON.stringify(report, null, 2) + '\n');

  const pct = (x: number | null) => (x == null ? '-' : `${Math.round(x * 100)}%`);
  for (const m of report.modes) {
    console.log(
      `${m.label.padEnd(30)} text exact ${pct(m.textExact).padStart(4)}  errors ${pct(m.textCer).padStart(4)}  ` +
        `mean ${m.meanSeconds?.toFixed(1) ?? '-'} s  ${formatUsd(m.perImageUsd)} an image  GPT Image 2 ${pct(m.bestShare)}`,
    );
  }
  if (router) console.log(`router on ${router.labeled} labelled prompts: rules ${pct(router.rules.accuracy)}, with classifier ${pct(router.classifier?.accuracy ?? null)}`);
  if (stop) console.log(`stopped early: ${stop}`);
  console.log(`spent about ${formatUsd(spent)} on Singular; wrote ${out}${only ? '' : ' and latest.json'}`);
  if (stop || items.some((it) => MODELS.some((m) => it.renders[m].error))) process.exit(2);
}

main().catch((err) => {
  console.error(String((err as Error)?.message ?? err));
  process.exit(1);
});
