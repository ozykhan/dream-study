// Newer image models against the ones the app uses, on fal (about $3.05 at list prices). Three parts:
//   1. make: the eval's 22 prompts (evals/prompts.json) on FLUX 3.1 Fast, and the 9 hard ones (long
//      text and fiddly objects) on Nano Banana 3 and GPT Image 2.6 Sunburst at medium quality. The
//      judge reads the writing back as in evals/run.ts. FLUX.2 [dev] and GPT Image 2 come from the last
//      full eval (evals/results/latest.json), so they cost nothing here.
//   2. edit: eight changes to the three seed images (apps/api/seed/dream): the six from the wording
//      test, new words on the shop sign and a third person behind the couple. On Nano Banana 2 (what
//      the app sends text, object and group edits to), Nano Banana 3, FLUX 3.1 Fast and MAI-Image-2.7.
//      FLUX.2 [dev] edit comes from the wording test for the six and is made here for the two new ones.
//      The judge reads the shop sign after every shop edit.
//   3. cutout: eight cut outs of repo images on Bria RMBG 2.0 (what the app uses), RMBG-3, and Bria's
//      Guided Remove Background where words say what to keep ("only the woman in the yellow raincoat").
// fal sends no price with an image. The prices below are list prices (FLUX 3.1 is at half price until
// 2026-12-17; the token-billed models are estimates at 1 MP), so the spend this prints is an estimate.
// Writes evals/results/models-<run>/report.json and one small picture per result next to it (cut outs
// as WebP with their transparency).
//   npm run eval:models -- --dry-run          (prints the plan, calls nothing)
//   npm run eval:models                       (needs FAL_KEY and SINGULAR_API_KEY in .env)
//   npm run eval:models -- --only edit,cutout (some parts: make, edit, cutout)
// A second run with the same --run id (today's date by default) keeps what is there and pays only for
// what is missing or failed. Stops before going over EVAL_MODELS_MAX_USD (default 3.50) in one run.
// One picture per model and case: it shows what each model does, it does not measure a rate.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { Config, Effect, Schema } from 'effect';
import sharp from 'sharp';
import { chatCostUsd } from '@dream-study/contract/models';
import type { EvalModelId } from '@dream-study/contract/evals';
import { AppConfig } from '../src/config';
import { isModelError } from '../src/errors';
import { isTextKind, JUDGE_SYSTEM_PROMPT, scoreText, type EvalKind, type EvalReport } from '../src/evals';
import { buildEditInput, buildToolInput, Fal, type FalResult } from '../src/fal';
import { makeDir, readBytes, readJsonFile, readJsonIfExists, writeBytes, writeJsonFile } from '../src/files';
import { CUTOUT_MAX_PIXELS, editSourceUri, toolSourceUri } from '../src/images';
import { orElse } from '../src/schemas';
import { extractJson, Singular } from '../src/singular';
import { requireSet, runScript, ScriptError, SomeFailed } from '../scripts/runtime';

// ---------- the models ----------

type Part = 'make' | 'edit' | 'cutout';
const PARTS: Part[] = ['make', 'edit', 'cutout'];

/** What one model takes: the prompt (null for a cut out with no words) and, for an edit or a cut out, the image. */
type Input = { prompt: string | null; imageUri: string | null };
type Model = {
  id: string;
  label: string;
  part: Part;
  /** In the app today; the others are candidates. */
  now: boolean;
  endpoint: string;
  /** List price for one 1 MP result, or an estimate for the token-billed ones. */
  usd: number;
  input: (a: Input) => Record<string, unknown>;
};

const need = <T>(value: T | null, what: string): T => {
  if (value === null) throw new Error(`${what} is missing`);
  return value;
};

