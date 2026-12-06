// The app's typed errors. Effect keeps them in the error channel, so a function's type says what
// can go wrong; route handlers turn a Refusal into its JSON answer and anything else into a 500.

import { Predicate, Schema } from 'effect';

// ---------- model providers (Singular and fal), in one shape so a render can handle both ----------

export const ModelErrorCode = Schema.Literals([
  'no_key',
  'auth',
  'balance',
  'rate_limited',
  'moderation',
  'bad_request',
  'too_large',
  'not_offered',
  'upstream',
  'timeout',
  'network',
  'no_image',
  'bad_response',
]);
export type ModelErrorCode = typeof ModelErrorCode.Type;

const modelErrorFields = {
  code: ModelErrorCode,
  /** What the visitor sees. */
  message: Schema.String,
  /** The provider's HTTP status, or 0 when there was none. */
  status: Schema.Number,
  /** What the provider said, for the logs and the creation's meta. */
  detail: Schema.String,
  /** Set when the provider may have charged for the request even though it failed. */
  billed: Schema.Boolean,
};

/** A failed Singular call. */
export class SingularError extends Schema.TaggedError<SingularError>()('SingularError', modelErrorFields) {}

/** A failed fal call. */
export class FalError extends Schema.TaggedError<FalError>()('FalError', modelErrorFields) {}

export type ModelError = SingularError | FalError;

/** Checks the tag rather than the class, so it holds when the module is loaded more than once. */
export const isModelError = (u: unknown): u is ModelError => Predicate.isTagged(u, 'SingularError') || Predicate.isTagged(u, 'FalError');

/** Timeouts and network errors count as maybe billed unless the caller knows better. */
export const billedByDefault = (code: ModelErrorCode) => code === 'timeout' || code === 'network';

// ---------- web search (Tavily), for the chat agent ----------

export const SearchErrorCode = Schema.Literals(['no_key', 'auth', 'used_up', 'rate_limited', 'bad_request', 'upstream', 'timeout', 'network', 'bad_response']);
export type SearchErrorCode = typeof SearchErrorCode.Type;

/** A failed web search. The chat goes on without it, so the visitor never sees this message. */
export class SearchError extends Schema.TaggedError<SearchError>()('SearchError', {
  code: SearchErrorCode,
  /** The provider's HTTP status, or 0 when there was none. */
  status: Schema.Number,
  detail: Schema.String,
}) {}

// ---------- the mesh (Darkroom) ----------

export const MeshErrorCode = Schema.Literals(['no_key', 'auth', 'not_found', 'bad_request', 'credits', 'upstream', 'timeout', 'network', 'bad_response']);
export type MeshErrorCode = typeof MeshErrorCode.Type;

/** A failed call to the mesh's coordinator. Mesh jobs cost no money, so nothing here is billed. */
export class MeshError extends Schema.TaggedError<MeshError>()('MeshError', {
  code: MeshErrorCode,
  /** The coordinator's HTTP status, or 0 when there was none. */
  status: Schema.Number,
  detail: Schema.String,
}) {}

// ---------- everything else ----------

/** The database could not be reached or a query failed. */
export class DbError extends Schema.TaggedError<DbError>()('DbError', { cause: Schema.Defect() }) {}

/** Bytes that sharp could not read or write as an image. */
export class ImageError extends Schema.TaggedError<ImageError>()('ImageError', { message: Schema.String, cause: Schema.optional(Schema.Defect()) }) {}

/** A file the app ships with (seed images, manifests, eval reports) could not be read. */
export class FileError extends Schema.TaggedError<FileError>()('FileError', { path: Schema.String, cause: Schema.Defect() }) {}

/** A model answered, but not with the JSON the app asked for. */
export class UnreadableAnswer extends Schema.TaggedError<UnreadableAnswer>()('UnreadableAnswer', {
  message: Schema.String,
  finishReason: Schema.NullOr(Schema.String),
  head: Schema.String,
}) {}

/** A request the app turns down, with the HTTP status and the message the visitor sees. */
export class Refusal extends Schema.TaggedError<Refusal>()('Refusal', {
  status: Schema.Number,
  error: Schema.String,
  message: Schema.String,
}) {}

export const refuse = (status: number, error: string, message: string) => new Refusal({ status, error, message });
