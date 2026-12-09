// A stand-in for fal's queue API, shaped like its docs (2026-12): submit to /<model id>, then
// status and result URLs built from the owner and app only, which answer 405 if the endpoint
// path is kept. Results carry the image inline as a data URI (sync_mode). Markers in the prompt
// pick the failure cases.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';
import { mockDisc, mockImage, mockPatch } from './mock-image';

export const TEST_FAL_KEY = 'test-fal-key';

const ENDPOINTS = new Set([
  'blackforestlabs/flux-3.1/fast/text-to-image',
  'openai/gpt-image-2.6/sunburst/text-to-image',
  'blackforestlabs/flux-3.1/fast/edit-image',
  'google/nano-banana-3/edit',
  'bria/rmbg-3',
  // The models the app used until 2026-12-09.
  'fal-ai/flux-2',
  'openai/gpt-image-2',
  'fal-ai/flux-2/edit',
  'fal-ai/nano-banana-2/edit',
  'fal-ai/flux-pro/v1/fill',
  'fal-ai/flux-pro/v1/erase',
  'openai/gpt-image-2/edit',
  'fal-ai/sam-3/image',
  'fal-ai/seedvr/upscale/image',
  'fal-ai/bria/background/remove',
]);
const UPSCALE = 'fal-ai/seedvr/upscale/image';
const CUTOUT = 'bria/rmbg-3';
const isTool = (endpoint: string) => endpoint === UPSCALE || endpoint === CUTOUT || endpoint === 'fal-ai/bria/background/remove';
const FILL = 'fal-ai/flux-pro/v1/fill';
/** FLUX Erase takes the image and the mask as FLUX.1 Fill [pro] does, and no prompt. */
const ERASE = 'fal-ai/flux-pro/v1/erase';
const fluxMask = (endpoint: string) => endpoint === FILL || endpoint === ERASE;
const GPT_EDIT = 'openai/gpt-image-2/edit';
const SAM = 'fal-ai/sam-3/image';

/** The size of an image sent inline as a data URI, or null. */
async function sizeOf(uri: unknown): Promise<[number, number] | null> {
  if (typeof uri !== 'string' || !uri.startsWith('data:')) return null;
  const meta = await sharp(Buffer.from(uri.slice(uri.indexOf(',') + 1), 'base64'))
    .metadata()
    .catch(() => null);
  return meta?.width && meta.height ? [meta.width, meta.height] : null;
}

/**
 * The mask models and SAM 3: FLUX.1 Fill [pro] answers at the image's size, GPT Image 2 at the size
 * asked; both refuse a mask of another size. SAM 3 answers a disc around the first point
 * (sam-empty in its prompt: an empty mask, sam-fail: a 500).
 */
