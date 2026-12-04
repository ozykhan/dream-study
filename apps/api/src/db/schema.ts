import type { Provider } from '@dream-study/contract/models';
import type { CreationKind, CreationStatus, ModelChoice, RouteSource } from '@dream-study/contract/views';
import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

// postgres-js returns Buffers for bytea and PGlite returns Uint8Arrays; the app always sees a Buffer.
const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => 'bytea',
  fromDriver: (value) => (Buffer.isBuffer(value) ? value : Buffer.from(value)),
  toDriver: (value) => value,
});

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const images = pgTable('images', {
  id: text('id').primaryKey(),
  mime: text('mime').notNull(),
  width: integer('width').notNull(),
  height: integer('height').notNull(),
  bytes: bytea('bytes').notNull(),
  thumbMime: text('thumb_mime').notNull(),
  thumbBytes: bytea('thumb_bytes').notNull(),
  createdAt: createdAt(),
});

/** One image render: from the Create screen, a Reimagine, a Lab lane, or the seed data. */
export const creations = pgTable(
  'creations',
  {
    id: text('id').primaryKey(),
    visitorId: text('visitor_id'),
    ip: text('ip'),
    kind: text('kind').$type<CreationKind>().notNull().default('create'),
    groupId: text('group_id'),
    prompt: text('prompt').notNull(),
    styleId: text('style_id'),
    finalPrompt: text('final_prompt').notNull(),
    aspect: text('aspect').notNull().default('1:1'),
    requested: text('requested').$type<ModelChoice>().notNull().default('auto'),
    /** Who renders it: Singular for prompts, fal for photo edits. Spend caps are per provider. */
    provider: text('provider').$type<Provider>().notNull().default('singular'),
    /** The photo an edit starts from (an image id); null for renders from a prompt alone. */
    sourceImageId: text('source_image_id'),
    model: text('model'),
    routeSource: text('route_source').$type<RouteSource>(),
    routeReason: text('route_reason'),
    status: text('status').$type<CreationStatus>().notNull(),
    error: text('error'),
    estimateUsd: doublePrecision('estimate_usd').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull().default(0),
    renderMs: integer('render_ms'),
    imageId: text('image_id'),
    width: integer('width'),
    height: integer('height'),
    featured: boolean('featured').notNull().default(false),
    meta: jsonb('meta').$type<CreationMeta>(),
    createdAt: createdAt(),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    index('creations_visitor_idx').on(t.visitorId, t.createdAt),
    index('creations_created_idx').on(t.createdAt),
    index('creations_group_idx').on(t.groupId),
  ],
);

/** Every chat call through Singular (routing, Enhance, eval judging), so spend is counted in full. */
export const llmCalls = pgTable(
  'llm_calls',
  {
    id: text('id').primaryKey(),
    purpose: text('purpose').notNull(),
    model: text('model').notNull(),
    ok: boolean('ok').notNull(),
    promptTokens: integer('prompt_tokens').notNull().default(0),
    completionTokens: integer('completion_tokens').notNull().default(0),
    costUsd: doublePrecision('cost_usd').notNull().default(0),
    ms: integer('ms').notNull().default(0),
    creationId: text('creation_id'),
    createdAt: createdAt(),
  },
  (t) => [index('llm_calls_created_idx').on(t.createdAt)],
);

export const albums = pgTable(
  'albums',
  {
    id: text('id').primaryKey(),
    visitorId: text('visitor_id').notNull(),
    name: text('name').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('albums_visitor_idx').on(t.visitorId)],
);

export const albumItems = pgTable(
  'album_items',
  {
    albumId: text('album_id').notNull(),
    creationId: text('creation_id').notNull(),
    addedAt: timestamp('added_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.albumId, t.creationId] })],
);

/** An old creation (a Dream image or an upload) and its re-render with today's routed model. */
export const reimaginings = pgTable(
  'reimaginings',
  {
    id: text('id').primaryKey(),
    visitorId: text('visitor_id'),
    originalImageId: text('original_image_id').notNull(),
    originalPrompt: text('original_prompt').notNull(),
    originalSource: text('original_source').notNull(),
    originalNote: text('original_note'),
    creationId: text('creation_id').notNull(),
    featured: boolean('featured').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('reimaginings_visitor_idx').on(t.visitorId)],
);

/** One prompt rendered on both models side by side; its lanes are creations with this group id. */
export const labRuns = pgTable(
  'lab_runs',
  {
    id: text('id').primaryKey(),
    visitorId: text('visitor_id'),
    prompt: text('prompt').notNull(),
    presetId: text('preset_id'),
    autoPick: jsonb('auto_pick').$type<{ model: string; reason: string; source: RouteSource } | null>(),
    note: text('note'),
    featured: boolean('featured').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('lab_runs_visitor_idx').on(t.visitorId)],
);

// The contract names these, since the API sends them; the tables store them as text.
export type { CreationKind, CreationStatus, ModelChoice, RouteSource };
export type CreationMeta = {
  size?: string;
  croppedFrom?: string;
  sizeFallback?: boolean;
  revisedPrompt?: string;
  signals?: Record<string, unknown>;
  seedNote?: string;
  seedVersion?: string;
  /** Reimagine from the image: what the critic asked the edit model to fix (null if it did not answer). */
  fixes?: string[] | null;
  watermark?: 'app' | 'other';
  [key: string]: unknown;
};

export type Creation = typeof creations.$inferSelect;
export type ImageRow = typeof images.$inferSelect;
