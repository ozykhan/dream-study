// Client for fal's queue API, used for photo edits because Singular takes no image input.
// Submit to https://queue.fal.run/<model id>, poll the status URL, then fetch the result.
// The queue waits when the account is at its concurrency limit, where fal.run would answer 429.
// The status, result and cancel URLs come from the submit response: fal builds them from the
// owner and app only (fal-ai/flux-2, not fal-ai/flux-2/edit) and answers 405 otherwise.
// Photos go in inline as data URIs and results come back inline (sync_mode), with payload
// storage off, so nothing is left in fal's request history or on its CDN.

import { planSize, type AspectId } from './aspect';
import { config } from './config';
import { ModelError, type ModelErrorCode } from './errors';
import { EDIT_MODELS, IMAGE_MODELS, type EditModelId } from './models';

export class FalError extends ModelError {
  constructor(code: ModelErrorCode, message: string, status = 0, detail = '', billed?: boolean) {
    super(code, message, status, detail, billed);
    this.name = 'FalError';
  }
}

const FRIENDLY: Record<ModelErrorCode, string> = {
  no_key: 'Photo input is off: the server has no fal key set.',
  auth: 'fal did not accept the key.',
  balance: 'The fal balance is used up.',
  rate_limited: 'fal is turning requests away right now. Try again in a minute.',
  moderation: "The model's safety filter turned this down.",
  bad_request: 'fal rejected the request.',
  too_large: 'The photo was too large for the model.',
  not_offered: 'fal does not offer this model.',
  upstream: 'The model had a problem. Try again.',
  timeout: 'The model took too long to answer.',
  network: 'Could not reach fal.',
  no_image: 'fal answered without an image.',
  bad_response: 'fal sent a response the app could not read.',
};

type DetailItem = { loc?: unknown[]; msg?: string; type?: string };

function parseError(body: string): { detail: string; types: string[] } {
  try {
    const json = JSON.parse(body);
    const types: string[] = [];
    if (json?.error_type) types.push(String(json.error_type));
    if (typeof json?.type === 'string') types.push(json.type);
    const d: unknown = json?.detail;
    if (Array.isArray(d)) {
      for (const item of d as DetailItem[]) if (item?.type) types.push(String(item.type));
      const msgs = (d as DetailItem[]).map((x) => x?.msg ?? '').filter(Boolean);
      return { detail: (msgs.join('; ') || body).slice(0, 400), types };
    }
    if (typeof d === 'string') return { detail: d.slice(0, 400), types };
  } catch {
    /* not JSON */
  }
  return { detail: body.slice(0, 400), types: [] };
}

/** Maps a fal error answer to an error code. fal's model errors are 422s with a `type` per item. */
export function classifyFal(status: number, body: string, headerType?: string | null): { code: ModelErrorCode; detail: string } {
  const { detail, types } = parseError(body);
  if (headerType) types.push(headerType);
  const text = `${types.join(' ')} ${detail}`.toLowerCase();
  if (types.includes('content_policy_violation') || /content.?policy|nsfw|safety (?:filter|system|checker)/.test(text)) return { code: 'moderation', detail };
  if (status === 401) return { code: 'auth', detail };
  if (status === 402 || (status === 403 && /balance|locked|exhausted|spend|billing|credit/.test(text))) return { code: 'balance', detail };
  if (status === 403) return { code: 'auth', detail };
  if (status === 429) return { code: 'rate_limited', detail };
  if (status === 413 || types.some((t) => /too_large|too_small/.test(t))) return { code: 'too_large', detail };
  if (status === 404 || status === 405) return { code: 'not_offered', detail };
  if (status === 504 || types.some((t) => /timeout/.test(t))) return { code: 'timeout', detail };
  if (status >= 500) return { code: 'upstream', detail };
  return { code: 'bad_request', detail };
}

export function toDataUri(bytes: Buffer, mime: string): string {
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

export function decodeDataUri(uri: string): Buffer | null {
  if (!uri.startsWith('data:')) return null;
  const comma = uri.indexOf(',');
  if (comma === -1) return null;
  const head = uri.slice(5, comma);
  const data = uri.slice(comma + 1);
  return head.endsWith(';base64') ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data), 'latin1');
}