const MODELS: Model[] = [
  // make
  { id: 'flux-2-dev', label: 'FLUX.2 [dev]', part: 'make', now: true, endpoint: 'fal-ai/flux-2', usd: 0.012, input: () => ({}) },
  { id: 'gpt-image-2', label: 'GPT Image 2 (medium)', part: 'make', now: true, endpoint: 'openai/gpt-image-2', usd: 0.06, input: () => ({}) },
  {
    id: 'flux-3.1-fast',
    label: 'FLUX 3.1 Fast',
    part: 'make',
    now: false,
    endpoint: 'blackforestlabs/flux-3.1/fast/text-to-image',
    usd: 0.015,
    input: (a) => ({ prompt: need(a.prompt, 'prompt'), resolution: '1k', aspect_ratio: '1:1', output_format: 'jpeg', sync_mode: true }),
  },
  {
    id: 'nano-banana-3',
    label: 'Nano Banana 3',
    part: 'make',
    now: false,
    endpoint: 'google/nano-banana-3',
    usd: 0.04,
    input: (a) => ({ prompt: need(a.prompt, 'prompt'), aspect_ratio: '1:1', resolution: '1K', num_images: 1, output_format: 'jpeg', limit_generations: true, sync_mode: true }),
  },
  {
    id: 'gpt-image-2.6',
    label: 'GPT Image 2.6 Sunburst (medium)',
    part: 'make',
    now: false,
    endpoint: 'openai/gpt-image-2.6/sunburst/text-to-image',
    usd: 0.05,
    input: (a) => ({ prompt: need(a.prompt, 'prompt'), image_size: { width: 1024, height: 1024 }, quality: 'medium', num_images: 1, output_format: 'jpeg', sync_mode: true }),
  },
  // edit
  {
    id: 'flux-2-edit',
    label: 'FLUX.2 [dev] edit',
    part: 'edit',
    now: true,
    endpoint: 'fal-ai/flux-2/edit',
    usd: 0.024,
    input: (a) => buildEditInput('flux-2-edit', { prompt: need(a.prompt, 'prompt'), imageUri: need(a.imageUri, 'image'), aspect: '1:1' }),
  },
  {
    id: 'nano-banana-2-edit',
    label: 'Nano Banana 2 edit',
    part: 'edit',
    now: true,
    endpoint: 'fal-ai/nano-banana-2/edit',
    usd: 0.08,
    input: (a) => buildEditInput('nano-banana-2-edit', { prompt: need(a.prompt, 'prompt'), imageUri: need(a.imageUri, 'image'), aspect: '1:1' }),
  },
  {
    id: 'nano-banana-3-edit',
    label: 'Nano Banana 3 edit',
    part: 'edit',
    now: false,
    endpoint: 'google/nano-banana-3/edit',
    usd: 0.045,
    input: (a) => ({
      prompt: need(a.prompt, 'prompt'),
      image_urls: [need(a.imageUri, 'image')],
      aspect_ratio: 'auto',
      resolution: '1K',
      num_images: 1,
      output_format: 'jpeg',
      limit_generations: true,
      sync_mode: true,
    }),
  },
  {
    id: 'flux-3.1-fast-edit',
    label: 'FLUX 3.1 Fast edit',
    part: 'edit',
    now: false,
    endpoint: 'blackforestlabs/flux-3.1/fast/edit-image',
    usd: 0.015,
    input: (a) => ({ prompt: need(a.prompt, 'prompt'), image_urls: [need(a.imageUri, 'image')], resolution: '1k', aspect_ratio: 'auto', output_format: 'jpeg', sync_mode: true }),
  },
  {
    id: 'mai-image-2.7-edit',
    label: 'MAI-Image-2.7 edit',
    part: 'edit',
    now: false,
    endpoint: 'microsoft/mai-image-2.7/edit',
    usd: 0.045,
    input: (a) => ({ prompt: need(a.prompt, 'prompt'), image_urls: [need(a.imageUri, 'image')], resolution: '1K', output_format: 'jpeg', sync_mode: true }),
  },
  // cutout
  { id: 'rmbg-2', label: 'Bria RMBG 2.0', part: 'cutout', now: true, endpoint: 'fal-ai/bria/background/remove', usd: 0.018, input: (a) => buildToolInput('cutout', need(a.imageUri, 'image')) },
  {
    id: 'rmbg-3',
    label: 'Bria RMBG-3',
    part: 'cutout',
    now: false,
    endpoint: 'bria/rmbg-3',
    usd: 0.018,
    input: (a) => ({ image_url: need(a.imageUri, 'image'), ...(a.prompt ? { prompt: a.prompt } : {}), sync_mode: true }),
  },
  {
    id: 'bria-guided',
    label: 'Bria Guided Remove Background',
    part: 'cutout',
    now: false,
    endpoint: 'bria/guided-remove-background',
    usd: 0.03,
    input: (a) => ({ image_url: need(a.imageUri, 'image'), prompt: need(a.prompt, 'prompt'), sync_mode: true }),
  },
];
const model = (id: string) => MODELS.find((m) => m.id === id)!;

