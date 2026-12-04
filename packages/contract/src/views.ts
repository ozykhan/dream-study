// What the API sends back, as Schemas: the server encodes its answers with them and the typed
// client decodes with them, so both sides agree on every field. Dates travel as ISO strings.

import { Schema } from 'effect';

export const CreationKind = Schema.Literals(['create', 'reimagine', 'lab', 'seed']);
export type CreationKind = typeof CreationKind.Type;

export const CreationStatus = Schema.Literals(['routing', 'running', 'done', 'failed', 'blocked']);
export type CreationStatus = typeof CreationStatus.Type;

/** What the person picked: Auto lets the router decide. */
export const ModelChoice = Schema.Literals(['auto', 'fast', 'best']);
export type ModelChoice = typeof ModelChoice.Type;

/** Who decided the model. */
export const RouteSource = Schema.Literals(['user', 'rules', 'classifier', 'lab', 'seed']);
export type RouteSource = typeof RouteSource.Type;

export const ProviderId = Schema.Literals(['singular', 'fal']);

const ImageUrls = Schema.Struct({ url: Schema.String, thumbUrl: Schema.String });

/** One image render, as pages show it. */
export const CreationView = Schema.Struct({
  id: Schema.String,
  kind: CreationKind,
  status: CreationStatus,
  prompt: Schema.String,
  finalPrompt: Schema.String,
  style: Schema.Struct({ id: Schema.String, name: Schema.String }),
  aspect: Schema.String,
  requested: ModelChoice,
  model: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String, maker: Schema.String, tier: Schema.String, provider: ProviderId })),
  /** The photo an edit started from. */
  source: Schema.NullOr(ImageUrls),
  /** Reimagine from the image: what the critic asked the edit model to fix. */
  fixes: Schema.NullOr(Schema.Array(Schema.String)),
  routeReason: Schema.NullOr(Schema.String),
  routeSource: Schema.NullOr(RouteSource),
  costUsd: Schema.Number,
  estimateUsd: Schema.Number,
  renderMs: Schema.NullOr(Schema.Number),
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  /** The server's clock when it answered, so a page can show elapsed time without trusting its own. */
  now: Schema.String,
  /** Typical seconds for this model, from recent renders once there are enough. */
  expectedSeconds: Schema.NullOr(Schema.Tuple([Schema.Number, Schema.Number])),
  image: Schema.NullOr(Schema.Struct({ url: Schema.String, thumbUrl: Schema.String, width: Schema.Number, height: Schema.Number })),
  error: Schema.NullOr(Schema.String),
  featured: Schema.Boolean,
  notes: Schema.Array(Schema.String),
  /** Made by the browser asking. */
  mine: Schema.Boolean,
});
export type CreationView = typeof CreationView.Type;

/** An old image next to its remake. */
export const ReimagineView = Schema.Struct({
  id: Schema.String,
  featured: Schema.Boolean,
  mine: Schema.Boolean,
  original: Schema.Struct({
    url: Schema.String,
    thumbUrl: Schema.String,
    width: Schema.Number,
    height: Schema.Number,
    prompt: Schema.String,
    source: Schema.String,
    note: Schema.NullOr(Schema.String),
  }),
  after: CreationView,
  createdAt: Schema.String,
});
export type ReimagineView = typeof ReimagineView.Type;

/** One prompt on both models side by side. */
export const LabRunView = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  presetId: Schema.NullOr(Schema.String),
  autoPick: Schema.NullOr(Schema.Struct({ model: Schema.String, reason: Schema.String, source: Schema.String })),
  note: Schema.NullOr(Schema.String),
  featured: Schema.Boolean,
  mine: Schema.Boolean,
  createdAt: Schema.String,
  /** Runs from the 2026-12-04 comparison also carry the image the Dream app made. */
  dream: Schema.NullOr(
    Schema.Struct({ url: Schema.String, thumbUrl: Schema.String, seconds: Schema.String, style: Schema.String, capturedAt: Schema.String }),
  ),
  lanes: Schema.Array(CreationView),
});
export type LabRunView = typeof LabRunView.Type;

export const AlbumSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  count: Schema.Number,
  cover: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  /** With `?creationId=`: whether the album holds that creation. */
  has: Schema.optional(Schema.Boolean),
});
export type AlbumSummary = typeof AlbumSummary.Type;

export const AlbumView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  createdAt: Schema.String,
  items: Schema.Array(CreationView),
});
export type AlbumView = typeof AlbumView.Type;

export const ProviderBudget = Schema.Struct({
  spentUsd: Schema.Number,
  capUsd: Schema.Number,
  /** What can still be spent: the daily cap or the total cap, whichever runs out first. */
  leftUsd: Schema.Number,
  totalSpentUsd: Schema.Number,
  totalCapUsd: Schema.Number,
});
export type ProviderBudget = typeof ProviderBudget.Type;

/** Singular's budget at the top level; `photos` is fal's, or null when photo input is off. */
export const Budget = Schema.Struct({ ...ProviderBudget.fields, resetsAt: Schema.String, photos: Schema.NullOr(ProviderBudget) });
export type Budget = typeof Budget.Type;

/** The browser asking: whether it can create. */
export const Session = Schema.Struct({ unlocked: Schema.Boolean });
export type Session = typeof Session.Type;

/** What the server is set up with, for pages that explain the limits. */
export const Settings = Schema.Struct({
  /** Photo input is on (the server has a fal key). */
  photos: Schema.Boolean,
  dailyCapUsd: Schema.Number,
  totalCapUsd: Schema.Number,
  falDailyCapUsd: Schema.Number,
  falTotalCapUsd: Schema.Number,
  hourlyImageLimit: Schema.Number,
  routerModel: Schema.String,
  repoUrl: Schema.String,
});
export type Settings = typeof Settings.Type;

export const Ok = Schema.Struct({ ok: Schema.Boolean });
