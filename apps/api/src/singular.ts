// Client for Singular's OpenAI-compatible API, used for chat only (/chat/completions): the agent,
// the classifier, Enhance, the critic and the eval judge. Images are made on fal. Requests never
// stream, so errors arrive with their HTTP status and body. Settings are read on every call, so
// the key and base URL can change without a restart (tests rely on it).

import { Clock, Context, Effect, Layer } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';
import { AppConfig } from './config';
import { billedByDefault, SingularError, type ModelErrorCode } from './errors';
import { annotate, describeDataUri, withoutTraceHeaders } from './tracing';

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
  no_image: 'Singular answered without content.',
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

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
};

/** `finishReason` is "length" when the answer hit max_tokens and was cut off. */
export type ChatResult = { text: string; promptTokens: number; completionTokens: number; ms: number; finishReason: string | null };

export type ChatArgs = { model: string; messages: ChatMessage[]; maxTokens?: number; temperature?: number; timeoutMs?: number };

/**
 * The messages of a chat call as span attributes, one pair per message (gen_ai.prompt.0.role,
 * gen_ai.prompt.0.content), so a long system prompt can't push the visitor's message out of the
 * size limit. Images are described, never included.
 */
export function promptAttributes(messages: ChatMessage[]): Record<string, string> {
  return Object.fromEntries(
    messages.flatMap((m, i) => [
      [`gen_ai.prompt.${i}.role`, m.role],
      [
        `gen_ai.prompt.${i}.content`,
        typeof m.content === 'string' ? m.content : m.content.map((part) => (part.type === 'text' ? part.text : describeDataUri(part.image_url.url))).join('\n'),
      ],
    ]),
  );
}

export class Singular extends Context.Service<
  Singular,
  {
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
          (request) => withoutTraceHeaders(client.execute(request)),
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

      const chat = Effect.fn('Singular.chat')(function* (args: ChatArgs) {
        const { chatTimeoutMs } = yield* AppConfig.pipe(Effect.orDie);
        yield* annotate({
          'gen_ai.operation.name': 'chat',
          'gen_ai.provider.name': 'singular',
          'gen_ai.request.model': args.model,
          'gen_ai.request.max_tokens': args.maxTokens ?? 400,
          'gen_ai.request.temperature': args.temperature ?? 0,
          ...promptAttributes(args.messages),
        });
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
        yield* annotate({
          'gen_ai.completion': out,
          'gen_ai.response.finish_reasons': json.choices?.[0]?.finish_reason ?? undefined,
          'gen_ai.usage.input_tokens': json.usage?.prompt_tokens,
          'gen_ai.usage.output_tokens': json.usage?.completion_tokens,
          'gen_ai.ms': ms,
        });
        return {
          text: out,
          promptTokens: json.usage?.prompt_tokens ?? 0,
          completionTokens: json.usage?.completion_tokens ?? 0,
          ms,
          finishReason: json.choices?.[0]?.finish_reason ?? null,
        } satisfies ChatResult;
      }, Effect.tapError((err) => annotate({ 'error.code': err.code, 'error.status': err.status, 'error.detail': err.detail })));

      return Singular.of({ chat });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
}

/** Pulls the first JSON object out of a model's answer (it may wrap it in prose or a code fence). Throws if there is none. */
/**
 * The JSON object in an answer that was cut off at the token limit: everything up to the last
 * object or list that closed, with what was still open closed after it. A list cut in its third
 * entry keeps the first two. Throws when nothing complete is left.
 */
export function extractCutJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*)$/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  if (start === -1) throw new Error('no JSON object in the answer');
  // What is open at each point, as the brackets that would close it, and every place something closed.
  const open: string[] = [];
  const cuts: Array<{ at: number; closers: string }> = [];
  let inString = false;
  let escaped = false;
  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') open.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') {
      open.pop();
      // The object closed after all: nothing was cut.
      if (open.length === 0) return JSON.parse(candidate.slice(start, i + 1));
      cuts.push({ at: i + 1, closers: [...open].reverse().join('') });
    }
  }
  for (const cut of cuts.reverse()) {
    try {
      return JSON.parse(candidate.slice(start, cut.at) + cut.closers);
    } catch {
      // An earlier place may still parse.
    }
  }
  throw new Error('nothing complete in the cut-off answer');
}

export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON object in the answer');
  return JSON.parse(candidate.slice(start, end + 1));
}
