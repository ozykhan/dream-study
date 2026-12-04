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
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { config } from '../lib/config';
import type { EvalReport, RouterScore } from '../lib/evals';
import { chatCostUsd, IMAGE_MODELS, type ImageModelId } from '../lib/models';
import { ClassifierAnswer, classifierMessages, decide, mergeSignals, ruleSignals, type RouteDecision, type Signals } from '../lib/router';
import { chat, extractJson, SingularError } from '../lib/singular';
import { isSet, loadEnv } from '../scripts/env';

const FATAL = ['no_key', 'auth', 'balance'];

export type Routed = {
  rules: { model: ImageModelId; reason: string; signals: Signals };
  classifier: { model: ImageModelId; reason: string; ms: number; signals: Signals } | null;
  /** Why the classifier gave no decision, if it did not. */
  classifierError: string | null;
  costUsd: number;
};

/** Routes one prompt both ways. Throws only when Singular can't be used at all (key or balance). */
export async function routeBoth(prompt: string): Promise<Routed> {
  const signals = ruleSignals(prompt);
  const rules = decide(signals, 'rules');
  const { routerModel } = config();
  let costUsd = 0;
  try {
    const out = await chat({ model: routerModel, maxTokens: 300, messages: classifierMessages(prompt) });
    costUsd = chatCostUsd(routerModel, out.promptTokens, out.completionTokens);
    let answer: ClassifierAnswer;
    try {
      answer = ClassifierAnswer.parse(extractJson(out.text));
    } catch (err) {
      return { rules: pickOf(rules), classifier: null, classifierError: `unreadable answer: ${String((err as Error).message).slice(0, 120)}`, costUsd };
    }
    if (!answer.safe) return { rules: pickOf(rules), classifier: null, classifierError: `called unsafe: ${answer.unsafe_reason ?? ''}`, costUsd };
    const decision = decide(mergeSignals(signals, answer), 'classifier');
    return { rules: pickOf(rules), classifier: { ...pickOf(decision), ms: out.ms }, classifierError: null, costUsd };
  } catch (err) {
    if (err instanceof SingularError && FATAL.includes(err.code)) throw err;
    const why = err instanceof SingularError ? `${err.code}: ${err.detail || err.message}` : String(err);
    return { rules: pickOf(rules), classifier: null, classifierError: why.slice(0, 200), costUsd };
  }
}

function pickOf(d: RouteDecision): { model: ImageModelId; reason: string; signals: Signals } {
  return { model: d.model as ImageModelId, reason: d.reason, signals: d.signals };
}

/** Runs `fn` over `items`, `limit` at a time, keeping the order. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

const LabelledFile = z.object({ prompts: z.array(z.object({ prompt: z.string(), best: z.boolean(), why: z.string() })) });

function score(rows: Array<{ best: boolean; model: ImageModelId }>): RouterScore {
  const right = rows.filter((r) => (r.model === 'gpt-image-2') === r.best).length;
  return {
    accuracy: rows.length ? right / rows.length : 0,
    missedBest: rows.filter((r) => r.best && r.model !== 'gpt-image-2').length,
    needlessBest: rows.filter((r) => !r.best && r.model === 'gpt-image-2').length,
    bestShare: rows.length ? rows.filter((r) => r.model === 'gpt-image-2').length / rows.length : 0,
  };
}

const label = (m: ImageModelId) => IMAGE_MODELS[m].label;

export async function runRouterEval(): Promise<{ router: NonNullable<EvalReport['router']>; spendUsd: number }> {
  const file = LabelledFile.parse(JSON.parse(await readFile(path.join('evals', 'router-prompts.json'), 'utf8')));
  const results = await pool(file.prompts, 4, (p) => routeBoth(p.prompt));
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
  return {
    router: {
      labeled: rows.length,
      rules: score(rows.map((r) => ({ best: r.best, model: r.routed.rules.model }))),
      // As the app runs it: the classifier's pick, or the rules' when the classifier gave none.
      classifier: failures === rows.length ? null : score(rows.map((r) => ({ best: r.best, model: r.routed.classifier?.model ?? r.routed.rules.model }))),
      classifierFailures: failures,
      misses,
    },
    spendUsd: results.reduce((s, r) => s + r.costUsd, 0),
  };
}

async function main() {
  loadEnv();
  if (!isSet('SINGULAR_API_KEY')) throw new Error('SINGULAR_API_KEY is not set in .env');
  const ranAt = new Date().toISOString();
  const { router, spendUsd } = await runRouterEval();
  const dir = path.join('evals', 'results');
  await mkdir(dir, { recursive: true });
  const out = path.join(dir, `router-${ranAt.slice(0, 10)}.json`);
  await writeFile(out, JSON.stringify({ ranAt, routerModel: config().routerModel, spendUsd: Number(spendUsd.toFixed(4)), router }, null, 2) + '\n');
  const latest = path.join(dir, 'latest.json');
  if (existsSync(latest)) {
    const report = JSON.parse(await readFile(latest, 'utf8')) as EvalReport;
    await writeFile(latest, JSON.stringify({ ...report, router }, null, 2) + '\n');
  }
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  console.log(`rules:      ${pct(router.rules.accuracy)} right, missed GPT Image 2 ${router.rules.missedBest}, needless ${router.rules.needlessBest}`);
  if (router.classifier) {
    console.log(`classifier: ${pct(router.classifier.accuracy)} right, missed GPT Image 2 ${router.classifier.missedBest}, needless ${router.classifier.needlessBest}`);
  }
  console.log(`classifier gave no answer on ${router.classifierFailures} of ${router.labeled}`);
  for (const m of router.misses) console.log(`  miss: ${m.prompt} (label ${m.label}; rules ${m.rules}; classifier ${m.classifier ?? 'none'})`);
  console.log(`spent about $${spendUsd.toFixed(4)}; wrote ${out}${existsSync(latest) ? ' and updated latest.json' : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(String((err as Error)?.message ?? err));
    process.exit(1);
  });
}
