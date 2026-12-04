// Client for Singular's OpenAI-compatible API: /images/generations and /chat/completions.
// Requests never stream, so errors arrive with their HTTP status and body.

import { config } from './config';

export type SingularErrorCode =
  | 'no_key'
  | 'auth'
  | 'balance'
  | 'rate_limited'
  | 'moderation'
  | 'bad_request'
  | 'too_large'
  | 'not_offered'
  | 'upstream'
  | 'timeout'
  | 'network'
  | 'no_image'
  | 'bad_response';

export class SingularError extends Error {
  constructor(
    public code: SingularErrorCode,
    message: string,
    public status = 0,
    public detail = '',
  ) {
    super(message);
    this.name = 'SingularError';
  }

  /** Errors where Singular may still have billed the request. */
  get maybeBilled(): boolean {
    return this.code === 'timeout' || this.code === 'network';
  }
}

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

function classify(status: number, body: string): { code: SingularErrorCode; detail: string } {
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

async function post(path: string, body: unknown, timeoutMs: number): Promise<{ status: number; text: string; ms: number }> {
  const { singularBaseUrl, singularApiKey } = config();
  if (!singularApiKey) throw new SingularError('no_key', FRIENDLY.no_key);
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(`${singularBaseUrl}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${singularApiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const name = (err as Error)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new SingularError('timeout', `${FRIENDLY.timeout} (no answer in ${Math.round(timeoutMs / 1000)} s)`);
    }
    throw new SingularError('network', FRIENDLY.network, 0, String((err as Error)?.message ?? err));
  }
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  if (!res.ok) {
    const { code, detail } = classify(res.status, text);
    throw new SingularError(code, FRIENDLY[code], res.status, detail);
  }
  return { status: res.status, text, ms };
}

export type GeneratedImage = { bytes: Buffer; ms: number; revisedPrompt?: string };

export async function generateImage(args: { model: string; prompt: string; size: string }): Promise<GeneratedImage> {
  const { imageTimeoutMs } = config();
  const started = performance.now();
  const { text } = await post('/images/generations', { model: args.model, prompt: args.prompt, n: 1, size: args.size }, imageTimeoutMs);
  let json: { data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string }> };
  try {
    json = JSON.parse(text);
  } catch {
    throw new SingularError('bad_response', FRIENDLY.bad_response, 200, text.slice(0, 200));
  }
  const item = json.data?.[0];
  let bytes: Buffer | null = null;
  if (item?.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
  else if (item?.url) {
    const res = await fetch(item.url, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!res?.ok) throw new SingularError('no_image', 'Could not download the image Singular linked to.');
    bytes = Buffer.from(await res.arrayBuffer());
  }
  if (!bytes || bytes.length === 0) throw new SingularError('no_image', FRIENDLY.no_image);
  return { bytes, ms: Math.round(performance.now() - started), revisedPrompt: item?.revised_prompt };
}

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
};

export type ChatResult = { text: string; promptTokens: number; completionTokens: number; ms: number };

export async function chat(args: {
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  timeoutMs?: number;
}): Promise<ChatResult> {
  const { text, ms } = await post(
    '/chat/completions',
    {
      model: args.model,
      messages: args.messages,
      max_tokens: args.maxTokens ?? 400,
      temperature: args.temperature ?? 0,
    },
    args.timeoutMs ?? config().chatTimeoutMs,
  );
  let json: {
    choices?: Array<{ message?: { content?: string | Array<{ type?: string; text?: string }> } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  try {
    json = JSON.parse(text);
  } catch {
    throw new SingularError('bad_response', FRIENDLY.bad_response, 200, text.slice(0, 200));
  }
  const content = json.choices?.[0]?.message?.content;
  const out = Array.isArray(content) ? content.map((c) => c.text ?? '').join('') : (content ?? '');
  return {
    text: out,
    promptTokens: json.usage?.prompt_tokens ?? 0,
    completionTokens: json.usage?.completion_tokens ?? 0,
    ms,
  };
}

/** Pulls the first JSON object out of a model's answer (it may wrap it in prose or a code fence). */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('no JSON object in the answer');
  return JSON.parse(candidate.slice(start, end + 1));
}
