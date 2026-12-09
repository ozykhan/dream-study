// The small critic against the chat agent's check, on the same images (issue #12): before the app
// relies on Claude Haiku 5.5 to check every image the chat agent does not (src/review.ts), both look
// at the same pictures and this lists what each found, next to what was seen by eye where the
// repo has a note. Only chat calls on Singular, no images made: about 13 cents (12.6 on 2026-12-09),
// at most 75 (the Sonnet check is most of it). The pictures are the repo's own: the 2026-12-04 comparison (Dream,
// FLUX.2 and GPT Image 2 on three prompts, with notes made by eye) and a few from the 2026-12-06
// wording run (words, counts, and two edits shown with the image they changed).
// Writes evals/results/check-compare-<run>/report.json.
//   npm run probe:check -- --dry-run     (prints the plan and the most it can cost, calls nothing)
//   npm run probe:check                  (needs SINGULAR_API_KEY in .env)
//   npm run probe:check -- --only dream-hands,flux-two-people   (just those pictures)
// Stops before going over CHECK_COMPARE_MAX_USD (default 0.50). One look each, read side by side:
// this shows what each model catches, it does not measure a rate.

import path from 'node:path';
import { Effect } from 'effect';
import { chatCostUsd } from '@dream-study/contract/models';
import { getPreset } from '@dream-study/contract/presets';
import { CHECK_IMAGE_SIDE, CHECK_MAX_TOKENS, checkEstimateUsd, checkMessages, parseCheck } from '../src/check';
import { AppConfig } from '../src/config';
import { isModelError } from '../src/errors';
import { makeDir, readBytes, readJsonFile, writeJsonFile } from '../src/files';
import { previewUri } from '../src/images';
import { parseReview, REVIEW_IMAGE_SIDE, REVIEW_MAX_TOKENS, REVIEW_TIMEOUT_MS, reviewEstimateUsd, reviewMessages } from '../src/review';
import { Singular } from '../src/singular';
import { requireSet, runScript, ScriptError, SomeFailed } from './runtime';

type Case = {
  id: string;
  /** The picture, from apps/api. */
  file: string;
  /** What was asked for: the prompt of a new picture, or the change asked for in an edit. */
  asked: string;
  /** For an edit: the picture it was made from. */
  before?: string;
  /** What was seen by eye, where the repo has a note. */
  byEye?: string;
};

const preset = (id: string) => getPreset(id)!.prompt;
type Manifest = { runs: Array<{ preset: string; note: string }> };

const WORDING = 'evals/results/wording-2026-12-06';

function cases(manifest: Manifest): Case[] {
  const note = (id: string) => manifest.runs.find((r) => r.preset === id)?.note;
  return [
    ...['shop-sign', 'hands', 'two-people'].flatMap((id) => [
      { id: `dream-${id}`, file: `seed/dream/${id}.jpg`, asked: preset(id), byEye: note(id) },
      { id: `flux-${id}`, file: `seed/flux-${id}.jpg`, asked: preset(id), byEye: note(id) },
      { id: `gpt-${id}`, file: `seed/gpt-${id}.jpg`, asked: preset(id), byEye: note(id) },
    ]),
    { id: 'chalkboard', file: `${WORDING}/new-chalkboard-old.jpg`, asked: 'A cafe chalkboard on the pavement that says Soup of the day and under it Lentil 4.50' },
    { id: 'apples-pears-old', file: `${WORDING}/new-apples-pears-old.jpg`, asked: 'Three red apples on the left and two green pears on the right, on a white table' },
    { id: 'apples-pears-new', file: `${WORDING}/new-apples-pears-new.jpg`, asked: 'Three red apples on the left and two green pears on the right, on a white table' },
    { id: 'empty-street', file: `${WORDING}/new-empty-street-old.jpg`, asked: 'A narrow old town street at noon with no cars and no people' },
    { id: 'edit-hat', file: `${WORDING}/edit-two-people-hat-new.jpg`, before: 'seed/dream/two-people.jpg', asked: 'give the man a black hat' },
    { id: 'edit-door', file: `${WORDING}/edit-shop-door-new.jpg`, before: 'seed/dream/shop-sign.jpg', asked: 'paint the door red' },
  ];
}

