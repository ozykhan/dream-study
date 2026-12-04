// Renders every prompt in evals/prompts.json once on each image model on fal at 1024x1024, has a
// vision model (through Singular) read the text back, routes each prompt with the rules and with the classifier, scores the
// labelled router set (evals/router.ts), and writes evals/results/<run>.json and latest.json for the
// /evals page. Full images go to .data/evals/<run>/ (not committed), 512 px thumbnails to
// apps/web/public/evals/<run>/. Running again on the same day resumes: renders and readings already saved
// are not paid for twice, and failed ones are tried again.
//   npm run eval                     (needs FAL_KEY and SINGULAR_API_KEY in .env; about $1.65 for the 22 prompts)
//   npm run eval -- --dry-run        (prints the plan and the most it can spend; calls nothing)
//   npm run eval -- --only mug,fox   (just those prompts, for a first look; leaves latest.json alone)
// It stops before going over EVAL_MAX_USD (default 2.10) for the run.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Config, Effect, Ref, Schema } from 'effect';
import sharp from 'sharp';
import { AppConfig } from '../src/config';
import { isModelError } from '../src/errors';
import { isTextKind, scoreText, summarize, type EvalItem, type EvalRender, type EvalReport } from '../src/evals';
import { makeDir, readJsonFile, readJsonIfExists, writeJsonFile } from '../src/files';
import { chatCostUsd, formatUsd, IMAGE_MODELS, type ImageModelId } from '@dream-study/contract/models';
import { orElse } from '../src/schemas';
import { Fal } from '../src/fal';
import { extractJson, Singular } from '../src/singular';
import { requireSet, runScript, ScriptError, SomeFailed } from '../scripts/runtime';
import { FATAL, routeBoth, runRouterEval, type Routed } from './router';

const MODELS: ImageModelId[] = ['flux-2-dev', 'gpt-image-2'];
const SIZE = '1024x1024';

export const JUDGE_SYSTEM_PROMPT = `You read the writing in images for an evaluation. Transcribe every piece of writing you can see, exactly as it appears, letter by letter: keep misspellings, missing, extra or swapped letters, accents and dots on letters, and odd characters. Do not correct, complete or guess words, and leave out writing you cannot make out. Reply with one JSON object and nothing else: {"text": ["each separate piece of writing, in reading order"]}. Use {"text": []} if there is no writing.`;

const PromptFile = Schema.Struct({
  prompts: Schema.Array(
    Schema.Struct({
      id: Schema.String.check(Schema.isPattern(/^[a-z0-9-]+$/)),
      kind: Schema.Literals(['text', 'long-text', 'object', 'plain']),
      prompt: Schema.String,
      expected: Schema.NullOr(Schema.String),
    }),
  ),
});
type Prompt = (typeof PromptFile.Type)['prompts'][number];

const JudgeAnswer = Schema.Struct({ text: orElse(Schema.Array(Schema.String), []) });
const decodeJudgeAnswer = Schema.decodeUnknownSync(JudgeAnswer);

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
const workDir = path.join('.data', 'evals', runId);
// Thumbnails are static files of the frontend, which serves them at /evals/<run>/.
const thumbDir = path.join('..', 'web', 'public', 'evals', runId);
const recordPath = (id: string, model: ImageModelId) => path.join(workDir, `${id}.${model}.json`);
const imagePath = (id: string, model: ImageModelId) => path.join(workDir, `${id}.${model}.jpg`);
const thumbName = (id: string, model: ImageModelId) => `${id}.${model}.webp`;

const errText = (err: unknown) => (isModelError(err) ? `${err.code}: ${err.detail || err.message}` : String((err as Error)?.message ?? err)).slice(0, 300);
const isFatal = (err: unknown) => isModelError(err) && FATAL.includes(err.code);

/** Saves a render's full JPEG and its 512 px thumbnail. */
const saveRender = (p: Prompt, model: ImageModelId, bytes: Buffer) =>
  Effect.tryPromise(async () => {
    await writeFile(imagePath(p.id, model), await sharp(bytes).jpeg({ quality: 92, mozjpeg: true }).toBuffer());
    await sharp(bytes).resize({ width: 512, height: 512, fit: 'inside' }).webp({ quality: 80 }).toFile(path.join(thumbDir, thumbName(p.id, model)));
  });