/** What each edit model takes: FLUX.2 an exact size, Nano Banana 2 an aspect ratio at 1K. */
export function buildEditInput(modelId: EditModelId, args: { prompt: string; imageUri: string; aspect: AspectId }): Record<string, unknown> {
  if (modelId === 'flux-2-edit') {
    const plan = planSize(IMAGE_MODELS['flux-2-dev'], args.aspect);
    return {
      prompt: args.prompt,
      image_urls: [args.imageUri],
      image_size: { width: plan.width, height: plan.height },
      num_images: 1,
      output_format: 'jpeg',
      enable_safety_checker: true,
      sync_mode: true,
    };
  }
  return {
    prompt: args.prompt,
    image_urls: [args.imageUri],
    aspect_ratio: args.aspect,
    resolution: '1K',
    num_images: 1,
    output_format: 'jpeg',
    limit_generations: true,
    sync_mode: true,
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function networkError(err: unknown, billed: boolean): FalError {
  const name = (err as Error)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return new FalError('timeout', FRIENDLY.timeout, 0, String((err as Error)?.message ?? err), billed);
  return new FalError('network', FRIENDLY.network, 0, String((err as Error)?.message ?? err), billed);
}

export type FalResult = { bytes: Buffer; ms: number; requestId: string; description?: string };

/**
 * Runs one request through fal's queue and returns the first image. Errors before the request
 * is queued are not billed; once it is queued, a failure may be (fal can bill 422s).
 */
export async function falRun(args: { endpoint: string; input: Record<string, unknown>; timeoutMs?: number; pollMs?: number }): Promise<FalResult> {
  const { falApiKey, falQueueUrl, imageTimeoutMs } = config();
  if (!falApiKey) throw new FalError('no_key', FRIENDLY.no_key);
  const auth = { authorization: `Key ${falApiKey}` };
  const started = performance.now();
  const timeoutMs = args.timeoutMs ?? imageTimeoutMs;
  const deadline = Date.now() + timeoutMs;
  const pollMs = args.pollMs ?? 1000;

  let res: Response;
  try {
    res = await fetch(`${falQueueUrl}/${args.endpoint}`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', 'x-fal-store-io': '0' },
      body: JSON.stringify(args.input),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (err) {
    throw networkError(err, true);
  }
  const submitText = await res.text();
  if (!res.ok) {
    const c = classifyFal(res.status, submitText, res.headers.get('x-fal-error-type'));
    throw new FalError(c.code, FRIENDLY[c.code], res.status, c.detail, false);
  }
  let submit: { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string };
  try {
    submit = JSON.parse(submitText);
  } catch {
    throw new FalError('bad_response', FRIENDLY.bad_response, res.status, submitText.slice(0, 200), true);
  }
  if (!submit.request_id || !submit.status_url || !submit.response_url) {
    throw new FalError('bad_response', FRIENDLY.bad_response, res.status, submitText.slice(0, 200), true);
  }

  let state = 'IN_QUEUE';
  let misses = 0;
  for (;;) {
    if (Date.now() > deadline) {
      if (submit.cancel_url) fetch(submit.cancel_url, { method: 'PUT', headers: auth, signal: AbortSignal.timeout(10_000) }).catch(() => {});
      throw new FalError('timeout', `${FRIENDLY.timeout} (no answer in ${Math.round(timeoutMs / 1000)} s)`, 0, `last status ${state}`, state !== 'IN_QUEUE');
    }
    await sleep(pollMs);
    let st: Response;
    try {
      st = await fetch(submit.status_url, { headers: auth, signal: AbortSignal.timeout(15_000) });
    } catch (err) {
      if (++misses >= 5) throw networkError(err, true);
      continue;
    }
    const text = await st.text();
    if (!st.ok) {
      if (st.status >= 500 && ++misses < 5) continue;
      const c = classifyFal(st.status, text, st.headers.get('x-fal-error-type'));
      throw new FalError(c.code, FRIENDLY[c.code], st.status, c.detail, true);
    }
    misses = 0;
    try {
      state = String(JSON.parse(text).status ?? state);
    } catch {
      /* keep the last state */
    }
    if (state === 'COMPLETED') break;
  }

  // A failed request is also COMPLETED; the result says how it ended.
  let out: Response;
  try {
    out = await fetch(submit.response_url, { headers: auth, signal: AbortSignal.timeout(60_000) });
  } catch (err) {
    throw networkError(err, true);
  }
  const outText = await out.text();
  if (!out.ok) {
    const c = classifyFal(out.status, outText, out.headers.get('x-fal-error-type'));
    // fal says 5xx errors are never charged and 422s may be.
    throw new FalError(c.code, FRIENDLY[c.code], out.status, c.detail, out.status < 500);
  }
  let json: { images?: Array<{ url?: string }>; has_nsfw_concepts?: boolean[]; description?: string };
  try {
    json = JSON.parse(outText);
  } catch {
    throw new FalError('bad_response', FRIENDLY.bad_response, out.status, outText.slice(0, 200), true);
  }
  // FLUX.2's safety checker returns a black image and flags it instead of failing.
  if (json.has_nsfw_concepts?.[0] === true) throw new FalError('moderation', FRIENDLY.moderation, 200, 'has_nsfw_concepts', true);
  const url = json.images?.[0]?.url;
  if (!url) throw new FalError('no_image', FRIENDLY.no_image, 200, outText.slice(0, 200), true);
  let bytes = decodeDataUri(url);
  if (!bytes) {
    const img = await fetch(url, { signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (!img?.ok) throw new FalError('no_image', 'Could not download the image fal linked to.', img?.status ?? 0, '', true);
    bytes = Buffer.from(await img.arrayBuffer());
  }
  if (bytes.length === 0) throw new FalError('no_image', FRIENDLY.no_image, 200, '', true);
  return { bytes, ms: Math.round(performance.now() - started), requestId: submit.request_id, description: json.description };
}

/** One photo edit on the given model. */
export function editImage(args: { model: EditModelId; prompt: string; imageUri: string; aspect: AspectId; timeoutMs?: number; pollMs?: number }): Promise<FalResult> {
  return falRun({
    endpoint: EDIT_MODELS[args.model].endpoint,
    input: buildEditInput(args.model, args),
    timeoutMs: args.timeoutMs,
    pollMs: args.pollMs,
  });
}
