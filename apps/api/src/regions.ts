// Edits of a marked area. The marks become a mask at the source image's size, grown a little so
// the model has room to blend. A crop around the mask (with context, scaled to about 1 MP, which
// also gives a small area more pixels) and the same crop of the mask go to the model. Its answer is
// scaled back and pasted inside the mask only, with a soft edge, so outside the marks the image
// stays as it was (one JPEG re-encode aside).

import { Effect } from 'effect';
import sharp from 'sharp';
import { markShapes, OBJECT_RADIUS, segmentCalls, shapesSvg, SPOT_RADIUS, type Mark, type MarkArea, type PointMark, type Region } from '@dream-study/contract/marks';
import { SEGMENT_MODEL, type MaskModelId } from '@dream-study/contract/models';
import { ImageError, isModelError } from './errors';
import { Fal } from './fal';
import { editSource, withSharp } from './images';

/** The largest crop sent, in pixels: FLUX.1 Fill [pro] bills per megapixel, rounded up. */
export const CROP_MAX_PIXELS = 1_000_000;
/** GPT Image 2 on fal takes at least this many pixels. */
export const CROP_MIN_PIXELS = 655_360;
/** How much the mask grows for the model, and how soft the pasted edge is, as shares of the short side. */
export const GROW = 0.02;
export const FEATHER = 0.006;

