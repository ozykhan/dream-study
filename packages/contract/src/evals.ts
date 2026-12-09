// The eval report's shape (the api's evals/run.ts writes it, the Evals page shows it). Every
// prompt is rendered once on each model; the routed modes reuse those renders, picking the model
// the router chose, so the comparison is like for like.

import { Schema } from 'effect';

/**
 * The two models the eval renders every prompt on: the app's pair until 2026-12-09, when it moved
 * to newer models (npm run eval:models compares them). The router's pick is matched to these by tier.
 */
export const EvalModelId = Schema.Literals(['flux-2-dev', 'gpt-image-2']);
export type EvalModelId = typeof EvalModelId.Type;
export const EVAL_LANES = { fast: 'flux-2-dev', best: 'gpt-image-2' } as const satisfies Record<'fast' | 'best', EvalModelId>;

/** What the router saw in a prompt: quoted or sign-like text, fiddly objects, how many people. */
export const Signals = Schema.Struct({
  text: Schema.Array(Schema.String),
  objects: Schema.Array(Schema.String),
  people: Schema.Number,
  /** Fictional characters and brands the prompt names. They do not change the model; the image carries a note. Optional, for reports from before it. */
  named: Schema.optional(Schema.Array(Schema.String)),
});
export type Signals = typeof Signals.Type;

export const EvalRender = Schema.Struct({
  ms: Schema.NullOr(Schema.Number),
  costUsd: Schema.Number,
  thumb: Schema.NullOr(Schema.String),
  read: Schema.NullOr(Schema.String),
  exact: Schema.NullOr(Schema.Boolean),
  cer: Schema.NullOr(Schema.Number),
  error: Schema.NullOr(Schema.String),
});
export type EvalRender = typeof EvalRender.Type;

/** `text` is a few words; `long-text` is a sentence, several lines or several labels. */
export const EvalKind = Schema.Literals(['text', 'long-text', 'object', 'plain']);
export type EvalKind = typeof EvalKind.Type;

/** Kinds whose text the judge reads and scores. */
export const isTextKind = (kind: EvalKind) => kind === 'text' || kind === 'long-text';

const Pick = { model: EvalModelId, reason: Schema.String };

export const EvalItem = Schema.Struct({
  id: Schema.String,
  kind: EvalKind,
  prompt: Schema.String,
  expected: Schema.NullOr(Schema.String),
  route: Schema.Struct({
    /** `signals` (from 2026-12-04 afternoon on) let a new policy be scored without new calls. */
    classifier: Schema.NullOr(
      Schema.Struct({ ...Pick, ms: Schema.optional(Schema.Number), costUsd: Schema.optional(Schema.Number), signals: Schema.optional(Signals) }),
    ),
    rules: Schema.Struct({ ...Pick, signals: Schema.optional(Signals) }),
    classifierError: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  renders: Schema.Struct({ 'flux-2-dev': EvalRender, 'gpt-image-2': EvalRender }),
});
export type EvalItem = typeof EvalItem.Type;

export const ModeId = Schema.Literals(['fast', 'best', 'routed', 'rules']);
export type ModeId = typeof ModeId.Type;

export const ModeSummary = Schema.Struct({
  mode: ModeId,
  label: Schema.String,
  /** Share of short-text prompts whose text came out exactly right. */
  textExact: Schema.NullOr(Schema.Number),
  /** Mean character error rate on short-text prompts (0 is perfect). */
  textCer: Schema.NullOr(Schema.Number),
  /** The same for long-text prompts, when the run has any. */
  longTextExact: Schema.optional(Schema.NullOr(Schema.Number)),
  longTextCer: Schema.optional(Schema.NullOr(Schema.Number)),
  meanSeconds: Schema.NullOr(Schema.Number),
  totalUsd: Schema.Number,
  perImageUsd: Schema.Number,
  /** Share of prompts sent to GPT Image 2. */
  bestShare: Schema.Number,
});
export type ModeSummary = typeof ModeSummary.Type;

export const RouterScore = Schema.Struct({
  accuracy: Schema.Number,
  missedBest: Schema.Number,
  needlessBest: Schema.Number,
  /** Share of the labelled prompts sent to GPT Image 2. */
  bestShare: Schema.optional(Schema.Number),
});
export type RouterScore = typeof RouterScore.Type;

export const EvalReport = Schema.Struct({
  ranAt: Schema.String,
  /** Where the images were rendered. Reports without it (2026-12-04 and before) rendered through Singular. */
  imageProvider: Schema.optional(Schema.Literals(['singular', 'fal'])),
  judgeModel: Schema.String,
  routerModel: Schema.String,
  note: Schema.String,
  items: Schema.Array(EvalItem),
  modes: Schema.Array(ModeSummary),
  router: Schema.NullOr(
    Schema.Struct({
      labeled: Schema.Number,
      rules: RouterScore,
      classifier: Schema.NullOr(RouterScore),
      /** Prompts where the classifier gave no decision, so the rules decided. */
      classifierFailures: Schema.optional(Schema.Number),
      misses: Schema.Array(Schema.Struct({ prompt: Schema.String, label: Schema.String, rules: Schema.String, classifier: Schema.NullOr(Schema.String) })),
    }),
  ),
  spendUsd: Schema.Number,
});
export type EvalReport = typeof EvalReport.Type;