/** `finish` is "length" when the answer hit its token limit. */
type Look = { ok: boolean | null; flaw: string | null; fix: string | null; ms: number; tokensIn: number; tokensOut: number; usd: number; finish?: string | null; error?: string };
type Row = Case & { critic: Look; agent: Look };

const args = process.argv.slice(2);
const flag = (name: string) => (args.indexOf(name) >= 0 ? args[args.indexOf(name) + 1] : undefined);
const dryRun = args.includes('--dry-run');
const run = flag('--run') ?? new Date().toISOString().slice(0, 10);
const only = flag('--only')?.split(',').map((id) => id.trim()).filter(Boolean) ?? null;
const maxUsd = Number(process.env.CHECK_COMPARE_MAX_USD ?? '0.50');

const describe = (err: unknown) => (isModelError(err) ? `${err.code} ${err.detail || err.message}`.slice(0, 300) : String((err as Error)?.message ?? err).slice(0, 300));
const failed = (error: string): Look => ({ ok: null, flaw: null, fix: null, ms: 0, tokensIn: 0, tokensOut: 0, usd: 0, error });

const program = Effect.gen(function* () {
  if (!Number.isFinite(maxUsd) || maxUsd <= 0) return yield* new ScriptError({ message: 'CHECK_COMPARE_MAX_USD must be a number above 0' });
  const { routerModel, agentModel } = yield* AppConfig.pipe(Effect.orDie);
  const all = cases(yield* readJsonFile<Manifest>('seed/manifest.json'));
  const unknown = only?.filter((id) => !all.some((c) => c.id === id)) ?? [];
  if (unknown.length) return yield* new ScriptError({ message: `No picture called ${unknown.join(', ')}. Known: ${all.map((c) => c.id).join(', ')}` });
  const list = only ? all.filter((c) => only.includes(c.id)) : all;
  const most = list.length * (reviewEstimateUsd(routerModel) + checkEstimateUsd(agentModel));
  console.log(`${list.length} pictures, each looked at by ${routerModel} (the critic) and ${agentModel} (the agent's check).`);
  console.log(`At most $${most.toFixed(2)} on Singular; usually about a third of that. Stops at $${maxUsd.toFixed(2)}.`);
  if (dryRun) {
    for (const c of list) console.log(`  ${c.id.padEnd(18)} ${c.file}${c.before ? ` (an edit of ${c.before})` : ''}`);
    return;
  }
  yield* requireSet('SINGULAR_API_KEY');
  const singular = yield* Singular;
  const spent = { usd: 0 };
  const rows: Row[] = [];

  for (const c of list) {
    if (spent.usd + reviewEstimateUsd(routerModel) + checkEstimateUsd(agentModel) > maxUsd) {
      console.log(`Stopping before ${c.id}: $${spent.usd.toFixed(3)} spent, and the next pair could pass $${maxUsd.toFixed(2)}.`);
      break;
    }
    const bytes = yield* readBytes(c.file);
    const madeUri = yield* previewUri(bytes, Math.max(REVIEW_IMAGE_SIDE, CHECK_IMAGE_SIDE));
    const beforeUri = c.before ? yield* previewUri(yield* readBytes(c.before)) : null;
    const what = c.before ? 'an edit of the picture shown second' : 'a new picture';

    const critic = singular
      .chat({ model: routerModel, maxTokens: REVIEW_MAX_TOKENS, temperature: 0, timeoutMs: REVIEW_TIMEOUT_MS, messages: reviewMessages({ asked: c.asked, what, madeUri, beforeUri, beforeIs: c.before ? 'the picture it was made from (before the change)' : null, lang: 'en' }) })
      .pipe(
        Effect.map((out): Look => {
          const usd = chatCostUsd(routerModel, out.promptTokens, out.completionTokens);
          spent.usd += usd;
          const base = { ms: out.ms, tokensIn: out.promptTokens, tokensOut: out.completionTokens, usd, finish: out.finishReason };
          try {
            return { ...parseReview(out.text, out.finishReason), ...base };
          } catch (err) {
            return { ...failed(describe(err)), ...base };
          }
        }),
        Effect.catch((err) => Effect.succeed(failed(describe(err)))),
      );
    const agent = singular
      .chat({
        model: agentModel,
        maxTokens: CHECK_MAX_TOKENS,
        temperature: 0.2,
        // The app gives both looks far longer than the 15 s chat default (the critic 60 s, the
        // check what is left of the turn); Haiku took 9 to 14 s a look on 2026-12-09.
        timeoutMs: REVIEW_TIMEOUT_MS,
        messages: checkMessages({
          text: c.asked,
          made: { id: c.id, subject: c.id, prompt: c.asked, model: null, what: c.before ? 'an edit of the image shown second' : 'a new image' },
          firstReply: '',
          madeUri,
          beforeUri,
          fix: false,
          marked: false,
        }),
      })
      .pipe(
        Effect.map((out): Look => {
          const usd = chatCostUsd(agentModel, out.promptTokens, out.completionTokens);
          spent.usd += usd;
          const base = { ms: out.ms, tokensIn: out.promptTokens, tokensOut: out.completionTokens, usd, finish: out.finishReason };
          try {
            const check = parseCheck(out.text, out.finishReason);
            return { ok: check.ok, flaw: check.flaw, fix: check.fix, ...base };
          } catch (err) {
            return { ...failed(describe(err)), ...base };
          }
        }),
        Effect.catch((err) => Effect.succeed(failed(describe(err)))),
      );
    const [a, b] = yield* Effect.all([critic, agent], { concurrency: 2 });
    rows.push({ ...c, critic: a, agent: b });
    const say = (l: Look) => (l.error ? `error: ${l.error}` : l.ok ? 'ok' : `${l.flaw}${l.fix ? ` (fix: ${l.fix})` : ''}`);
    console.log(`${c.id}\n  critic: ${say(a)}\n  agent:  ${say(b)}${c.byEye ? `\n  by eye: ${c.byEye}` : ''}`);
  }

  const dir = path.join('evals', 'results', `check-compare-${run}`);
  yield* makeDir(dir);
  const sum = (k: 'critic' | 'agent') => {
    const done = rows.filter((r) => !r[k].error);
    return {
      looked: done.length,
      flawed: done.filter((r) => r[k].ok === false).length,
      // An answer that could not be read was still paid for.
      usd: Number(rows.reduce((s, r) => s + r[k].usd, 0).toFixed(5)),
      medianMs: done.map((r) => r[k].ms).sort((x, y) => x - y)[Math.floor(done.length / 2)] ?? null,
    };
  };
  yield* writeJsonFile(path.join(dir, 'report.json'), {
    run,
    ranAt: new Date().toISOString(),
    critic: { model: routerModel, ...sum('critic') },
    agent: { model: agentModel, ...sum('agent') },
    spentUsd: Number(spent.usd.toFixed(4)),
    note: 'One look each at the same pictures. byEye is what was seen by eye on 2026-12-04 (seed/manifest.json), where there is a note.',
    rows,
  });
  console.log(`\nSpent $${spent.usd.toFixed(3)}. Critic: ${sum('critic').flawed} of ${sum('critic').looked} flawed; agent: ${sum('agent').flawed} of ${sum('agent').looked}. Report in ${dir}/report.json`);
  if (rows.some((r) => r.critic.error || r.agent.error)) return yield* new SomeFailed();
});

runScript(program);
