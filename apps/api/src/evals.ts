// The maths for the evals (evals/run.ts writes the report, GET /api/evals/latest serves it). The
// report's shape is in the contract. Every prompt is rendered once on each model; the routed modes
// reuse those renders, picking the model the router chose, so the comparison is like for like.

import path from 'node:path';
import { Effect, Schema } from 'effect';
import { EvalReport, type EvalItem, type ModeId, type ModeSummary } from '@dream-study/contract/evals';
import type { ImageModelId } from '@dream-study/contract/models';
import { readJsonFile } from './files';

export { isTextKind, type EvalItem, type EvalKind, type EvalRender, type EvalReport, type ModeId, type ModeSummary, type RouterScore } from '@dream-study/contract/evals';

/** What the judge (a small vision model) is told: read the writing back letter by letter, so a slip shows. */
export const JUDGE_SYSTEM_PROMPT = `You read the writing in images for an evaluation. Transcribe every piece of writing you can see, exactly as it appears, letter by letter: keep misspellings, missing, extra or swapped letters, accents and dots on letters, and odd characters. Do not correct, complete or guess words, and leave out writing you cannot make out. Reply with one JSON object and nothing else: {"text": ["each separate piece of writing, in reading order"]}. Use {"text": []} if there is no writing.`;

/**
 * Upper case, letters and digits only, single spaces: the judge's reading vs the prompt's text.
 * A point or comma between digits stays, since 3.50 and 3,50 are not the same price.
 */
export function normalizeText(s: string): string {
  return (s.normalize('NFKC').toUpperCase().match(/[\p{L}\p{N}]+(?:(?<=\d)[.,]\d+)*/gu) ?? []).join(' ');
}

export function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

/**
 * Exact match and character error rate of the expected text against what the judge read.
 * Text in several places (the lines of a menu, a label) is written as parts joined by " | ".
 * Each part is looked for on its own, because the judge may read the parts in another order.
 */
export function scoreText(expected: string, read: string | null): { exact: boolean; cer: number } {
  const got = normalizeText(read ?? '');
  const parts = expected.split(' | ').map(normalizeText).filter(Boolean);
  let errors = 0;
  let length = 0;
  for (const want of parts) {
    errors += Math.min(want.length, distanceInReading(want, got));
    length += want.length;
  }
  return { exact: errors === 0, cer: Math.min(1, errors / Math.max(1, length)) };
}

/** Edits from `want` to the closest run of words in the reading; 0 when it appears as a run. */
function distanceInReading(want: string, got: string): number {
  // The judge reads all the text in the image; the expected words must appear together.
  if (got.includes(want)) return 0;
  let best = levenshtein(want, got);
  const words = got.split(' ');
  const n = want.split(' ').length;
  for (let i = 0; i < words.length; i++) {
    for (let len = Math.max(1, n - 1); len <= n + 1 && i + len <= words.length; len++) {
      best = Math.min(best, levenshtein(want, words.slice(i, i + len).join(' ')));
    }
  }
  return best;
}

const LABELS: Record<ModeId, string> = {
  fast: 'Always FLUX.2 [dev]',
  best: 'Always GPT Image 2',
  routed: 'Routed: rules and classifier',
  rules: 'Routed: rules only',
};

function pick(item: EvalItem, mode: ModeId): ImageModelId {
  if (mode === 'fast') return 'flux-2-dev';
  if (mode === 'best') return 'gpt-image-2';
  if (mode === 'rules') return item.route.rules.model;
  return item.route.classifier?.model ?? item.route.rules.model;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

export function summarize(items: EvalItem[]): ModeSummary[] {
  return (['fast', 'best', 'routed', 'rules'] as ModeId[]).map((mode) => {
    const chosen = items.map((it) => ({ it, r: it.renders[pick(it, mode)], model: pick(it, mode) }));
    const text = chosen.filter((c) => c.it.kind === 'text' && c.r.exact !== null);
    const long = chosen.filter((c) => c.it.kind === 'long-text' && c.r.exact !== null);
    const done = chosen.filter((c) => c.r.ms !== null);
    const totalUsd = chosen.reduce((s, c) => s + c.r.costUsd, 0);
    return {
      mode,
      label: LABELS[mode],
      textExact: text.length ? text.filter((c) => c.r.exact).length / text.length : null,
      textCer: mean(text.map((c) => c.r.cer ?? 1)),
      longTextExact: long.length ? long.filter((c) => c.r.exact).length / long.length : null,
      longTextCer: mean(long.map((c) => c.r.cer ?? 1)),
      meanSeconds: mean(done.map((c) => c.r.ms! / 1000)),
      totalUsd,
      perImageUsd: chosen.length ? totalUsd / chosen.length : 0,
      bestShare: chosen.length ? chosen.filter((c) => c.model === 'gpt-image-2').length / chosen.length : 0,
    };
  });
}

/** The last eval report, or null if there is none yet or it does not match the report's shape. */
export const readLatestReport = (root = process.cwd()) =>
  readJsonFile<unknown>(path.join(root, 'evals', 'results', 'latest.json')).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(EvalReport)),
    Effect.tapError((error) => (error._tag === 'SchemaError' ? Effect.logWarning('evals/results/latest.json does not match the report shape', error) : Effect.void)),
    Effect.orElseSucceed(() => null),
  );