// ---------- the cases ----------

const PromptFile = Schema.Struct({
  prompts: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.Literals(['text', 'long-text', 'object', 'plain']), prompt: Schema.String, expected: Schema.NullOr(Schema.String) })),
});
/** The prompts the hard-route candidates are tried on: the ones the app sends to GPT Image 2, or where FLUX.2 slipped. */
const isHard = (kind: EvalKind) => kind === 'long-text' || kind === 'object';
const MAKE_NEW = ['flux-3.1-fast', 'nano-banana-3', 'gpt-image-2.6'];
const MAKE_NOW: EvalModelId[] = ['flux-2-dev', 'gpt-image-2'];
const BASELINE_RUN = '2026-12-04';

/** Edits beyond the wording test's six (which are read from its report). */
const MORE_EDITS: Array<{ id: string; source: string; prompt: string; expected: string | null; tests: string }> = [
  {
    id: 'shop-new-words',
    source: 'shop-sign',
    tests: 'new words on a sign, in its lettering',
    prompt: 'Change the words on the wooden sign to "OPEN ALL NIGHT" in the same painted lettering and colours; keep the shop, the rainy street, the light and the framing unchanged.',
    expected: 'OPEN ALL NIGHT',
  },
  {
    id: 'two-people-third',
    source: 'two-people',
    tests: 'a third person added to a group',
    prompt: 'Add an older woman with a red umbrella walking on the pavement behind the couple, on the left; keep the couple, their clothes and faces, the blue umbrella, the poses and the framing unchanged.',
    expected: null,
  },
];
const EDIT_NEW = ['nano-banana-2-edit', 'nano-banana-3-edit', 'flux-3.1-fast-edit', 'mai-image-2.7-edit'];
const WORDING_RUN = 'wording-2026-12-06';

/** Cut outs of pictures already in the repo. `models` run on it; a prompt says what to keep. */
const CUTOUTS: Array<{ id: string; file: string; prompt: string | null; tests: string; models: string[] }> = [
  { id: 'couple', file: 'seed/flux-two-people.jpg', prompt: null, tests: 'two people and an umbrella', models: ['rmbg-2', 'rmbg-3'] },
  { id: 'couple-woman', file: 'seed/flux-two-people.jpg', prompt: 'only the woman in the yellow raincoat', tests: 'one person out of two', models: ['rmbg-3', 'bria-guided'] },
  { id: 'oud', file: 'seed/gpt-hands.jpg', prompt: null, tests: 'hands on an instrument, thin strings', models: ['rmbg-2', 'rmbg-3'] },
  { id: 'oud-only', file: 'seed/gpt-hands.jpg', prompt: 'only the oud, without the hands', tests: 'an object out of the hands holding it', models: ['rmbg-3', 'bria-guided'] },
  { id: 'desk', file: `evals/results/${WORDING_RUN}/new-detailed-desk-new.jpg`, prompt: null, tests: 'many objects seen from above', models: ['rmbg-2', 'rmbg-3'] },
  { id: 'desk-mug', file: `evals/results/${WORDING_RUN}/new-detailed-desk-new.jpg`, prompt: 'only the white mug of coffee', tests: 'one object out of many', models: ['rmbg-3', 'bria-guided'] },
  { id: 'fruit', file: `evals/results/${WORDING_RUN}/new-apples-pears-new.jpg`, prompt: null, tests: 'several separate objects', models: ['rmbg-2', 'rmbg-3'] },
  {
    id: 'shop-sign',
    file: 'seed/flux-shop-sign.jpg',
    prompt: 'only the wooden sign with its words',
    tests: 'a sign out of a street scene',
    models: ['rmbg-2', 'rmbg-3', 'bria-guided'],
  },
];

// ---------- the report ----------

