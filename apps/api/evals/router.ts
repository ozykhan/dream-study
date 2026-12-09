// Scores the router on its own: hand-labelled prompts (evals/router-prompts.json), each marked as
// needing GPT Image 2 or not under the app's policy (since 2026-12-04: an object whose structure is
// easy to get wrong, or three or more people; text alone does not count). Each runs through the
// rules alone and through the rules plus the classifier, the way the app runs them (if the
// classifier fails, the rules decide).
// Nothing is rendered, so it costs well under a cent.
//   npm run eval:router   (needs SINGULAR_API_KEY in .env)
// Writes evals/results/router-<date>.json, and adds the score to evals/results/latest.json if there
// is one. evals/run.ts runs it too, as part of the full eval.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Effect, Schema } from 'effect';
import { AppConfig } from '../src/config';
import type { EvalReport, RouterScore } from '../src/evals';
import { EVAL_LANES, type EvalModelId } from '@dream-study/contract/evals';
import { makeDir, readJsonFile, writeJsonFile } from '../src/files';
import { anyModel, chatCostUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { classifierMessages, decide, mergeSignals, parseClassifierAnswer, ruleSignals, type ClassifierAnswer, type RouteDecision, type Signals } from '../src/router';
import { Singular } from '../src/singular';
import { requireSet, runScript } from '../scripts/runtime';

export const FATAL = ['no_key', 'auth', 'balance'];

export type Routed = {
  rules: { model: EvalModelId; reason: string; signals: Signals };
  classifier: { model: EvalModelId; reason: string; ms: number; signals: Signals } | null;
  /** Why the classifier gave no decision, if it did not. */
  classifierError: string | null;
  costUsd: number;
};

/** The router's pick as the eval's model of the same tier: the eval measures the pair it always has. */
function pickOf(d: RouteDecision): { model: EvalModelId; reason: string; signals: Signals } {
  return { model: EVAL_LANES[anyModel(d.model)?.tier === 'best' ? 'best' : 'fast'], reason: d.reason, signals: d.signals };
}

/** Routes one prompt both ways. Fails only when Singular can't be used at all (key or balance). */
export const routeBoth = Effect.fn('routeBoth')(function* (prompt: string) {
  const signals = ruleSignals(prompt);
  const rules = pickOf(decide(signals, 'rules'));
  const { routerModel } = yield* AppConfig;
  const singular = yield* Singular;
  return yield* singular.chat({ model: routerModel, maxTokens: 300, messages: classifierMessages(prompt) }).pipe(
    Effect.map((out): Routed => {
      const costUsd = chatCostUsd(routerModel, out.promptTokens, out.completionTokens);
      let answer: ClassifierAnswer;
      try {
        answer = parseClassifierAnswer(out.text, out.finishReason);
      } catch (err) {
        return { rules, classifier: null, classifierError: `unreadable answer: ${String((err as Error).message).slice(0, 120)}`, costUsd };
      }
      if (!answer.safe) return { rules, classifier: null, classifierError: `called unsafe: ${answer.unsafe_reason ?? ''}`, costUsd };
      const decision = decide(mergeSignals(signals, answer), 'classifier');
      return { rules, classifier: { ...pickOf(decision), ms: out.ms }, classifierError: null, costUsd };
    }),
    Effect.catchIf(
      (err) => !FATAL.includes(err.code),
      (err) => Effect.succeed<Routed>({ rules, classifier: null, classifierError: `${err.code}: ${err.detail || err.message}`.slice(0, 200), costUsd: 0 }),
    ),
  );
});

const LabelledFile = Schema.Struct({
  prompts: Schema.Array(Schema.Struct({ prompt: Schema.String, best: Schema.Boolean, why: Schema.String })),
});

function score(rows: Array<{ best: boolean; model: EvalModelId }>): RouterScore {
  const right = rows.filter((r) => (r.model === 'gpt-image-2') === r.best).length;
  return {
    accuracy: rows.length ? right / rows.length : 0,
    missedBest: rows.filter((r) => r.best && r.model !== 'gpt-image-2').length,
    needlessBest: rows.filter((r) => !r.best && r.model === 'gpt-image-2').length,
    bestShare: rows.length ? rows.filter((r) => r.model === 'gpt-image-2').length / rows.length : 0,
  };
}

const label = (m: EvalModelId) => IMAGE_MODELS[m].label;

export const runRouterEval = Effect.fn('runRouterEval')(function* () {
  const file = yield* readJsonFile<unknown>(path.join('evals', 'router-prompts.json')).pipe(Effect.flatMap(Schema.decodeUnknownEffect(LabelledFile)));
  // Four at a time, in order.
  const results = yield* Effect.forEach(file.prompts, (p) => routeBoth(p.prompt), { concurrency: 4 });
  const rows = file.prompts.map((p, i) => ({ ...p, routed: results[i] }));
  const failures = rows.filter((r) => !r.routed.classifier).length;
  const misses = rows
    .filter((r) => {
      const app = r.routed.classifier?.model ?? r.routed.rules.model;
      return (r.routed.rules.model === 'gpt-image-2') !== r.best || (app === 'gpt-image-2') !== r.best;
    })
    .map((r) => ({
      prompt: r.prompt,
      label: r.best ? label('gpt-image-2') : label('flux-2-dev'),
      rules: label(r.routed.rules.model),
      classifier: r.routed.classifier ? label(r.routed.classifier.model) : null,
    }));
  const router: NonNullable<EvalReport['router']> = {
    labeled: rows.length,
    rules: score(rows.map((r) => ({ best: r.best, model: r.routed.rules.model }))),
    // As the app runs it: the classifier's pick, or the rules' when the classifier gave none.
    classifier: failures === rows.length ? null : score(rows.map((r) => ({ best: r.best, model: r.routed.classifier?.model ?? r.routed.rules.model }))),
    classifierFailures: failures,
    misses,
  };
  return { router, spendUsd: results.reduce((s, r) => s + r.costUsd, 0) };
});

const main = Effect.gen(function* () {
  yield* requireSet('SINGULAR_API_KEY');
  const ranAt = new Date().toISOString();
  const { routerModel } = yield* AppConfig;
  const { router, spendUsd } = yield* runRouterEval();
  const dir = path.join('evals', 'results');
  yield* makeDir(dir);
  const out = path.join(dir, `router-${ranAt.slice(0, 10)}.json`);
  yield* writeJsonFile(out, { ranAt, routerModel, spendUsd: Number(spendUsd.toFixed(4)), router });
  const latest = path.join(dir, 'latest.json');
  const hasLatest = existsSync(latest);
  if (hasLatest) {
    const report = yield* readJsonFile<EvalReport>(latest);
    yield* writeJsonFile(latest, { ...report, router });
  }
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  console.log(`rules:      ${pct(router.rules.accuracy)} right, missed GPT Image 2 ${router.rules.missedBest}, needless ${router.rules.needlessBest}`);
  if (router.classifier) {
    console.log(`classifier: ${pct(router.classifier.accuracy)} right, missed GPT Image 2 ${router.classifier.missedBest}, needless ${router.classifier.needlessBest}`);
  }
  console.log(`classifier gave no answer on ${router.classifierFailures} of ${router.labeled}`);
  for (const m of router.misses) console.log(`  miss: ${m.prompt} (label ${m.label}; rules ${m.rules}; classifier ${m.classifier ?? 'none'})`);
  console.log(`spent about $${spendUsd.toFixed(4)}; wrote ${out}${hasLatest ? ' and updated latest.json' : ''}`);
});

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) runScript(main);