const main = Effect.gen(function* () {
  const { routerModel } = yield* AppConfig;
  const maxUsd = yield* Config.Finite('EVAL_MAX_USD').pipe(Config.withDefault(2.1));
  const judgeModel = yield* Config.String('EVAL_JUDGE_MODEL').pipe(Config.withDefault(routerModel));
  const singular = yield* Singular;
  const fal = yield* Fal;

  const all = (yield* readJsonFile<unknown>(path.join('evals', 'prompts.json')).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PromptFile)))).prompts;
  const prompts = only ? all.filter((p) => only.includes(p.id)) : all;
  if (only && prompts.length !== only.length) {
    return yield* new ScriptError({ message: `unknown prompt id in --only; known: ${all.map((p) => p.id).join(', ')}` });
  }
  yield* makeDir(workDir);
  yield* makeDir(thumbDir);

  // What this run id has cost so far, from the records an earlier attempt saved.
  const routesFile = path.join(workDir, 'routes.json');
  const routes: Record<string, Routed> = (yield* readJsonIfExists<Record<string, Routed>>(routesFile)) ?? {};
  let spentBefore = Object.values(routes).reduce((s, r) => s + r.costUsd, 0);
  let pending = 0;
  let pendingUsd = 0;
  for (const p of prompts) {
    for (const m of MODELS) {
      const s = yield* readJsonIfExists<Saved>(recordPath(p.id, m));
      spentBefore += (s?.costUsd ?? 0) + (s?.judgeUsd ?? 0);
      if (!s?.ok) {
        pending++;
        pendingUsd += IMAGE_MODELS[m].pricePerImageUsd;
      }
    }
  }
  const chatGuess = prompts.length * 0.0003 + prompts.filter((p) => isTextKind(p.kind)).length * 2 * 0.0006 + (only ? 0 : 0.01);
  console.log(
    `run ${runId}: ${prompts.length} prompts, ${pending} renders to make (${formatUsd(pendingUsd)}), about ${formatUsd(chatGuess)} of chat calls; ` +
      `spent so far ${formatUsd(spentBefore)}, cap ${formatUsd(maxUsd)}; judge ${judgeModel}`,
  );
  if (flag('--dry-run')) return;
  yield* requireSet('FAL_KEY');
  yield* requireSet('SINGULAR_API_KEY');

  const spent = yield* Ref.make(spentBefore);
  /** Why the run stopped calling the providers (a key or balance problem), once it has. */
  const stop = yield* Ref.make<string | null>(null);
  const addSpend = (usd: number) => Ref.update(spent, (s) => s + usd);

  const render = (p: Prompt, model: ImageModelId) =>
    Effect.gen(function* () {
      const saved = yield* readJsonIfExists<Saved>(recordPath(p.id, model));
      if (saved?.ok) return saved;
      const stopped = yield* Ref.get(stop);
      if (stopped) return saved ?? { ok: false, ms: null, costUsd: 0, error: `not run: ${stopped}` };
      const price = IMAGE_MODELS[model].pricePerImageUsd;
      // Reserved before the call, so the other lane sees it.
      const reserved = yield* Ref.modify(spent, (s): [boolean, number] => (s + price > maxUsd ? [false, s] : [true, s + price]));
      if (!reserved) return saved ?? { ok: false, ms: null, costUsd: 0, error: `not run: it would go over EVAL_MAX_USD ($${maxUsd})` };
      const before = saved?.costUsd ?? 0;
      const next = yield* fal.generateImage({ model, prompt: p.prompt, width: 1024, height: 1024 }).pipe(
        Effect.matchEffect({
          onFailure: (err) =>
            Effect.gen(function* () {
              if (!err.billed) yield* addSpend(-price);
              if (isFatal(err)) yield* Ref.set(stop, errText(err));
              return { ok: false, ms: null, costUsd: before + (err.billed ? price : 0), error: errText(err) } satisfies Saved;
            }),
          onSuccess: (out) =>
            saveRender(p, model, out.bytes).pipe(
              Effect.as<Saved>({ ok: true, ms: out.ms, costUsd: before + price, error: null }),
              // Rendered and paid for, but not saved: it is tried again on the next run.
              Effect.catch((err) => Effect.succeed<Saved>({ ok: false, ms: null, costUsd: before + price, error: errText(err) })),
            ),
        }),
      );
      yield* writeJsonFile(recordPath(p.id, model), next);
      return next;
    });

  const judge = (p: Prompt, model: ImageModelId, saved: Saved) =>
    Effect.gen(function* () {
      if (!saved.ok || !isTextKind(p.kind) || (saved.read !== undefined && !saved.judgeError) || (yield* Ref.get(stop))) return saved;
      const jpg = yield* Effect.tryPromise(async () => sharp(await readFile(imagePath(p.id, model))).jpeg({ quality: 88 }).toBuffer());
      yield* singular
        .chat({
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
        })
        .pipe(
          Effect.flatMap((out) => {
            const cost = chatCostUsd(judgeModel, out.promptTokens, out.completionTokens);
            saved.judgeUsd = (saved.judgeUsd ?? 0) + cost;
            try {
              const answer = decodeJudgeAnswer(extractJson(out.text));
              saved.read = answer.text
                .map((t) => t.trim())
                .filter(Boolean)
                .join(' / ');
              saved.judgeError = null;
            } catch {
              saved.judgeError = `unreadable answer (finish_reason ${out.finishReason ?? 'none'}): ${out.text.slice(0, 200).replace(/\s+/g, ' ')}`;
            }
            return addSpend(cost);
          }),
          Effect.catch((err) =>
            Effect.gen(function* () {
              if (isFatal(err)) yield* Ref.set(stop, errText(err));
              saved.judgeError = errText(err);
            }),
          ),
        );
      yield* writeJsonFile(recordPath(p.id, model), saved);
      return saved;
    });

  // Route every prompt both ways (cheap, and kept so a resumed run routes the same way).
  yield* Effect.forEach(
    prompts.filter((p) => !routes[p.id]),
    (p) =>
      routeBoth(p.prompt).pipe(
        Effect.tap((r) => {
          routes[p.id] = r;
          return addSpend(r.costUsd);
        }),
      ),
    { concurrency: 4, discard: true },
  );
  yield* writeJsonFile(routesFile, routes);

  // One lane per model, so neither model's times include waiting on the other.
  const results: Record<string, Partial<Record<ImageModelId, Saved>>> = {};
  yield* Effect.forEach(
    MODELS,
    (model) =>
      Effect.forEach(
        prompts,
        (p) =>
          render(p, model).pipe(
            Effect.flatMap((saved) => judge(p, model, saved)),
            Effect.map((saved) => {
              (results[p.id] ??= {})[model] = saved;
              const extra = isTextKind(p.kind) && saved.read !== undefined ? ` read "${saved.read}"` : '';
              console.log(`${saved.ok ? 'ok  ' : 'FAIL'} ${model.padEnd(11)} ${p.id.padEnd(14)} ${saved.ms ? `${(saved.ms / 1000).toFixed(1)} s` : saved.error}${extra}`);
            }),
          ),
        { discard: true },
      ),
    { concurrency: 'unbounded', discard: true },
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

  const stopped = yield* Ref.get(stop);
  let router: EvalReport['router'] = null;
  if (!only && !stopped) {
    const scored = yield* runRouterEval();
    router = scored.router;
    yield* addSpend(scored.spendUsd);
  }

  const spendUsd = yield* Ref.get(spent);
  const report: EvalReport = {
    ranAt: new Date().toISOString(),
    imageProvider: 'fal',
    judgeModel,
    routerModel,
    note:
      `One render per prompt and model at ${SIZE}, so a single prompt moves a row by several points. ` +
      'The judge is a small vision model and can tidy up a near miss, so the images are below to check by eye.',
    items,
    modes: summarize(items),
    router,
    spendUsd: Number(spendUsd.toFixed(4)),
  };
  const dir = path.join('evals', 'results');
  yield* makeDir(dir);
  const out = path.join(dir, only ? `${runId}-only.json` : `${runId}.json`);
  yield* writeJsonFile(out, report);
  if (!only) yield* writeJsonFile(path.join(dir, 'latest.json'), report);

  const pct = (x: number | null) => (x == null ? '-' : `${Math.round(x * 100)}%`);
  for (const m of report.modes) {
    console.log(
      `${m.label.padEnd(30)} text exact ${pct(m.textExact).padStart(4)}  errors ${pct(m.textCer).padStart(4)}  ` +
        `mean ${m.meanSeconds?.toFixed(1) ?? '-'} s  ${formatUsd(m.perImageUsd)} an image  GPT Image 2 ${pct(m.bestShare)}`,
    );
  }
  if (router) console.log(`router on ${router.labeled} labelled prompts: rules ${pct(router.rules.accuracy)}, with classifier ${pct(router.classifier?.accuracy ?? null)}`);
  if (stopped) console.log(`stopped early: ${stopped}`);
  console.log(`spent about ${formatUsd(spendUsd)} (images on fal, chat on Singular); wrote ${out}${only ? '' : ' and latest.json'}`);
  if (stopped || items.some((it) => MODELS.some((m) => it.renders[m].error))) return yield* new SomeFailed();
});

runScript(main);