type Shot = {
  model: string;
  /** Path from apps/api: in this run's folder, or a picture an earlier run made (`from`). */
  file: string | null;
  ms: number | null;
  usd: number;
  ok: boolean;
  error?: string;
  /** Where a picture this run did not make comes from. */
  from?: string;
  read?: string | null;
  exact?: boolean | null;
  cer?: number | null;
};
type Case = { part: Part; id: string; tests: string; kind?: EvalKind; source: string | null; prompt: string | null; expected: string | null; shots: Shot[] };
type Report = {
  run: string;
  ranAt: string;
  judgeModel: string;
  note: string;
  spentUsd: { fal: number; singular: number };
  models: Array<Omit<Model, 'input'>>;
  cases: Case[];
};

const SAVED_PX = 640;
const FATAL = ['no_key', 'auth', 'balance'];
const JudgeAnswer = Schema.Struct({ text: orElse(Schema.Array(Schema.String), []) });
const decodeJudgeAnswer = Schema.decodeUnknownSync(JudgeAnswer);
/** A judge reading is a short chat call with one image: an estimate for the plan, the real cost is counted from tokens. */
const JUDGE_ESTIMATE_USD = 0.0015;

const args = process.argv.slice(2);
const flag = (name: string) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : undefined);
const dryRun = args.includes('--dry-run');
const only = flag('--only')
  ?.split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const run = flag('--run') ?? new Date().toISOString().slice(0, 10);

/** The judge's answer as one reading, scored against what the case expects; null when it can't be read. */
function reading(text: string, expected: string): { read: string; exact: boolean; cer: number } | null {
  try {
    const read = decodeJudgeAnswer(extractJson(text))
      .text.map((t) => t.trim())
      .filter(Boolean)
      .join(' / ');
    return { read, ...scoreText(expected, read) };
  } catch {
    return null;
  }
}

const describe = (err: unknown) => (isModelError(err) ? `${err.code} ${err.detail || err.message}`.slice(0, 300) : String((err as Error)?.message ?? err).slice(0, 300));

type WordingCase = { part: string; id: string; input: string; new: { prompt: string; file: string | null; ms: number | null; ok: boolean } };

