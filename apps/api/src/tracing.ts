// Traces, so a bad render or reply can be read back without a copy of the database. Each request
// is one trace, and a render it starts runs on in the same trace: the visitor's message, the agent's
// plan, every model call with what it was sent and what it answered, the routing, what went to fal,
// and how the creation ended, with times and costs. Functions named with `Effect.fn` are spans.
//
// They go out over OpenTelemetry (OTLP over HTTP) to OTEL_EXPORTER_OTLP_ENDPOINT. Railway sets that
// variable, and the header its receiver wants, when tracing is switched on for the service, and a
// Claude thread reads the traces with the Railway tools (list-traces, get-trace). With no endpoint,
// nothing is sent. Photos never go into a trace: a data URI becomes "[image/jpeg, 120 KB]".

import { ConfigProvider, Effect, Layer } from 'effect';
import { FetchHttpClient, HttpClient, HttpMiddleware, type HttpServerRequest } from 'effect/http';
import { OtlpSerialization, OtlpTracer } from 'effect/observability';
import { TracingConfig } from './config';

/**
 * Exports spans when an OTLP endpoint is set. Effect exports traces only when OTEL_TRACES_EXPORTER
 * names otlp; here an endpoint alone is enough (OTEL_TRACES_EXPORTER=none still turns it off).
 */
const Exporter = Layer.unwrap(
  Effect.gen(function* () {
    const { protocol, version } = yield* TracingConfig.pipe(Effect.orDie);
    return OtlpTracer.layerFromConfig({ resource: { serviceName: 'dream-study-api', serviceVersion: version } }).pipe(
      Layer.provide(protocol === 'http/json' ? OtlpSerialization.layerJson : OtlpSerialization.layerProtobuf),
      Layer.provide(FetchHttpClient.layer),
      Layer.provide(ConfigProvider.layerAdd(ConfigProvider.fromUnknown({ OTEL_TRACES_EXPORTER: 'otlp' }))),
    );
  }),
);

/**
 * The exporter, no span for image files, and span names that say what a request was ("POST
 * /api/chat", "GET /api/creations/:id", "POST queue.fal.run"). Part of AppLayer, so tests trace the same way.
 */
export const TracingLayer = Layer.mergeAll(
  Exporter,
  Layer.succeed(HttpMiddleware.TracerDisabledWhen)((request) => untracedRequest(request)),
  Layer.succeed(HttpMiddleware.SpanNameGenerator)((request) => `${request.method} ${routeOf(request.url)}`),
  Layer.succeed(HttpClient.SpanNameGenerator)((request) => `${request.method} ${hostOf(request.url)}`),
);

/** A request's path with ids as ":id", so one kind of request has one name. */
export function routeOf(url: string): string {
  return url.split('?')[0].replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\/|$)/gi, '/:id');
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** A call to another company's API without our trace headers: they have no use for them. */
export const withoutTraceHeaders = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.provideService(call, HttpClient.TracerPropagationEnabled, false);

/** A call that makes no span of its own (fal's status polls, once a second while a render waits). */
export const withoutSpan = <A, E, R>(call: Effect.Effect<A, E, R>) => Effect.provideService(call, HttpClient.TracerDisabledWhen, () => true);

/** Requests that get no span of their own: image files, which a page asks for by the dozen. Railway's edge still traces them. */
export const untracedRequest = (request: HttpServerRequest.HttpServerRequest) => request.method === 'GET' && request.url.startsWith('/api/images/');

/** Railway cuts an attribute at 16 KiB; this keeps the start and the end of a longer text, under that. */
export const TRACE_TEXT_BYTES = 15_000;

/** A text cut to `maxBytes` of UTF-8, keeping its start and its end, with how much was left out between. */
export function clipForTrace(text: string, maxBytes = TRACE_TEXT_BYTES): string {
  const bytes = Buffer.byteLength(text);
  if (bytes <= maxBytes) return text;
  let keep = Math.floor((text.length * maxBytes) / bytes) - 80;
  for (;;) {
    const head = text.slice(0, Math.ceil((keep * 2) / 3));
    const tail = text.slice(text.length - Math.floor(keep / 3));
    const out = `${head}\n[... ${text.length - head.length - tail.length} characters left out ...]\n${tail}`;
    if (Buffer.byteLength(out) <= maxBytes || keep <= 0) return out;
    keep = Math.floor(keep * 0.9);
  }
}

/** "[image/jpeg, 120 KB]" for a data URI, so no photo goes into a trace. Other text is left as it is. */
export function describeDataUri(value: string): string {
  if (!value.startsWith('data:')) return value;
  const comma = value.indexOf(',');
  const head = value.slice(5, comma === -1 ? 40 : comma);
  const mime = head.split(';')[0] || 'data';
  const body = comma === -1 ? '' : value.slice(comma + 1);
  const size = head.includes(';base64') ? Math.floor((body.length * 3) / 4) : body.length;
  return `[${mime}, ${Math.max(1, Math.round(size / 1024))} KB]`;
}

/** A copy of `value` with every data URI in it described instead of included. */
export function withoutPhotos(value: unknown): unknown {
  if (typeof value === 'string') return describeDataUri(value);
  if (Array.isArray(value)) return value.map(withoutPhotos);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutPhotos(v)]));
  return value;
}

/** A value as a span attribute: text cut to size, numbers and booleans as they are, anything else as JSON without photos. */
export function traceValue(value: unknown): string | number | boolean {
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return clipForTrace(describeDataUri(value));
  return clipForTrace(JSON.stringify(withoutPhotos(value)) ?? String(value));
}

/** Adds attributes to the current span. Empty ones (null, undefined) are left out. */
export const annotate = (attributes: Record<string, unknown>): Effect.Effect<void> =>
  Effect.annotateCurrentSpan(Object.fromEntries(Object.entries(attributes).flatMap(([k, v]) => (v == null ? [] : [[k, traceValue(v)]]))));

/** The current trace's id, for a log line that leads to the trace, or null outside a span. */
export const currentTraceId: Effect.Effect<string | null> = Effect.currentSpan.pipe(
  Effect.map((span) => span.traceId),
  Effect.orElseSucceed(() => null),
);

/**
 * One log line that ends with the trace id, like "render 4f2c done: flux-3.1-fast, 8.1 s, $0.015, trace 0af7...",
 * so the Railway log leads to the whole story. Empty parts are left out; `bad` logs it as a warning.
 */
export const logReport = (head: string, bad: boolean, parts: ReadonlyArray<string | null | undefined>) =>
  Effect.gen(function* () {
    const trace = yield* currentTraceId;
    const line = `${head}: ${[...parts, trace ? `trace ${trace}` : null].filter((p) => p != null && p !== '').join(', ')}`;
    yield* bad ? Effect.logWarning(line) : Effect.logInfo(line);
  });
