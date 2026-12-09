// Client for fal's queue API, which makes every image: from a prompt (FLUX 3.1 Fast, GPT Image 2.6)
// and from a photo (the edit models). Submit to https://queue.fal.run/<model id>, poll the status URL, then fetch the result.
// The queue waits when the account is at its concurrency limit, where fal.run would answer 429.
// The status, result and cancel URLs come from the submit response: fal builds them from the
// owner and app only (fal-ai/flux-2, not fal-ai/flux-2/edit) and answers 405 otherwise.
// Photos go in inline as data URIs and results come back inline (sync_mode), with payload
// storage off, so nothing is left in fal's request history or on its CDN.

import { Clock, Context, Duration, Effect, Layer } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';
import { closestAspect, planSize, type AspectId } from '@dream-study/contract/aspect';
import { AppConfig } from './config';
import { FalError, type ModelErrorCode } from './errors';
import { annotate, withoutSpan, withoutTraceHeaders } from './tracing';
import {
  EDIT_MODELS,
  GPT_IMAGE_QUALITY,
  IMAGE_MODELS,
  MASK_MODELS,
  SEGMENT_MODEL,
  TOOL_MODEL,
  TOOL_MODELS,
  UPSCALE_FACTOR,
  type EditModelId,
  type ImageModelId,
  type ImageTool,
  type MaskModelId,
} from '@dream-study/contract/models';