async function regionResult(job: Job): Promise<Reply> {
  const prompt = String(job.body.prompt ?? '');
  const bad = (msg: string, loc: string) => ({ status: 422, body: { detail: [{ loc: ['body', loc], msg, type: 'value_error' }] } });
  if (job.endpoint === SAM) {
    if (prompt.includes('sam-fail')) return { status: 500, body: { detail: 'Internal server error', error_type: 'internal_error' } };
    const size = await sizeOf(job.body.image_url);
    const point = (job.body.point_prompts as Array<{ x: number; y: number }> | undefined)?.[0];
    if (!size || !point) return bad('image_url and point_prompts are required', 'image_url');
    const png = await mockDisc(size[0], size[1], point.x, point.y, prompt.includes('sam-empty') ? 0 : 0.12);
    const mask = { url: `data:image/png;base64,${png.toString('base64')}`, content_type: 'image/png', width: size[0], height: size[1] };
    return { status: 200, body: { masks: [mask], image: mask, metadata: [{}] } };
  }
  const image = await sizeOf(fluxMask(job.endpoint) ? job.body.image_url : (job.body.image_urls as unknown[] | undefined)?.[0]);
  // Both take the mask as mask_url (fal drops fields it doesn't know, so a wrong name would go unnoticed).
  const mask = await sizeOf(job.body.mask_url);
  if (!image) return bad('image is required', fluxMask(job.endpoint) ? 'image_url' : 'image_urls');
  if (!mask) return bad('mask is required', 'mask_url');
  if (mask[0] !== image[0] || mask[1] !== image[1]) return bad('Mask must match the dimensions of the input image', 'mask_url');
  const asked = job.body.image_size as { width?: number; height?: number } | undefined;
  const [w, h] = job.endpoint === GPT_EDIT && asked?.width && asked.height ? [asked.width, asked.height] : image;
  if (job.endpoint === GPT_EDIT && (w % 16 !== 0 || h % 16 !== 0 || w * h < 655_360)) return bad('image_size must be multiples of 16 and at least 655,360 pixels', 'image_size');
  const bytes = await mockPatch(Math.round(w / 4), Math.round(h / 4), prompt);
  const out = { url: `data:image/jpeg;base64,${bytes.toString('base64')}`, content_type: 'image/jpeg', width: w, height: h };
  return { status: 200, body: fluxMask(job.endpoint) ? { images: [out], seed: 7, has_nsfw_concepts: [false], prompt, timings: {} } : { images: [out] } };
}
/**
 * The tools take no prompt, so their failures are set on the mock (failTool). SeedVR answers the
 * image at `upscale_factor` times its size, in `output_format`; Bria answers a PNG with an alpha
 * channel: a disc of the image in the middle, transparent around it. Both answer one `image`.
 */
