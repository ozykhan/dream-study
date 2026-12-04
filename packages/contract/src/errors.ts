// What the API answers when it turns a request down. Every one has the same body: a short code
// for programs (`error`) and a sentence for people (`message`). The class says the HTTP status.

import { Schema } from 'effect';

const fields = {
  /** A short code, such as `locked`, `invalid` or `budget`. */
  error: Schema.String,
  /** What to show the person, in words they can act on. */
  message: Schema.String,
};

export class BadRequest extends Schema.TaggedError<BadRequest>()('BadRequest', fields, { httpApiStatus: 400 }) {}
export class Unauthorized extends Schema.TaggedError<Unauthorized>()('Unauthorized', fields, { httpApiStatus: 401 }) {}
export class Forbidden extends Schema.TaggedError<Forbidden>()('Forbidden', fields, { httpApiStatus: 403 }) {}
export class NotFound extends Schema.TaggedError<NotFound>()('NotFound', fields, { httpApiStatus: 404 }) {}
export class Conflict extends Schema.TaggedError<Conflict>()('Conflict', fields, { httpApiStatus: 409 }) {}
export class PayloadTooLarge extends Schema.TaggedError<PayloadTooLarge>()('PayloadTooLarge', fields, { httpApiStatus: 413 }) {}
export class UnsupportedMediaType extends Schema.TaggedError<UnsupportedMediaType>()('UnsupportedMediaType', fields, { httpApiStatus: 415 }) {}
export class UnprocessableEntity extends Schema.TaggedError<UnprocessableEntity>()('UnprocessableEntity', fields, { httpApiStatus: 422 }) {}
export class TooManyRequests extends Schema.TaggedError<TooManyRequests>()('TooManyRequests', fields, { httpApiStatus: 429 }) {}
export class NotImplemented extends Schema.TaggedError<NotImplemented>()('NotImplemented', fields, { httpApiStatus: 501 }) {}
export class BadGateway extends Schema.TaggedError<BadGateway>()('BadGateway', fields, { httpApiStatus: 502 }) {}
export class ServiceUnavailable extends Schema.TaggedError<ServiceUnavailable>()('ServiceUnavailable', fields, { httpApiStatus: 503 }) {}

/** Every refusal the API can answer with, by status. */
export const REFUSALS = {
  400: BadRequest,
  401: Unauthorized,
  403: Forbidden,
  404: NotFound,
  409: Conflict,
  413: PayloadTooLarge,
  415: UnsupportedMediaType,
  422: UnprocessableEntity,
  429: TooManyRequests,
  501: NotImplemented,
  502: BadGateway,
  503: ServiceUnavailable,
} as const;

export type RefusalStatus = keyof typeof REFUSALS;

/** The error schemas each endpoint declares, so the typed client can read any of them. */
export const ApiErrors = Object.values(REFUSALS);

export type ApiError = InstanceType<(typeof REFUSALS)[RefusalStatus]>;

/** The 500 body: anything that went wrong that the API did not mean to refuse. */
export const SERVER_ERROR = { error: 'server_error', message: 'Something went wrong on the server.' } as const;
