import type { ReferenceRole } from '@dream-study/contract/boards';
import type { ImageTool, RenderProvider } from '@dream-study/contract/models';
import type { ChatAction } from '@dream-study/contract/bodies';
import type { Marks, Region } from '@dream-study/contract/marks';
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
    /** Who rendered it: fal; until 2026-12-04 Singular made the renders from a prompt; the mesh for Darkroom. Spend caps are per provider. */
    provider: text('provider').$type<RenderProvider>().notNull().default('singular'),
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

/**
 * Every web search the chat agent asked for, so the search limits can count them. A repeat of a
 * recent query reuses its results (a `cached` row, no call and no cost); a failed call keeps its
 * error and costs nothing.
 */
export const webSearches = pgTable(
  'web_searches',
  {
    id: text('id').primaryKey(),
    visitorId: text('visitor_id').notNull(),
    /** The query as sent, trimmed and lowercased, so repeats find the cached results. */
    query: text('query').notNull(),
    provider: text('provider').notNull(),
    ok: boolean('ok').notNull(),
    cached: boolean('cached').notNull().default(false),
    results: jsonb('results').$type<SearchHit[]>(),
    costUsd: doublePrecision('cost_usd').notNull().default(0),
    ms: integer('ms').notNull().default(0),
    error: text('error'),
    createdAt: createdAt(),
  },
  (t) => [index('web_searches_query_idx').on(t.query, t.createdAt), index('web_searches_visitor_idx').on(t.visitorId, t.createdAt)],
);

/** One search result as stored: the page's title and address and a short snippet of it. */
export type SearchHit = { title: string; url: string; snippet: string };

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

/**
 * A moodboard: images and notes whose look the chat agent carries into the prompts of the threads
 * that use it. `palette` is worked out from its images whenever they change (boards.ts).
 */
export const boards = pgTable(
  'boards',
  {
    id: text('id').primaryKey(),
    visitorId: text('visitor_id').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    /** Unused since the Influence and Palette selectors were taken out (2026-12-05); kept, as dropping columns buys nothing. */
    influence: integer('influence').notNull().default(75),
    paletteLocked: boolean('palette_locked').notNull().default(false),
    palette: jsonb('palette').$type<string[]>().notNull().default([]),
    /** Which way of picking colours made `palette` (PALETTE_VERSION in boards.ts); older ones are worked out again on start. */
    paletteVersion: integer('palette_version').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('boards_visitor_idx').on(t.visitorId, t.updatedAt)],
);

/**
 * One pin on a board. An image pin holds either one of the visitor's creations or an uploaded
 * reference (an image id); a note pin holds its text. A reference is read by the chat model once
 * (`reading` until then), which writes its caption and tag.
 */
export const boardPins = pgTable(
  'board_pins',
  {
    id: text('id').primaryKey(),
    boardId: text('board_id').notNull(),
    kind: text('kind').$type<'image' | 'note'>().notNull(),
    creationId: text('creation_id'),
    imageId: text('image_id'),
    /** A PinTag for images, `note` for notes. */
    tag: text('tag').notNull(),
    /** Images: a PinSubject (product, character, place) that new images keep, or null when the pin lends only its look. */
    subject: text('subject'),
    caption: text('caption'),
    /** A caption the visitor wrote, which the reading never replaces. */
    captionByVisitor: boolean('caption_by_visitor').notNull().default(false),
    note: text('note'),
    hero: boolean('hero').notNull().default(false),
    reading: boolean('reading').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index('board_pins_board_idx').on(t.boardId, t.createdAt)],
);