async function toolResult(job: Job, failure: number | null): Promise<Reply> {
  if (failure === 422) return { status: 422, body: { detail: [{ loc: ['body', 'image_url'], msg: 'The content could not be processed because it violated content policy.', type: 'content_policy_violation' }] } };
  if (failure) return { status: failure, body: { detail: 'Internal server error', error_type: 'internal_error' } };
  const uri = job.body.image_url;
  const size = await sizeOf(uri);
  if (!size) return { status: 422, body: { detail: [{ loc: ['body', 'image_url'], msg: 'image_url is required', type: 'missing' }] } };
  const input = Buffer.from(String(uri).slice(String(uri).indexOf(',') + 1), 'base64');
  if (job.endpoint === UPSCALE) {
    const factor = Number(job.body.upscale_factor ?? 2);
    const [w, h] = [Math.round(size[0] * factor), Math.round(size[1] * factor)];
    const format = job.body.output_format === 'png' ? 'png' : 'jpeg';
    const bytes = await sharp(input).resize(w, h, { fit: 'fill' })[format]().toBuffer();
    return { status: 200, body: { image: { url: `data:image/${format};base64,${bytes.toString('base64')}`, content_type: `image/${format}`, width: w, height: h }, seed: 7 } };
  }
  const [w, h] = size;
  const disc = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><circle cx="${w / 2}" cy="${h / 2}" r="${Math.round(Math.min(w, h) * 0.35)}" fill="#fff"/></svg>`);
  // sharp runs removeAlpha after joinChannel in one pipeline, so the colour and the alpha are read apart first.
  const rgb = await sharp(input).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = await sharp(disc).ensureAlpha().extractChannel(3).raw().toBuffer();
  const png = await sharp(rgb.data, { raw: rgb.info })
    .joinChannel(alpha, { raw: { width: w, height: h, channels: 1 } })
    .png()
    .toBuffer();
  return { status: 200, body: { image: { url: `data:image/png;base64,${png.toString('base64')}`, content_type: 'image/png', width: w, height: h, file_name: 'cutout.png' } } };
}

/** FLUX.2 [dev] (text to image and edit) has a safety checker that flags instead of failing. */
const isFlux = (endpoint: string) => endpoint.startsWith('fal-ai/flux-2');
/** FLUX.2 and both GPT Images take image_size; FLUX 3.1 and Nano Banana take aspect_ratio. */
const takesSize = (endpoint: string) => isFlux(endpoint) || endpoint === 'openai/gpt-image-2' || endpoint === 'openai/gpt-image-2.6/sunburst/text-to-image';
/** Edit endpoints take the images in image_urls. */
const isEdit = (endpoint: string) => endpoint.endsWith('/edit') || endpoint.endsWith('/edit-image');

export type FalRecorded = { method: string; path: string; body: Record<string, unknown>; headers: http.IncomingHttpHeaders; at: number };
type Job = { endpoint: string; body: Record<string, unknown>; readyAt: number; startsAt: number; cancelled: boolean };
type Reply = { status: number; body: unknown };

function dims(endpoint: string, body: Record<string, unknown>): [number, number] {
  if (takesSize(endpoint)) {
    const size = body.image_size as { width?: number; height?: number } | undefined;
    return [size?.width ?? 1024, size?.height ?? 1024];
  }
  const [w, h] = String(body.aspect_ratio ?? '1:1').split(':').map(Number);
  const r = w / h || 1;
  return [Math.round(1024 * Math.sqrt(r)), Math.round(1024 / Math.sqrt(r))];
}

async function result(job: Job): Promise<Reply> {
  const prompt = String(job.body.prompt ?? '');
  if (fluxMask(job.endpoint) || job.endpoint === GPT_EDIT || job.endpoint === SAM) {
    if (prompt.includes('[fal-policy]')) {
      return { status: 422, body: { detail: [{ loc: ['body', 'prompt'], msg: 'The content could not be processed because it violated content policy.', type: 'content_policy_violation' }] } };
    }
    if (prompt.includes('[fal-500]')) return { status: 500, body: { detail: 'Internal server error', error_type: 'internal_error' } };
    return regionResult(job);
  }
  if (prompt.includes('[fal-policy]')) {
    return { status: 422, body: { detail: [{ loc: ['body', 'prompt'], msg: 'The content could not be processed because it violated content policy.', type: 'content_policy_violation' }] } };
  }
  if (prompt.includes('[fal-500]')) return { status: 500, body: { detail: 'Internal server error', error_type: 'internal_error' } };
  // [square-only] answers a square whatever was asked (256x256, like every mock image a quarter size), to check the app crops to the shape picked.
  const [w, h] = prompt.includes('[square-only]') ? [1024, 1024] : dims(job.endpoint, job.body);
  const nsfw = prompt.includes('[fal-flagged]') && isFlux(job.endpoint);
  // Small images keep tests fast; the ratio is what matters.
  const bytes = nsfw
    ? await sharp({ create: { width: Math.round(w / 4), height: Math.round(h / 4), channels: 3, background: { r: 0, g: 0, b: 0 } } }).jpeg({ quality: 80 }).toBuffer()
    : await mockImage(Math.round(w / 4), Math.round(h / 4), 'jpeg', prompt);
  const image = { url: `data:image/jpeg;base64,${bytes.toString('base64')}`, content_type: 'image/jpeg', width: w, height: h };
  return {
    status: 200,
    body:
      isFlux(job.endpoint)
        ? { images: [image], seed: 42, has_nsfw_concepts: [nsfw], prompt, timings: { inference: 1.2 } }
        : { images: [image], description: '' },
  };
}

export async function startMockFal() {
  const requests: FalRecorded[] = [];
  const jobs = new Map<string, Job>();
  // The next tool request on an endpoint answers this status instead of an image (failTool).
  const toolFailures = new Map<string, number>();
  let seq = 0;
  let base = '';

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      /* leave empty */
    }
    const path = (req.url ?? '').split('?')[0];
    requests.push({ method: req.method ?? '', path, body, headers: req.headers, at: Date.now() });
    const send = (reply: Reply) => {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    };
    if (req.headers.authorization !== `Key ${TEST_FAL_KEY}`) return send({ status: 401, body: { detail: 'Invalid API key' } });

    if (req.method === 'POST') {
      const endpoint = path.slice(1);
      if (!ENDPOINTS.has(endpoint)) return send({ status: 404, body: { detail: `Application '${endpoint}' not found` } });
      const prompt = String(body.prompt ?? '');
      if (prompt.includes('[fal-403]')) {
        return send({ status: 403, body: { detail: 'User is locked. Reason: Exhausted balance. Top up your balance at fal.ai/dashboard/billing.' } });
      }
      const urls = body.image_urls;
      if (isEdit(endpoint) && (!Array.isArray(urls) || urls.length === 0 || typeof urls[0] !== 'string')) {
        return send({ status: 422, body: { detail: [{ loc: ['body', 'image_urls'], msg: 'Field required', type: 'missing' }] } });
      }
      const id = `req-${++seq}`;
      const slow = prompt.match(/\[slow:(\d+)\]/);
      // [queued:ms] keeps the request IN_QUEUE that long first, as when fal starts a model.
      const queued = prompt.match(/\[queued:(\d+)\]/);
      const startsAt = Date.now() + (queued ? Number(queued[1]) : 0);
      jobs.set(id, { endpoint, body, startsAt, readyAt: startsAt + (slow ? Number(slow[1]) : 30), cancelled: false });
      const app = endpoint.split('/').slice(0, 2).join('/');
      return send({
        status: 200,
        body: {
          request_id: id,
          response_url: `${base}/${app}/requests/${id}`,
          status_url: `${base}/${app}/requests/${id}/status`,
          cancel_url: `${base}/${app}/requests/${id}/cancel`,
          queue_position: 0,
        },
      });
    }

    const m = path.match(/^\/([^/]+)\/([^/]+)((?:\/[^/]+)*)\/requests\/([^/]+)(\/status|\/cancel)?$/);
    if (!m) return send({ status: 404, body: { detail: 'Not found' } });
    if (m[3]) return send({ status: 405, body: { detail: 'Method Not Allowed' } });
    const job = jobs.get(m[4]);
    if (!job) return send({ status: 404, body: { detail: 'Request not found' } });
    const ready = Date.now() >= job.readyAt;
    if (m[5] === '/cancel' && req.method === 'PUT') {
      job.cancelled = true;
      return send(ready ? { status: 400, body: { status: 'ALREADY_COMPLETED' } } : { status: 202, body: { status: 'CANCELLATION_REQUESTED' } });
    }
    if (m[5] === '/status') {
      if (ready) return send({ status: 200, body: { status: 'COMPLETED', request_id: m[4] } });
      return send(Date.now() < job.startsAt ? { status: 202, body: { status: 'IN_QUEUE', request_id: m[4], queue_position: 0 } } : { status: 202, body: { status: 'IN_PROGRESS', request_id: m[4] } });
    }
    if (!ready) return send({ status: 400, body: { detail: 'Request is still in progress' } });
    if (isTool(job.endpoint)) {
      const failure = toolFailures.get(job.endpoint) ?? null;
      toolFailures.delete(job.endpoint);
      return send(await toolResult(job, failure));
    }
    return send(await result(job));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: base,
    requests,
    submits: () => requests.filter((r) => r.method === 'POST'),
    cancels: () => requests.filter((r) => r.method === 'PUT'),
    reset() {
      requests.length = 0;
      jobs.clear();
      toolFailures.clear();
    },
    /** The next result of this tool (upscale or cutout) fails with `status`: 500, or 422 for a content policy refusal. */
    failTool(tool: 'upscale' | 'cutout', status = 500) {
      toolFailures.set(tool === 'upscale' ? UPSCALE : CUTOUT, status);
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type MockFal = Awaited<ReturnType<typeof startMockFal>>;
