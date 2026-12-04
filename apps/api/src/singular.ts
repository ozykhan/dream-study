// Client for Singular's OpenAI-compatible API: /images/generations and /chat/completions.
// Requests never stream, so errors arrive with their HTTP status and body. Settings are read on
// every call, so the key and base URL can change without a restart (tests rely on it).

import { Clock, Context, Effect, Layer } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';
import { AppConfig } from './config';
import { billedByDefault, SingularError, type ModelErrorCode } from './errors';

export type SingularErrorCode = ModelErrorCode;

const FRIENDLY: Record<SingularErrorCode, string> = {
  no_key: 'The server has no Singular key set.',
  auth: 'Singular did not accept the key.',
  balance: 'The Singular balance is used up.',
  rate_limited: 'Singular is rate limiting requests. Try again in a minute.',
  moderation: "The model's safety filter turned this prompt down.",
  bad_request: 'Singular rejected the request.',
  too_large: 'The request was too large for Singular.',
  not_offered: 'Singular does not offer this endpoint.',
  upstream: 'The model provider had a problem. Try again.',
  timeout: 'The model took too long to answer.',
  network: 'Could not reach Singular.',
  no_image: 'Singular answered without an image.',
  bad_response: 'Singular sent a response the app could not read.',
};

/** A Singular error with its friendly message. Timeouts and network errors count as maybe billed. */
export const singularError = (code: SingularErrorCode, opts: { message?: string; status?: number; detail?: string } = {}) =>
  new SingularError({ code, message: opts.message ?? FRIENDLY[code], status: opts.status ?? 0, detail: opts.detail ?? '', billed: billedByDefault(code) });

export function classify(status: number, body: string): { code: SingularErrorCode; detail: string } {
  let detail = body.slice(0, 400);
  let errCode = '';
  try {
    const json = JSON.parse(body);
    const msg = json?.error?.message ?? json?.message;
    errCode = String(json?.error?.code ?? json?.error?.type ?? json?.code ?? '');
    if (msg) detail = String(msg).slice(0, 400);
  } catch {
    /* body is not JSON */
  }
  const text = `${errCode} ${detail}`.toLowerCase();
  if (status === 401 || status === 403) return { code: 'auth', detail };
  if (status === 402) return { code: 'balance', detail };
  if (status === 429) return { code: 'rate_limited', detail };
  if (status === 413) return { code: 'too_large', detail };
  if (status === 501) return { code: 'not_offered', detail };
  if (/moderation|safety|content.?policy|content_filter/.test(text)) return { code: 'moderation', detail };
  if (status >= 500 || status === 408) return { code: 'upstream', detail };
  return { code: 'bad_request', detail };
}

/** Parses a JSON body, or fails with bad_response. */
const parseBody = <A>(text: string): Effect.Effect<A, SingularError> =>
  Effect.try({ try: () => JSON.parse(text) as A, catch: () => singularError('bad_response', { status: 200, detail: text.slice(0, 200) }) });

export type GeneratedImage = { bytes: Buffer; ms: number; revisedPrompt?: string };

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
};

/** `finishReason` is "length" when the answer hit max_tokens and was cut off. */
export type ChatResult = { text: string; promptTokens: number; completionTokens: number; ms: number; finishReason: string | null };

export type ChatArgs = { model: string; messages: ChatMessage[]; maxTokens?: number; temperature?: number; timeoutMs?: number };

export class Singular extends Context.Service<
  Singular,
  {
    generateImage(args: { model: string; prompt: string; size: string }): Effect.Effect<GeneratedImage, SingularError>;
    chat(args: ChatArgs): Effect.Effect<ChatResult, SingularError>;
  }