/** A greyscale mask, one byte per pixel, 255 where the edit goes. */
export type Mask = { data: Buffer; width: number; height: number };
export type Bounds = { x0: number; y0: number; x1: number; y1: number };
/** The part of the source sent to the model (left, top, width, height) and the size it is sent at. */
export type Crop = { left: number; top: number; width: number; height: number; outW: number; outH: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const raw = (m: Mask) => ({ raw: { width: m.width, height: m.height, channels: 1 as const } });

/** The radius a point stands for: a spot to add something, or the thing under it when it couldn't be picked out. */
export const pointRadius = (area: MarkArea) => (area === 'spot' ? SPOT_RADIUS : OBJECT_RADIUS);

/** The pixels a mask covers, or null when it covers none. */
export function maskBounds(m: Mask): Bounds | null {
  let x0 = m.width;
  let y0 = m.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < m.height; y++) {
    const row = y * m.width;
    for (let x = 0; x < m.width; x++) {
      if (m.data[row + x] < 128) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/** The share of the image a mask covers. */
export function maskShare(m: Mask): number {
  let on = 0;
  for (let i = 0; i < m.data.length; i++) if (m.data[i] >= 128) on++;
  return on / m.data.length;
}

/**
 * Where to crop around the marks: twice their size or a fifth of the short side more, whichever is
 * larger, at least 45% of the short side, between 1:2 and 2:1, inside the image. It is sent at
 * about 1 MP in multiples of 32, so a small area is scaled up and a large one down.
 */
export function planCrop(b: Bounds, W: number, H: number): Crop {
  const short = Math.min(W, H);
  const bw = b.x1 - b.x0;
  const bh = b.y1 - b.y0;
  let cw = Math.max(bw * 2, bw + 0.2 * short, 0.45 * short);
  let ch = Math.max(bh * 2, bh + 0.2 * short, 0.45 * short);
  if (cw > 2 * ch) ch = cw / 2;
  if (ch > 2 * cw) cw = ch / 2;
  const width = Math.round(Math.min(W, cw));
  const height = Math.round(Math.min(H, ch));
  const left = Math.round(clamp((b.x0 + b.x1) / 2 - width / 2, 0, W - width));
  const top = Math.round(clamp((b.y0 + b.y1) / 2 - height / 2, 0, H - height));
  const s = Math.sqrt(CROP_MAX_PIXELS / (width * height));
  const outW = Math.max(32, Math.floor((width * s) / 32) * 32);
  const outH = Math.max(32, Math.floor((height * s) / 32) * 32);
  return { left, top, width, height, outW, outH };
}

/** Paints the marks white on black at the source's size, with points at `radius` (a share of the short side). */
export const paintMarks = (marks: ReadonlyArray<Mark>, width: number, height: number, radius: number) =>
  withSharp('could not draw the marks', async (): Promise<Mask> => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="#000"/>${shapesSvg(markShapes(marks, width, height, radius), '#fff')}</svg>`;
    const { data, info } = await sharp(Buffer.from(svg)).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  });

/** Both masks in one: a pixel is on when it is on in either. */
export function unionMasks(a: Mask, b: Mask): Mask {
  const data = Buffer.from(a.data);
  for (let i = 0; i < data.length; i++) if (b.data[i] > data[i]) data[i] = b.data[i];
  return { ...a, data };
}

/**
 * Grows a mask by about `grow` pixels (a blur, then a low threshold), so the model has room to blend
 * and the paste covers everything the visitor marked. The two steps are two sharp pipelines on
 * purpose: inside one pipeline sharp runs threshold before blur whatever order they are called in,
 * which left a soft, smaller mask until 2026-12-06. The model then got less than the visitor
 * marked, and the paste let about a quarter of the old image show through the marked area: the
 * "ghost" of every removal.
 */
export const growMask = (m: Mask, grow: number) =>
  withSharp('could not grow the mask', async (): Promise<Mask> => {
    const soft = await sharp(m.data, raw(m)).blur(Math.max(0.3, grow)).extractChannel(0).raw().toBuffer();
    const { data, info } = await sharp(soft, raw(m)).threshold(40).extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  });

/** The crop and its mask as the model gets them: a JPEG and a black and white PNG of the same size. */
export const cutRegion = (source: Buffer, mask: Mask, crop: Crop) =>
  withSharp('could not cut out the marked area', async () => {
    const box = { left: crop.left, top: crop.top, width: crop.width, height: crop.height };
    const image = await sharp(source).extract(box).resize(crop.outW, crop.outH, { fit: 'fill' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
    const maskPng = await sharp(mask.data, raw(mask)).extract(box).resize(crop.outW, crop.outH, { fit: 'fill' }).threshold(128).png().toBuffer();
    return { imageUri: `data:image/jpeg;base64,${image.toString('base64')}`, maskUri: `data:image/png;base64,${maskPng.toString('base64')}` };
  });

/**
 * The model's answer pasted back: scaled to the crop, then laid over the source through the mask
 * with an edge softened by `feather` pixels. Outside the mask the source is untouched.
 */
export const pasteBack = (source: Buffer, edited: Buffer, mask: Mask, crop: Crop, feather: number) =>
  withSharp('could not paste the edit back', async () => {
    const box = { left: crop.left, top: crop.top, width: crop.width, height: crop.height };
    const rgb = await sharp(edited).resize(crop.width, crop.height, { fit: 'fill' }).removeAlpha().raw().toBuffer();
    const alpha = await sharp(mask.data, raw(mask)).extract(box).blur(Math.max(0.3, feather)).extractChannel(0).raw().toBuffer();
    const patch = await sharp(rgb, { raw: { width: crop.width, height: crop.height, channels: 3 } })
      .joinChannel(alpha, { raw: { width: crop.width, height: crop.height, channels: 1 } })
      .png()
      .toBuffer();
    return sharp(source)
      .composite([{ input: patch, left: crop.left, top: crop.top }])
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
  });

/** The largest side of the grid an object mask is traced on. */
const GRID = 512;

/**
 * The thing at a point, from a segmentation answer: the connected part of the mask under the point
 * (or within a few percent of it), at the source's size. Null when there is none, or when it is a
 * speck or nearly the whole image, so the caller can fall back to a circle.
 */
export const objectMask = (answer: Buffer, at: readonly [number, number], width: number, height: number) =>
  withSharp('could not read the object mask', async (): Promise<Mask | null> => {
    const scale = GRID / Math.max(width, height);
    const gw = Math.max(8, Math.round(width * scale));
    const gh = Math.max(8, Math.round(height * scale));
    const grid = await sharp(answer).flatten({ background: '#000000' }).resize(gw, gh, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
    const component = traceFrom(grid, gw, gh, Math.floor(at[0] * gw), Math.floor(at[1] * gh));
    if (!component) return null;
    const share = component.count / (gw * gh);
    if (share < 0.0005 || share > 0.9) return null;
    const { data, info } = await sharp(component.data, { raw: { width: gw, height: gh, channels: 1 } })
      .resize(width, height, { fit: 'fill' })
      .threshold(128)
      .extractChannel(0)
      .raw()
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  });

/** The 4-connected part of a grid (on at 96 and up) that holds the pixel nearest to (sx, sy), within 3% of the grid. */
export function traceFrom(grid: Buffer, gw: number, gh: number, sx: number, sy: number): { data: Buffer; count: number } | null {
  const on = (x: number, y: number) => x >= 0 && y >= 0 && x < gw && y < gh && grid[y * gw + x] >= 96;
  let seed: [number, number] | null = on(sx, sy) ? [sx, sy] : null;
  const reach = Math.max(2, Math.round(Math.max(gw, gh) * 0.03));
  for (let r = 1; !seed && r <= reach; r++) {
    for (let dy = -r; dy <= r && !seed; dy++) for (let dx = -r; dx <= r && !seed; dx++) if (on(sx + dx, sy + dy)) seed = [sx + dx, sy + dy];
  }
  if (!seed) return null;
  const data = Buffer.alloc(gw * gh);
  const stack: number[] = [seed[1] * gw + seed[0]];
  data[stack[0]] = 255;
  let count = 0;
  while (stack.length > 0) {
    const i = stack.pop()!;
    count++;
    const x = i % gw;
    const y = (i - x) / gw;
    for (const [nx, ny] of [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ]) {
      if (!on(nx, ny)) continue;
      const j = ny * gw + nx;
      if (data[j]) continue;
      data[j] = 255;
      stack.push(j);
    }
  }
  return { data, count };
}

/** Image size from its header. */
export const imageSize = (bytes: Buffer) =>
  withSharp('could not read the image', () => sharp(bytes).metadata()).pipe(
    Effect.flatMap((m) => (m.width && m.height ? Effect.succeed({ width: m.width, height: m.height }) : Effect.fail(new ImageError({ message: 'image has no size' })))),
  );

/** What a marked edit made, with what was sent, for the creation's notes and for checks. */
export type MarkedEdit = {
  /** The source with the model's answer pasted inside the mask, as JPEG. */
  image: Buffer;
  /** The model's answer for the crop, as it came back. */
  answer: Buffer;
  crop: Crop;
  /** The grown mask at the source's size. */
  mask: Mask;
  sent: { imageUri: string; maskUri: string };
  /** Points SAM 3 picked an object out for, and points that fell back to a circle. */
  segmented: number;
  fallbacks: number;
};

/**
 * A marked edit with its provider calls: each point that is about the thing under it goes to SAM 3
 * first (a circle around the point stands in when that fails), the mask grows, the crop and its
 * mask go to the mask model and its answer is pasted back. SAM 3 calls are added to `spent` as
 * they are made, so a failure after them still counts them. Null when the marks cover nothing.
 */
export const editMarkedArea = Effect.fn('editMarkedArea')(function* (args: {
  source: Buffer;
  region: Region;
  model: MaskModelId;
  prompt: string;
  spent: { usd: number };
}) {
  const { source, region } = args;
  const fal = yield* Fal;
  const { width, height } = yield* imageSize(source);
  const short = Math.min(width, height);
  const segments = segmentCalls(region);
  const points = region.marks.filter((m): m is PointMark => m.tool === 'point');
  const drawn = segments > 0 ? region.marks.filter((m) => m.tool !== 'point') : region.marks;
  let mask: Mask = yield* paintMarks(drawn, width, height, pointRadius(region.area));
  let segmented = 0;
  let fallbacks = 0;
  if (segments > 0) {
    const sent = yield* editSource(source);
    for (const p of points) {
      const picked = yield* fal.segment({ imageUri: sent.uri, x: p.at[0] * sent.width, y: p.at[1] * sent.height, object: region.object ?? '' }).pipe(
        Effect.tap(() => Effect.sync(() => (args.spent.usd += SEGMENT_MODEL.pricePerCallUsd))),
        Effect.flatMap((out) => objectMask(out.bytes, p.at, width, height)),
        Effect.catch((err) =>
          Effect.gen(function* () {
            if (isModelError(err) && err.billed) args.spent.usd += SEGMENT_MODEL.pricePerCallUsd;
            yield* Effect.logWarning('segment failed', String(err.message).slice(0, 300));
            return null;
          }),
        ),
      );
      if (picked) segmented++;
      else fallbacks++;
      mask = unionMasks(mask, picked ?? (yield* paintMarks([p], width, height, OBJECT_RADIUS)));
    }
  }

  const grown = yield* growMask(mask, GROW * short);
  const bounds = maskBounds(grown);
  if (!bounds) return null;
  const crop = planCrop(bounds, width, height);
  const cut = yield* cutRegion(source, grown, crop);
  const out = yield* fal.maskEdit({ model: args.model, prompt: args.prompt, imageUri: cut.imageUri, maskUri: cut.maskUri, width: crop.outW, height: crop.outH });
  const image = yield* pasteBack(source, out.bytes, grown, crop, FEATHER * short);
  return { image, answer: out.bytes, crop, mask: grown, sent: cut, segmented, fallbacks } satisfies MarkedEdit;
});