const program = Effect.gen(function* () {
  const parts = only ? PARTS.filter((p) => only.includes(p)) : PARTS;
  if (only && parts.length !== only.length) return yield* new ScriptError({ message: `unknown part in --only; known: ${PARTS.join(', ')}` });
  const { routerModel } = yield* AppConfig;
  const maxUsd = yield* Config.Finite('EVAL_MODELS_MAX_USD').pipe(Config.withDefault(3.5));
  if (maxUsd <= 0) return yield* new ScriptError({ message: 'EVAL_MODELS_MAX_USD must be above 0' });
  const judgeModel = yield* Config.String('EVAL_JUDGE_MODEL').pipe(Config.withDefault(routerModel));

  const dir = path.join('evals', 'results', `models-${run}`);
  const reportFile = path.join(dir, 'report.json');
  const earlier = yield* readJsonIfExists<Report>(reportFile);
  const before = new Map((earlier?.cases ?? []).map((c) => [`${c.part}/${c.id}`, c]));
  /** A shot made in an earlier run with this id, whose picture is still there. */
  const done = (part: Part, id: string, modelId: string) => {
    const s = before.get(`${part}/${id}`)?.shots.find((x) => x.model === modelId);
    return s?.ok && s.file && existsSync(s.file) ? s : null;
  };
  /** A picture from an older run, with the reading an earlier run of this script already made of it. */
  const baseline = (part: Part, id: string, shot: Shot): Shot => {
    const s = before.get(`${part}/${id}`)?.shots.find((x) => x.model === shot.model && x.from === shot.from);
    return s?.read !== undefined ? { ...shot, read: s.read, exact: s.exact, cer: s.cer } : shot;
  };

  // ---------- the cases, with what earlier runs already made ----------

  const cases: Case[] = [];
  /** What to call: a case, a model, and the inputs. */
  const todo: Array<{ c: Case; m: Model; source: string | null }> = [];
  const plan = (c: Case, ids: string[], source: string | null) => {
    for (const id of ids) {
      const had = done(c.part, c.id, id);
      if (had) c.shots.push(had);
      else todo.push({ c, m: model(id), source });
    }
  };

  if (parts.includes('make')) {
    const prompts = (yield* readJsonFile<unknown>(path.join('evals', 'prompts.json')).pipe(Effect.flatMap(Schema.decodeUnknownEffect(PromptFile)))).prompts;
    const latest = yield* readJsonFile<EvalReport>(path.join('evals', 'results', 'latest.json'));
    for (const p of prompts) {
      const c: Case = { part: 'make', id: p.id, tests: p.kind, kind: p.kind, source: null, prompt: p.prompt, expected: p.expected, shots: [] };
      const old = latest.items.find((it) => it.id === p.id);
      for (const m of MAKE_NOW) {
        const r = old?.renders[m];
        if (!r?.thumb) continue;
        // The last full eval's thumbnails live with the frontend, which serves them at /evals/<run>/.
        c.shots.push({ model: m, file: path.join('..', 'web', 'public', r.thumb), ms: r.ms, usd: r.costUsd, ok: true, from: `eval ${BASELINE_RUN}`, read: r.read, exact: r.exact, cer: r.cer });
      }
      plan(c, isHard(p.kind) ? MAKE_NEW : ['flux-3.1-fast'], null);
      cases.push(c);
    }
  }

  if (parts.includes('edit')) {
    const wording = yield* readJsonFile<{ cases: WordingCase[] }>(path.join('evals', 'results', WORDING_RUN, 'report.json'));
    const six = wording.cases.filter((w) => w.part === 'edit');
    for (const w of six) {
      const source = w.input.match(/seed\/dream\/([a-z-]+)\.jpg/)?.[1] ?? null;
      const expected = source === 'shop-sign' ? 'OPEN LATE' : null;
      const c: Case = { part: 'edit', id: w.id, tests: 'from the wording test', source, prompt: w.new.prompt, expected, shots: [] };
      if (w.new.ok && w.new.file)
        c.shots.push(baseline('edit', w.id, { model: 'flux-2-edit', file: path.join('evals', 'results', WORDING_RUN, w.new.file), ms: w.new.ms, usd: 0.024, ok: true, from: WORDING_RUN }));
      plan(c, EDIT_NEW, source);
      cases.push(c);
    }
    for (const e of MORE_EDITS) {
      const c: Case = { part: 'edit', id: e.id, tests: e.tests, source: e.source, prompt: e.prompt, expected: e.expected, shots: [] };
      plan(c, ['flux-2-edit', ...EDIT_NEW], e.source);
      cases.push(c);
    }
  }

  if (parts.includes('cutout')) {
    for (const k of CUTOUTS) {
      const c: Case = { part: 'cutout', id: k.id, tests: k.tests, source: k.file, prompt: k.prompt, expected: null, shots: [] };
      plan(c, k.models, k.file);
      cases.push(c);
    }
  }

  // Readings still to make: text to read on a picture made earlier but not read yet are counted too.
  const judged = (c: Case) => c.expected !== null && (c.part === 'edit' || (c.kind !== undefined && isTextKind(c.kind)));
  const readings = todo.filter((t) => judged(t.c)).length + cases.reduce((n, c) => n + (judged(c) ? c.shots.filter((s) => s.ok && s.read === undefined).length : 0), 0);
  const planFal = todo.reduce((s, t) => s + t.m.usd, 0);
  const planSingular = readings * JUDGE_ESTIMATE_USD;
  for (const p of parts) {
    const mine = todo.filter((t) => t.c.part === p);
    const byModel = new Map<string, number>();
    for (const t of mine) byModel.set(t.m.id, (byModel.get(t.m.id) ?? 0) + 1);
    const list = [...byModel].map(([id, n]) => `${n} on ${model(id).label} ($${(n * model(id).usd).toFixed(3)})`).join(', ');
    console.log(`${p}: ${mine.length ? list : 'nothing to make'}`);
  }
  console.log(`run ${run}: about $${planFal.toFixed(2)} on fal and $${planSingular.toFixed(3)} on Singular (${readings} readings by ${judgeModel}); stops before $${maxUsd.toFixed(2)}`);
  if (dryRun) {
    console.log('dry run: nothing was called');
    return;
  }
  if (planFal + planSingular > maxUsd + 1e-9) return yield* new ScriptError({ message: `the plan is over EVAL_MODELS_MAX_USD ($${maxUsd.toFixed(2)}); raise it or pass --only` });
  if (todo.length === 0 && readings === 0) {
    console.log(`everything is already in ${dir}; pass another --run id to make it again`);
    return;
  }

  yield* requireSet('FAL_KEY');
  if (readings > 0) yield* requireSet('SINGULAR_API_KEY');
  const singular = yield* Singular;
  const fal = yield* Fal;
  yield* makeDir(dir);

  const spent = { fal: 0, singular: 0 };
  let failed = false;
  let stopped: string | null = null;
  const room = (usd: number) => spent.fal + spent.singular + usd <= maxUsd + 1e-9;

  const save = Effect.fn('save')(function* () {
    const kept = (earlier?.cases ?? []).filter((c) => !cases.some((x) => x.part === c.part && x.id === c.id));
    const report: Report = {
      run,
      ranAt: new Date().toISOString(),
      judgeModel,
      note:
        'One picture per model and case, at about 1 MP. Prices are list prices or estimates (fal sends none); FLUX 3.1 was at half price until 2026-12-17. ' +
        `FLUX.2 [dev] and GPT Image 2 come from the ${BASELINE_RUN} eval (rendered then through Singular), FLUX.2 [dev] edit from the ${WORDING_RUN} wording test for its six edits.`,
      spentUsd: { fal: Number(((earlier?.spentUsd.fal ?? 0) + spent.fal).toFixed(4)), singular: Number(((earlier?.spentUsd.singular ?? 0) + spent.singular).toFixed(4)) },
      models: MODELS.map(({ input: _input, ...m }) => m),
      cases: [...kept, ...cases],
    };
    yield* writeJsonFile(reportFile, report);
  });

  /** The judge reads the writing on a picture (the full one fal sent when there is one); the reading is scored against what the case expects. */
  const judge = Effect.fn('judge')(function* (c: Case, s: Shot, full?: Buffer) {
    if (!judged(c) || !s.ok || !s.file || s.read !== undefined || stopped) return;
    if (!room(JUDGE_ESTIMATE_USD)) {
      stopped = 'the run reached its limit';
      return;
    }
    const file = s.file;
    const jpg = yield* Effect.tryPromise({
      try: async () => sharp(full ?? file).flatten({ background: '#ffffff' }).jpeg({ quality: 88 }).toBuffer(),
      catch: (err) => new ScriptError({ message: `could not read ${file}: ${String(err)}` }),
    });
    const out = yield* singular
      .chat({
        model: judgeModel,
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
      .pipe(Effect.result);
    if (out._tag === 'Failure') {
      failed = true;
      console.log(`FAIL read ${c.part}/${c.id} ${s.model}: ${describe(out.failure)}`);
      if (FATAL.includes(out.failure.code)) stopped = describe(out.failure);
      return;
    }
    spent.singular += chatCostUsd(judgeModel, out.success.promptTokens, out.success.completionTokens);
    const r = reading(out.success.text, c.expected!);
    if (!r) {
      failed = true;
      console.log(`FAIL read ${c.part}/${c.id} ${s.model}: unreadable answer (finish ${out.success.finishReason ?? 'none'})`);
      return;
    }
    Object.assign(s, r);
  });

  /** A small copy of a result: JPEG, or WebP with its transparency for a cut out. */
  const keep = (part: Part, out: FalResult) =>
    Effect.tryPromise({
      try: () => {
        const small = sharp(out.bytes).resize({ width: SAVED_PX, height: SAVED_PX, fit: 'inside', withoutEnlargement: true });
        return part === 'cutout' ? small.webp({ quality: 85, alphaQuality: 90 }).toBuffer() : small.jpeg({ quality: 82, mozjpeg: true }).toBuffer();
      },
      catch: (err) => new ScriptError({ message: `could not read an image fal sent: ${String(err)}` }),
    });

  const sources = new Map<string, string>();
  /** The image a case sends, prepared as the app prepares it: an edit at 1 MP, a cut out as it is (up to 4.2 MP). */
  const sourceUri = Effect.fn('sourceUri')(function* (part: Part, source: string) {
    const key = `${part}:${source}`;
    const had = sources.get(key);
    if (had) return had;
    const bytes = yield* readBytes(part === 'edit' ? path.join('seed', 'dream', `${source}.jpg`) : source);
    const uri = part === 'edit' ? yield* editSourceUri(bytes) : yield* toolSourceUri(bytes, CUTOUT_MAX_PIXELS);
    sources.set(key, uri);
    return uri;
  });

  /** One result on fal, saved small next to the report. */
  const make = Effect.fn('make')(function* (c: Case, m: Model, source: string | null) {
    const shot: Shot = { model: m.id, file: null, ms: null, usd: 0, ok: false };
    c.shots.push(shot);
    if (stopped) {
      shot.error = `not made: ${stopped}`;
      return null;
    }
    if (!room(m.usd)) {
      stopped = 'the run reached its limit';
      shot.error = 'not made: the run reached its limit';
      console.log(`stop: the next one would take this run over $${maxUsd.toFixed(2)}`);
      return null;
    }
    const imageUri = source && c.part !== 'make' ? yield* sourceUri(c.part, source) : null;
    const out = yield* fal
      .run({ endpoint: m.endpoint, input: m.input({ prompt: c.prompt, imageUri }), timeoutMs: 240_000, pick: (json) => json.images?.[0]?.url ?? json.image?.url })
      .pipe(Effect.result);
    if (out._tag === 'Failure') {
      failed = true;
      // A request fal queued is billed even when it fails afterwards.
      if (out.failure.billed) spent.fal += m.usd;
      shot.usd = out.failure.billed ? m.usd : 0;
      shot.error = describe(out.failure);
      console.log(`FAIL ${c.part}/${c.id} ${m.id}: ${shot.error}`);
      if (FATAL.includes(out.failure.code)) stopped = shot.error;
      return null;
    }
    spent.fal += m.usd;
    const file = path.join(dir, `${c.part}-${c.id}.${m.id}.${c.part === 'cutout' ? 'webp' : 'jpg'}`);
    yield* writeBytes(file, yield* keep(c.part, out.success));
    Object.assign(shot, { file, ms: out.success.ms, usd: m.usd, ok: true });
    console.log(`ok   ${c.part}/${c.id} ${m.id}: ${(out.success.ms / 1000).toFixed(1)} s`);
    return { shot, bytes: out.success.bytes };
  });

  // One lane per model, so a slow model doesn't hold the others up and times don't include waiting.
  const lanes = new Map<string, typeof todo>();
  for (const t of todo) lanes.set(t.m.id, [...(lanes.get(t.m.id) ?? []), t]);
  yield* Effect.forEach(
    [...lanes.values()],
    (lane) =>
      Effect.forEach(
        lane,
        (t) =>
          make(t.c, t.m, t.source).pipe(
            Effect.flatMap((made) => (made ? judge(t.c, made.shot, made.bytes) : Effect.void)),
            Effect.flatMap(() => save()),
          ),
        { discard: true },
      ),
    { concurrency: 4, discard: true },
  );
  // Pictures from earlier runs that have text to read and no reading yet.
  for (const c of cases) for (const s of c.shots) if (s.read === undefined) yield* judge(c, s);

  for (const c of cases) c.shots.sort((a, b) => MODELS.findIndex((m) => m.id === a.model) - MODELS.findIndex((m) => m.id === b.model));
  yield* save();

  const pct = (n: number, d: number) => (d ? `${n}/${d}` : '-');
  for (const m of MODELS) {
    const shots = cases.flatMap((c) => c.shots.filter((s) => s.model === m.id).map((s) => ({ c, s })));
    const made = shots.filter((x) => x.s.ok && x.s.ms !== null);
    if (!shots.length) continue;
    const read = shots.filter((x) => x.s.exact !== undefined && x.s.exact !== null);
    const mean = made.length ? made.reduce((t, x) => t + x.s.ms!, 0) / made.length / 1000 : null;
    console.log(
      `${m.label.padEnd(32)} ${made.length}/${shots.length} made, mean ${mean?.toFixed(1) ?? '-'} s, text exact ${pct(read.filter((x) => x.s.exact).length, read.length)}`,
    );
  }
  console.log(`this run: about $${spent.fal.toFixed(3)} on fal and $${spent.singular.toFixed(4)} on Singular; report and pictures in apps/api/${dir}/`);
  if (stopped) console.log(`stopped early: ${stopped}`);
  if (failed || stopped) return yield* new SomeFailed();
});

runScript(program);