>()('dream-study/Singular') {
  static readonly layer = Layer.effect(
    Singular,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      const post = Effect.fnUntraced(function* (path: string, body: unknown, timeoutMs: number) {
        const { singularBaseUrl, singularApiKey } = yield* AppConfig.pipe(Effect.orDie);
        if (!singularApiKey) return yield* singularError('no_key');
        const started = yield* Clock.currentTimeMillis;
        const { status, ok, text } = yield* HttpClientRequest.post(`${singularBaseUrl}${path}`).pipe(
          HttpClientRequest.setHeaders({ 'content-type': 'application/json', authorization: `Bearer ${singularApiKey}` }),
          HttpClientRequest.bodyJsonUnsafe(body),
          client.execute,
          Effect.flatMap((res) => Effect.map(res.text, (text) => ({ status: res.status, ok: res.status >= 200 && res.status < 300, text }))),
          Effect.timeout(timeoutMs),
          Effect.catchTag('TimeoutError', () =>
            Effect.fail(singularError('timeout', { message: `${FRIENDLY.timeout} (no answer in ${Math.round(timeoutMs / 1000)} s)` })),
          ),
          Effect.catchTag('HttpClientError', (err) => Effect.fail(singularError('network', { detail: err.message }))),
        );
        const ms = (yield* Clock.currentTimeMillis) - started;
        if (!ok) {
          const { code, detail } = classify(status, text);
          return yield* singularError(code, { status, detail });
        }
        return { status, text, ms };
      });

      /** Fetches an image Singular linked to instead of sending it inline. */
      const download = (url: string) =>
        client.get(url).pipe(
          Effect.filterOrFail(
            (res) => res.status >= 200 && res.status < 300,
            () => singularError('no_image', { message: 'Could not download the image Singular linked to.' }),
          ),
          Effect.flatMap((res) => res.arrayBuffer),
          Effect.timeout('60 seconds'),
          Effect.map((buf) => Buffer.from(buf)),
          Effect.catchTags({
            TimeoutError: () => Effect.fail(singularError('no_image', { message: 'Could not download the image Singular linked to.' })),
            HttpClientError: () => Effect.fail(singularError('no_image', { message: 'Could not download the image Singular linked to.' })),
          }),
        );

      const generateImage = Effect.fn('Singular.generateImage')(function* (args: { model: string; prompt: string; size: string }) {
        const { imageTimeoutMs } = yield* AppConfig.pipe(Effect.orDie);
        const started = yield* Clock.currentTimeMillis;
        const { text } = yield* post('/images/generations', { model: args.model, prompt: args.prompt, n: 1, size: args.size }, imageTimeoutMs);
        const json = yield* parseBody<{ data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }> }>(text);
        const item = json.data?.[0];
        let bytes: Buffer | null = null;
        if (item?.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
        else if (item?.url) bytes = yield* download(item.url);
        if (!bytes || bytes.length === 0) return yield* singularError('no_image');
        const ms = (yield* Clock.currentTimeMillis) - started;
        return { bytes, ms, revisedPrompt: item?.revised_prompt } satisfies GeneratedImage;
      });

      const chat = Effect.fn('Singular.chat')(function* (args: ChatArgs) {
        const { chatTimeoutMs } = yield* AppConfig.pipe(Effect.orDie);
        const { text, ms } = yield* post(
          '/chat/completions',
          { model: args.model, messages: args.messages, max_tokens: args.maxTokens ?? 400, temperature: args.temperature ?? 0 },
          args.timeoutMs ?? chatTimeoutMs,
        );
        const json = yield* parseBody<{
          choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> }; finish_reason?: string | null }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        }>(text);
        const content = json.choices?.[0]?.message?.content;
        const out = Array.isArray(content) ? content.map((c) => c.text ?? '').join('') : (content ?? '');
        return {
          text: out,
          promptTokens: json.usage?.prompt_tokens ?? 0,
          completionTokens: json.usage?.completion_tokens ?? 0,
          ms,
          finishReason: json.choices?.[0]?.finish_reason ?? null,
        } satisfies ChatResult;
      });

      return Singular.of({ generateImage, chat });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
}

/** Pulls the first JSON object out of a model's answer (it may wrap it in prose or a code fence). Throws if there is none. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON object in the answer');
  return JSON.parse(candidate.slice(start, end + 1));
}