const FRIENDLY: Record<ModelErrorCode, string> = {
  no_key: 'Making images is off: the server has no fal key set.',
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

/** A fal error with its friendly message. Errors before a request is queued are not billed. */
export const falError = (code: ModelErrorCode, billed: boolean, opts: { message?: string; status?: number; detail?: string } = {}) =>
  new FalError({ code, message: opts.message ?? FRIENDLY[code], status: opts.status ?? 0, detail: opts.detail ?? '', billed });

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

/**
 * What each edit model takes: FLUX 3.1 Fast edit and the Nano Bananas an aspect ratio at 1K, FLUX.2
 * an exact size. `moreUris` go after the first image, in order: a new image drawn from references
 * sends them all, and the prompt names them "image 1", "image 2" by that order.
 */
export function buildEditInput(modelId: EditModelId, args: { prompt: string; imageUri: string; moreUris?: readonly string[]; aspect: AspectId }): Record<string, unknown> {
  const image_urls = [args.imageUri, ...(args.moreUris ?? [])];
  if (modelId === 'flux-3.1-fast-edit') {
    return { prompt: args.prompt, image_urls, aspect_ratio: args.aspect, resolution: '1k', output_format: 'jpeg', sync_mode: true };
  }
  if (modelId === 'flux-2-edit') {
    const plan = planSize(IMAGE_MODELS['flux-2-dev'], args.aspect);
    return {
      prompt: args.prompt,
      image_urls,
      image_size: { width: plan.width, height: plan.height },
      num_images: 1,
      output_format: 'jpeg',
      enable_safety_checker: true,
      sync_mode: true,
    };
  }
  return {
    prompt: args.prompt,
    image_urls,
    aspect_ratio: args.aspect,
    resolution: '1K',
    num_images: 1,
    output_format: 'jpeg',
    limit_generations: true,
    sync_mode: true,
  };
}

/**
 * What each text-to-image model takes: FLUX 3.1 Fast an aspect ratio at 1K (the size planned for it
 * names the ratio), GPT Image an exact size and its quality, which sets its price, FLUX.2 an exact size.
 */
export function buildImageInput(modelId: ImageModelId, args: { prompt: string; width: number; height: number }): Record<string, unknown> {
  if (modelId === 'flux-3.1-fast') {
    return { prompt: args.prompt, aspect_ratio: closestAspect(args.width, args.height), resolution: '1k', output_format: 'jpeg', sync_mode: true };
  }
  const common = { prompt: args.prompt, image_size: { width: args.width, height: args.height }, num_images: 1, output_format: 'jpeg', sync_mode: true };
  if (modelId === 'gpt-image-2.6' || modelId === 'gpt-image-2') return { ...common, quality: GPT_IMAGE_QUALITY };
  return { ...common, enable_safety_checker: true };
}

/**
 * What each marked-area model takes. Both get a crop of the image and a mask of the same size,
 * white where to paint. FLUX.1 Fill [pro] answers at the crop's size; GPT Image 2 is told it.
 */
export function buildMaskInput(
  modelId: MaskModelId,
  args: { prompt: string; imageUri: string; maskUri: string; width: number; height: number },
): Record<string, unknown> {
  // FLUX Erase takes no prompt. dilate_pixels 0: the app's mask is already grown past the marks.
  if (modelId === 'flux-erase') return { image_url: args.imageUri, mask_url: args.maskUri, dilate_pixels: 0, output_format: 'jpeg', sync_mode: true };
  if (modelId === 'flux-fill-pro') {
    return {
      prompt: args.prompt,
      image_url: args.imageUri,
      mask_url: args.maskUri,
      num_images: 1,
      output_format: 'jpeg',
      safety_tolerance: '2',
      sync_mode: true,
    };
  }
  return {
    prompt: args.prompt,
    image_urls: [args.imageUri],
    mask_url: args.maskUri,
    image_size: { width: args.width, height: args.height },
    quality: GPT_IMAGE_QUALITY,
    num_images: 1,
    output_format: 'jpeg',
    sync_mode: true,
  };
}

/** What SAM 3 takes to pick out the thing at one point (pixels on the image sent), named in a word or two. */
export function buildSegmentInput(args: { imageUri: string; x: number; y: number; object: string }): Record<string, unknown> {
  return {
    image_url: args.imageUri,
    prompt: args.object,
    point_prompts: [{ x: Math.round(args.x), y: Math.round(args.y), label: 1, object_id: 1 }],
    apply_mask: false,
    return_multiple_masks: false,
    output_format: 'png',
    sync_mode: true,
  };
}

/**
 * What each tool takes: the image. Upscale also takes its factor, and answers as a JPEG (a 2x PNG
 * would be several times bigger to store); Cut out answers a PNG with a transparent background, and
 * takes what to keep in a few words when the visitor named it ("only the mug"), at the same price.
 */
export function buildToolInput(tool: ImageTool, imageUri: string, keep?: string | null): Record<string, unknown> {
  if (tool === 'upscale') {
    return { image_url: imageUri, upscale_mode: 'factor', upscale_factor: UPSCALE_FACTOR, output_format: 'jpg', enable_safety_checker: true, sync_mode: true };
  }
  return { image_url: imageUri, ...(keep ? { prompt: keep } : {}), sync_mode: true };
}

/** `queuedMs`: how long the request waited in fal's queue before a model started on it. */
export type FalResult = { bytes: Buffer; ms: number; queuedMs: number; requestId: string; description?: string };

/** Runs once when fal starts on a request (it leaves the queue). It must not fail. */
export type OnStart = Effect.Effect<void>;

export type FalRunArgs = {
  endpoint: string;
  input: Record<string, unknown>;
  timeoutMs?: number;
  pollMs?: number;
  /** Where the answer's file is; the first image by default. */
  pick?: (json: FalAnswer) => string | undefined;
  onStart?: OnStart;
};
type FalAnswer = { images?: Array<{ url?: string }>; masks?: Array<{ url?: string }>; image?: { url?: string }; has_nsfw_concepts?: boolean[]; description?: string };
export type ImageArgs = { model: ImageModelId; prompt: string; width: number; height: number; timeoutMs?: number; pollMs?: number; onStart?: OnStart };
export type EditArgs = { model: EditModelId; prompt: string; imageUri: string; /** Reference images after the first, in order. */ moreUris?: readonly string[]; aspect: AspectId; timeoutMs?: number; pollMs?: number; onStart?: OnStart };
export type MaskEditArgs = { model: MaskModelId; prompt: string; imageUri: string; maskUri: string; width: number; height: number; timeoutMs?: number };
export type SegmentArgs = { imageUri: string; x: number; y: number; object: string; timeoutMs?: number };
/** `keep`: for a cut-out, what to keep in a few words ("only the mug"); none keeps the main subject. */
export type ToolArgs = { tool: ImageTool; imageUri: string; keep?: string | null; timeoutMs?: number; pollMs?: number; onStart?: OnStart };

type Answer = { status: number; ok: boolean; text: string; errorType: string | null };

/** The `status` field of a queue status answer, or null when it can't be read (the poll keeps the last one). */
function statusOf(text: string): string | null {
  try {
    const status = (JSON.parse(text) as { status?: unknown }).status;
    return status == null ? null : String(status);
  } catch {
    return null;
  }
}

export class Fal extends Context.Service<
  Fal,
  {
    /**
     * Runs one request through fal's queue and returns the first image. Errors before the request
     * is queued are not billed; once it is queued, a failure may be (fal can bill 422s).
     */
    run(args: FalRunArgs): Effect.Effect<FalResult, FalError>;
    /** One image from a prompt on the given model, at a size from its list. */
    generateImage(args: ImageArgs): Effect.Effect<FalResult, FalError>;
    /** One photo edit on the given model, or a new image drawn from several reference images. */
    editImage(args: EditArgs): Effect.Effect<FalResult, FalError>;
    /** One edit of a masked area: the result has the crop's size. */
    maskEdit(args: MaskEditArgs): Effect.Effect<FalResult, FalError>;
    /** A mask of the thing at a point (SAM 3), as image bytes. */
    segment(args: SegmentArgs): Effect.Effect<FalResult, FalError>;
    /** One tool on an image: Upscale 2x (a JPEG) or Cut out (a PNG with a transparent background). */
    tool(args: ToolArgs): Effect.Effect<FalResult, FalError>;
  }
>()('dream-study/Fal') {
  static readonly layer = Layer.effect(
    Fal,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      /** One HTTP call with a time limit. A timeout or a network failure becomes a FalError. */
      const call = (request: HttpClientRequest.HttpClientRequest, timeout: Duration.Input, billed: boolean) =>
        withoutTraceHeaders(client.execute(request)).pipe(
          Effect.flatMap((res) =>
            Effect.map(res.text, (text): Answer => ({ status: res.status, ok: res.status >= 200 && res.status < 300, text, errorType: res.headers['x-fal-error-type'] ?? null })),
          ),
          Effect.timeout(timeout),
          Effect.catchTags({
            TimeoutError: (err) => Effect.fail(falError('timeout', billed, { detail: err.message })),
            HttpClientError: (err) => Effect.fail(falError('network', billed, { detail: err.message })),
          }),
        );

      const fail = (answer: Answer, billed: boolean) => {
        const c = classifyFal(answer.status, answer.text, answer.errorType);
        return falError(c.code, billed, { status: answer.status, detail: c.detail });
      };

      const run = Effect.fn('Fal.run')(function* (args: FalRunArgs) {
        const { falApiKey, falQueueUrl, imageTimeoutMs } = yield* AppConfig.pipe(Effect.orDie);
        if (!falApiKey) return yield* falError('no_key', false);
        const auth = { authorization: `Key ${falApiKey}` };
        const started = yield* Clock.currentTimeMillis;
        const timeoutMs = args.timeoutMs ?? imageTimeoutMs;
        const deadline = started + timeoutMs;
        const pollMs = args.pollMs ?? 1000;
        yield* annotate({ 'fal.endpoint': args.endpoint, 'fal.input': args.input });

        const submitted = yield* call(
          HttpClientRequest.post(`${falQueueUrl}/${args.endpoint}`).pipe(
            HttpClientRequest.setHeaders({ ...auth, 'content-type': 'application/json', 'x-fal-store-io': '0' }),
            HttpClientRequest.bodyJsonUnsafe(args.input),
          ),
          '60 seconds',
          true,
        );
        if (!submitted.ok) return yield* fail(submitted, false);
        const bad = (answer: Answer) => falError('bad_response', true, { status: answer.status, detail: answer.text.slice(0, 200) });
        const submit = yield* Effect.try({
          try: () => JSON.parse(submitted.text) as { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string },
          catch: () => bad(submitted),
        });
        if (!submit.request_id || !submit.status_url || !submit.response_url) return yield* bad(submitted);
        yield* annotate({ 'fal.request_id': submit.request_id });

        let state = 'IN_QUEUE';
        let misses = 0;
        let polls = 0;
        // When fal started on it: a request can wait in the queue for a model to start (94 s on 2026-12-05, against about 6 s of drawing).
        let startedAt: number | null = null;
        for (;;) {
          if ((yield* Clock.currentTimeMillis) > deadline) {
            // Ask fal to drop it, without waiting for the answer.
            if (submit.cancel_url) {
              yield* Effect.forkDetach(
                call(HttpClientRequest.put(submit.cancel_url).pipe(HttpClientRequest.setHeaders(auth)), '10 seconds', true).pipe(Effect.ignore),
              );
            }
            return yield* falError('timeout', state !== 'IN_QUEUE', {
              message: `${FRIENDLY.timeout} (no answer in ${Math.round(timeoutMs / 1000)} s)`,
              detail: `last status ${state}`,
            });
          }
          yield* Effect.sleep(pollMs);
          polls++;
          const polled = yield* withoutSpan(call(HttpClientRequest.get(submit.status_url).pipe(HttpClientRequest.setHeaders(auth)), '15 seconds', true)).pipe(
            Effect.map((answer) => ({ answer, missed: null })),
            Effect.catch((err) => Effect.succeed({ answer: null, missed: err })),
          );
          if (polled.missed) {
            if (++misses >= 5) return yield* polled.missed;
            continue;
          }
          const st = polled.answer!;
          if (!st.ok) {
            if (st.status >= 500 && ++misses < 5) continue;
            return yield* fail(st, true);
          }
          misses = 0;
          state = statusOf(st.text) ?? state;
          if (state !== 'IN_QUEUE' && startedAt === null) {
            startedAt = yield* Clock.currentTimeMillis;
            if (args.onStart) yield* args.onStart;
          }
          if (state === 'COMPLETED') break;
        }
        yield* annotate({ 'fal.polls': polls, 'fal.queued_ms': (startedAt ?? started) - started });

        // A failed request is also COMPLETED; the result says how it ended. The image comes inline, and a
        // cut-out of a 4 MP photo is a PNG of several MB: on 2026-12-09 three took over 60 s to fetch on a
        // home connection, and fal had billed them already.
        const out = yield* call(HttpClientRequest.get(submit.response_url).pipe(HttpClientRequest.setHeaders(auth)), '120 seconds', true);
        // fal says 5xx errors are never charged and 422s may be.
        if (!out.ok) return yield* fail(out, out.status < 500);
        const json = yield* Effect.try({
          try: () => JSON.parse(out.text) as FalAnswer,
          catch: () => bad(out),
        });
        // FLUX's safety checker returns a black image and flags it instead of failing.
        if (json.has_nsfw_concepts?.[0] === true) return yield* falError('moderation', true, { status: 200, detail: 'has_nsfw_concepts' });
        const url = args.pick ? args.pick(json) : json.images?.[0]?.url;
        if (!url) return yield* falError('no_image', true, { status: 200, detail: out.text.slice(0, 200) });
        let bytes = decodeDataUri(url);
        if (!bytes) {
          const noImage = (status = 0) => falError('no_image', true, { message: 'Could not download the image fal linked to.', status });
          const img = yield* client.get(url).pipe(
            Effect.timeout('60 seconds'),
            Effect.mapError(() => noImage()),
          );
          if (img.status < 200 || img.status >= 300) return yield* noImage(img.status);
          bytes = Buffer.from(yield* img.arrayBuffer.pipe(Effect.mapError(() => noImage(img.status))));
        }
        if (bytes.length === 0) return yield* falError('no_image', true, { status: 200 });
        const ms = (yield* Clock.currentTimeMillis) - started;
        yield* annotate({ 'fal.ms': ms, 'fal.output_bytes': bytes.length, 'fal.description': json.description });
        return { bytes, ms, queuedMs: (startedAt ?? started) - started, requestId: submit.request_id, description: json.description } satisfies FalResult;
      }, Effect.tapError((err) => annotate({ 'error.code': err.code, 'error.status': err.status, 'error.detail': err.detail, 'error.billed': err.billed })));

      const generateImage = (args: ImageArgs) =>
        run({ endpoint: IMAGE_MODELS[args.model].endpoint, input: buildImageInput(args.model, args), timeoutMs: args.timeoutMs, pollMs: args.pollMs, onStart: args.onStart });

      const editImage = (args: EditArgs) =>
        run({ endpoint: EDIT_MODELS[args.model].endpoint, input: buildEditInput(args.model, args), timeoutMs: args.timeoutMs, pollMs: args.pollMs, onStart: args.onStart });

      const maskEdit = (args: MaskEditArgs) =>
        run({ endpoint: MASK_MODELS[args.model].endpoint, input: buildMaskInput(args.model, args), timeoutMs: args.timeoutMs });

      const segment = (args: SegmentArgs) =>
        run({
          endpoint: SEGMENT_MODEL.endpoint,
          input: buildSegmentInput(args),
          timeoutMs: args.timeoutMs ?? 60_000,
          pick: (json) => json.masks?.[0]?.url ?? json.image?.url,
        });

      // Both answer one `image`, not a list.
      const tool = (args: ToolArgs) =>
        run({
          endpoint: TOOL_MODELS[TOOL_MODEL[args.tool]].endpoint,
          input: buildToolInput(args.tool, args.imageUri, args.keep),
          timeoutMs: args.timeoutMs,
          pollMs: args.pollMs,
          onStart: args.onStart,
          pick: (json) => json.image?.url ?? json.images?.[0]?.url,
        });

      return Fal.of({ run, generateImage, editImage, maskEdit, segment, tool });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
}