/** The board a thread on Create uses: one per thread (a visitor's conversation number). */
export const threadBoards = pgTable(
  'thread_boards',
  {
    visitorId: text('visitor_id').notNull(),
    conversation: integer('conversation').notNull(),
    boardId: text('board_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.visitorId, t.conversation] }), index('thread_boards_board_idx').on(t.boardId)],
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

/**
 * The chat on the Create screen: one conversation per browser at a time. A visitor's current
 * conversation is the highest number among their rows; DELETE /chat starts the next one with a
 * `start` row, so the new number holds before the first message.
 */
export const chatMessages = pgTable(
  'chat_messages',
  {
    id: text('id').primaryKey(),
    visitorId: text('visitor_id').notNull(),
    conversation: integer('conversation').notNull().default(1),
    role: text('role').$type<ChatRole>().notNull(),
    /** The visitor's message, or the agent's reply. */
    text: text('text').notNull().default(''),
    /** Agent rows: create, edit, settings or answer. */
    action: text('action').$type<ChatAction>(),
    /** Agent rows: the image it started. */
    creationId: text('creation_id'),
    /** Agent rows: styleId, aspect and model as used. */
    settings: jsonb('settings').$type<ChatSettings>(),
    /** Agent rows with an image: three follow-ups for the idea chips. */
    suggestions: jsonb('suggestions').$type<string[]>(),
    meta: jsonb('meta').$type<ChatMeta>(),
    createdAt: createdAt(),
  },
  (t) => [index('chat_messages_visitor_idx').on(t.visitorId, t.createdAt)],
);

export type ChatRole = 'user' | 'agent' | 'start';
export type ChatSettings = { styleId: string; aspect: string; model: ModelChoice };
export type ChatMeta = {
  /** Agent rows: the chips after this message (the ones sent, with any the message named), so a reload keeps them. */
  chips?: ChatSettings;
  /** User rows: the photo sent with the message (an image id). */
  photoImageId?: string;
  /** User rows with a photo: the agent's words for what the photo shows, so later messages can point at it. */
  photoSubject?: string;
  /** Agent rows: the user row it answers. */
  replyTo?: string;
  /** Agent rows: the image that was edited (a creation id), when it was one of the visitor's. */
  targetId?: string | null;
  /** Agent rows with an image: one to three words for what it shows. */
  subject?: string;
  /** Agent rows: the other reading of the message, offered as one tap. */
  alternative?: 'create' | 'edit' | null;
  /** For an alternative edit: the image it would change. */
  alternativeTargetId?: string | null;
  /** Agent rows: the agent's answer could not be used, so the server fell back to the visitor's own words. */
  fallback?: boolean;
  /** Agent rows: the web search the agent ran for this message, and the pages it read. */
  research?: { query: string; sources: Array<{ title: string; url: string }> };
  /** User rows: the marks sent with the message, and the image they were drawn on. */
  marked?: { imageId: string; width: number; height: number; marks: Marks };
  /** Agent rows that explored a brief: the routes, each with the image it started (a creation id). */
  directions?: Array<{ creationId: string; name: string; idea: string; spec?: { palette: string[]; light: string; composition: string; type: string } }>;
  /** Agent rows with `directions`: the route the agent would go with, and why in one sentence. */
  recommended?: { creationId: string; why: string };
  /** User rows: the route this message went with (the creation id of one image of an earlier set). */
  pick?: string;
  /** Agent rows with `directions`: the set is takes of one change, to this image (a creation id) or to a photo ("photo"). */
  takesOf?: string;
  /** Agent rows with `directions`: the agent offered the set on its own for an open brief; it does not set how many images the thread wants. */
  offered?: boolean;
  /** Agent rows that ask the visitor something: the answers to tap. */
  options?: string[];
  /** Agent rows: what the agent did before answering, in short lines in the visitor's language ("Looked at the lighthouse image"). */
  steps?: string[];
  /** Agent rows: a fix the loop made, of the image of the message before it in the same turn (a creation id). */
  fixOf?: string;
  /** Agent rows: the image was made by a tool (upscale or cut-out) of the image in `targetId`, or of the photo sent. */
  tool?: ImageTool;
  /**
   * Agent rows of a turn still running (a live send): what it is doing now. Gone once the turn
   * ends; a row left with it was cut off, and sweepStaleRenders ends it.
   */
  working?: string;
};

// The contract names these, since the API sends them; the tables store them as text.
export type { CreationKind, CreationStatus, ModelChoice, RouteSource };
/** A Darkroom image's job on the mesh, kept on the creation so polling picks up again after a restart. */
export type MeshMeta = {
  /** The mesh's job id, once submitted. */
  jobId: string | null;
  task: 'image' | 'echo';
  /** The size asked for, as WxH. */
  size: string;
  /** When Darkroom gives up on it (ISO). */
  deadlineAt: string;
  /** The job's status at the mesh when last polled. */
  status?: 'queued' | 'leased' | 'done' | 'failed';
  attempts?: number;
  nodeId?: string | null;
  queuePosition?: number | null;
  /** The visitor cancelled it. */
  cancelled?: boolean;
  /** What the machine reported: the model, its seed and steps, and its own time in ms. */
  output?: { model: string | null; seed: number | null; steps: number | null; ms: number | null };
  receipt?: { nodeId: string; outputHash: string; signature: string; startedAt: string; completedAt: string; verified: boolean; trusted: boolean };
};

/**
 * A reference image of a new image: the stored image sent to the model with the prompt, the role it
 * plays there (a ReferenceRole: a subject to keep, a part of the look to take, the route the thread
 * follows), and a few words on what it is, for the page and the trace.
 */
export type Reference = { imageId: string; role: ReferenceRole; label?: string | null };

/**
 * The check of a finished image (review.ts), kept on the creation. `pending` from the start for an
 * image that will be checked: by the critic once it renders, or by the chat agent, whose message waits
 * for it. Then `clean`, `flawed` (what is wrong, and the edit that fixes it when one can), or
 * `unchecked` with why. `fixedBy`: the creation made to fix it.
 */
export type ImageCheckMeta = {
  state: 'pending' | 'clean' | 'flawed' | 'unchecked';
  by: 'agent' | 'critic';
  flaw?: string | null;
  fix?: string | null;
  why?: 'failed' | 'budget' | null;
  fixedBy?: string;
};

/**
 * What a tool made an image from: the creation (null for a photo the visitor sent, which the
 * classifier screens first, `screen`) and that image's size. `keep`: for a cut-out, what it keeps
 * in a few English words ("only the white mug"), when the visitor named it; none keeps the main subject.
 */
export type ToolMeta = { kind: ImageTool; of: string | null; fromWidth: number; fromHeight: number; screen?: boolean; keep?: string };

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
  /** An edit of a marked area: the marks, and what the agent took them to mean. */
  region?: Region;
  /** The visitor wrote in Turkish: the reason line is shown in Turkish (lang.ts). */
  lang?: 'tr';
  /** The colours of the thread's moodboard when the image was asked for, for models that read hex codes (prompts.ts). */
  palette?: Array<{ name: string; hex: string }>;
  /** How long fal kept the render waiting before it started on it, in ms. */
  queuedMs?: number;
  /** While running: fal has not started on it yet. */
  queued?: boolean;
  /** A marked edit: how the area was found ("brush", "segmented", "circle"), the crop sent and what picking out objects cost. */
  regionInfo?: { crop: string; segmented: number; fallbacks: number; segmentUsd: number };
  /** Darkroom images: the job on the mesh. */
  mesh?: MeshMeta;
  /** A new image drawn from reference images: before it runs, the ones asked for; after, the ones sent, in order ("image 1" first). */
  refs?: Reference[];
  /** The check of the finished image. */
  check?: ImageCheckMeta;
  /** A fix of what the check of another creation found: that creation's id. */
  fixOf?: string;
  /** Made by a tool (actions.ts, startTool) from the image in sourceImageId, with no prompt. */
  tool?: ToolMeta;
  [key: string]: unknown;
};

export type Creation = typeof creations.$inferSelect;
export type ImageRow = typeof images.$inferSelect;
export type ChatMessage = typeof chatMessages.$inferSelect;
export type WebSearch = typeof webSearches.$inferSelect;
export type Board = typeof boards.$inferSelect;
export type BoardPin = typeof boardPins.$inferSelect;
