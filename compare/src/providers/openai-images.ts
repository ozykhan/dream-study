// Client for any OpenAI-compatible /images/generations endpoint (Singular, W.AI).
// It never streams: a streamed call on W.AI swallows the 402 for missing points,
// so we always want the status code and error body.

import { Clock, Effect, Schema } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';

const COST_HEADER = /(cost|price|credit|points|balance|charge|usage)/i;

/** The compare tool's own failure, with a message for the console or the page. */
export class CompareError extends Schema.TaggedError<CompareError>()('CompareError', { message: Schema.String }) {}

export type ImageResult = {
  ok: boolean;
  status: number;
  ms: number;
  image?: string;
  error?: string;
  code?: string;
  headers: Record<string, string>;
  usage?: Record<string, unknown>;
  revisedPrompt?: string;
};

export type GenerateArgs = {
  baseUrl: string;
  apiKey: string;
  model: string;
  prompt: string;
  size?: string;
  seed?: number;
  extra?: Record<string, unknown>;
  timeoutMs?: number;
};

/** Runs an Effect that needs an HTTP client with the fetch one. */
export const runWithFetch = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) => Effect.runPromise(effect.pipe(Effect.provide(FetchHttpClient.layer)));

function pickHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (COST_HEADER.test(k) || k === 'x-request-id') out[k] = v;
  }
  return out;
}

const trimSlash = (url: string) => url.replace(/\/$/, '');

/** The body as JSON, or null when it is not JSON (the caller keeps the text). */
export function parseJsonOrNull<A>(text: string): A | null {
  try {
    return JSON.parse(text) as A;
  } catch {
    return null;
  }
}

/** Fetches an image the provider linked to and inlines it as a data URL. */
const toDataUrl = (client: HttpClient.HttpClient, url: string, timeoutMs: number) =>
  Effect.gen(function* () {
    const res = yield* client.get(url);
    if (res.status < 200 || res.status >= 300) return yield* new CompareError({ message: `image download failed: HTTP ${res.status}` });
    const buf = yield* res.arrayBuffer;
    return `data:${res.headers['content-type'] || 'image/png'};base64,${Buffer.from(buf).toString('base64')}`;
  }).pipe(
    Effect.timeout(timeoutMs),
    Effect.mapError((err) => (err._tag === 'CompareError' ? err : new CompareError({ message: err.message }))),
  );

/** One image. Never fails: a provider error, a timeout or a missing image is in the result. */
export const generateImage = Effect.fn('generateImage')(function* ({ baseUrl, apiKey, model, prompt, size, seed, extra = {}, timeoutMs = 180_000 }: GenerateArgs) {
  const client = yield* HttpClient.HttpClient;
  const body = { model, prompt, n: 1, ...(size ? { size } : {}), ...(seed != null ? { seed } : {}), ...extra };
  const started = yield* Clock.currentTimeMillis;
  const elapsed = Effect.map(Clock.currentTimeMillis, (now) => now - started);

  const answer = yield* HttpClientRequest.post(`${trimSlash(baseUrl)}/images/generations`).pipe(
    HttpClientRequest.setHeaders({ 'content-type': 'application/json', authorization: `Bearer ${apiKey}` }),
    HttpClientRequest.bodyJsonUnsafe(body),
    client.execute,
    Effect.flatMap((res) => Effect.map(res.text, (text) => ({ status: res.status, headers: pickHeaders(res.headers), text }))),
    Effect.timeout(timeoutMs),
    Effect.result,
  );
  if (answer._tag === 'Failure') {
    const timedOut = answer.failure._tag === 'TimeoutError';
    return {
      ok: false,
      status: 0,
      ms: yield* elapsed,
      error: timedOut ? `no response within ${Math.round(timeoutMs / 1000)}s` : `network error: ${answer.failure.message}`,
      code: timedOut ? 'timeout' : 'network',
      headers: {},
    } satisfies ImageResult;
  }
  const { status, headers, text } = answer.success;
  const json = parseJsonOrNull<{
    error?: { message?: string; code?: string; type?: string };
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }>;
    usage?: Record<string, unknown>;
  }>(text);

  if (status < 200 || status >= 300) {
    return {
      ok: false,
      status,
      ms: yield* elapsed,
      error: json?.error?.message || text.slice(0, 300) || `HTTP ${status}`,
      code: json?.error?.code || json?.error?.type || String(status),
      headers,
    } satisfies ImageResult;
  }

  const item = json?.data?.[0];
  let image: string | undefined;
  if (item?.b64_json) image = `data:image/png;base64,${item.b64_json}`;
  else if (item?.url) {
    const left = Math.max(1, timeoutMs - (yield* elapsed));
    const downloaded = yield* Effect.result(toDataUrl(client, item.url, left));
    if (downloaded._tag === 'Failure') {
      return { ok: false, status, ms: yield* elapsed, error: downloaded.failure.message, code: 'download', headers } satisfies ImageResult;
    }
    image = downloaded.success;
  }
  const ms = yield* elapsed;
  if (!image) return { ok: false, status, ms, error: 'response had no image (expected data[0].b64_json or data[0].url)', code: 'no_image', headers } satisfies ImageResult;
  return { ok: true, status, ms, image, headers, usage: json?.usage, revisedPrompt: item?.revised_prompt } satisfies ImageResult;
});

type ModelRow = {
  id?: string;
  name?: string;
  type?: string;
  modality?: string;
  architecture?: { modality?: string; output_modalities?: string[] };
  output_modalities?: string[];
  pricing?: unknown;
  price?: unknown;
};

export const listModels = Effect.fn('listModels')(function* ({ baseUrl, apiKey, timeoutMs = 30_000 }: { baseUrl: string; apiKey?: string; timeoutMs?: number }) {
  const client = yield* HttpClient.HttpClient;
  const { status, text } = yield* HttpClientRequest.get(`${trimSlash(baseUrl)}/models`).pipe(
    HttpClientRequest.setHeaders(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
    client.execute,
    Effect.flatMap((res) => Effect.map(res.text, (text) => ({ status: res.status, text }))),
    Effect.timeout(timeoutMs),
    Effect.mapError((err) => new CompareError({ message: `GET /models: ${err.message}` })),
  );
  if (status < 200 || status >= 300) return yield* new CompareError({ message: `GET /models: HTTP ${status} ${text.slice(0, 200)}` });
  const json = yield* Effect.try({ try: () => JSON.parse(text), catch: () => new CompareError({ message: 'GET /models: the answer was not JSON' }) });
  return (json.data || json.models || json) as ModelRow[];
});
