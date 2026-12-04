import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { getDb } from './db';
import { images } from './db/schema';

export type ImageType = 'image/jpeg' | 'image/png' | 'image/webp';

export function sniffImageType(buf: Buffer): ImageType | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export type Prepared = {
  bytes: Buffer;
  mime: ImageType;
  width: number;
  height: number;
  thumbBytes: Buffer;
  thumbMime: 'image/webp';
  croppedFrom?: string;
};

/**
 * Checks the bytes are an image, centre-crops it to `targetRatio` (width / height) when it is
 * more than 1% off, and makes a 512 px WebP thumbnail. Uncropped renders keep their bytes.
 */
export async function prepareImage(input: Buffer, targetRatio?: number | null): Promise<Prepared> {
  const type = sniffImageType(input);
  if (!type) throw new Error('not a JPEG, PNG or WebP image');
  const meta = await sharp(input).metadata();
  if (!meta.width || !meta.height) throw new Error('image has no size');
  let bytes = input;
  let mime: ImageType = type;
  let width = meta.width;
  let height = meta.height;
  let croppedFrom: string | undefined;

  if (targetRatio && Math.abs(width / height / targetRatio - 1) > 0.01) {
    const box =
      width / height > targetRatio
        ? { width: Math.round(height * targetRatio), height }
        : { width, height: Math.round(width / targetRatio) };
    croppedFrom = `${width}x${height}`;
    bytes = await sharp(input)
      .extract({ left: Math.floor((width - box.width) / 2), top: Math.floor((height - box.height) / 2), width: box.width, height: box.height })
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
    mime = 'image/jpeg';
    width = box.width;
    height = box.height;
  }

  const thumbBytes = await sharp(bytes).resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
  return { bytes, mime, width, height, thumbBytes, thumbMime: 'image/webp', croppedFrom };
}

/** Re-encodes an upload so no metadata (location, camera) is kept, capped at 2048 px. */
export async function sanitizeUpload(input: Buffer): Promise<Buffer> {
  if (!sniffImageType(input)) throw new Error('not a JPEG, PNG or WebP image');
  return sharp(input).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
}

export async function saveImage(prepared: Prepared, id: string = randomUUID()): Promise<string> {
  const db = await getDb();
  await db
    .insert(images)
    .values({
      id,
      mime: prepared.mime,
      width: prepared.width,
      height: prepared.height,
      bytes: prepared.bytes,
      thumbMime: prepared.thumbMime,
      thumbBytes: prepared.thumbBytes,
    })
    .onConflictDoNothing();
  return id;
}

export function imageUrls(imageId: string | null | undefined) {
  if (!imageId) return null;
  return { url: `/api/images/${imageId}`, thumbUrl: `/api/images/${imageId}?v=thumb` };
}

/** The bytes of a stored image, or null. */
export async function loadImageBytes(id: string): Promise<Buffer | null> {
  const db = await getDb();
  const [row] = await db.select({ bytes: images.bytes }).from(images).where(eq(images.id, id));
  return row?.bytes ?? null;
}

/**
 * A photo ready to send for an edit: at most one megapixel (fal resizes FLUX.2 inputs to that and
 * bills per megapixel), as a JPEG data URI.
 */
export async function editSourceUri(bytes: Buffer): Promise<string> {
  const meta = await sharp(bytes).metadata();
  const pixels = (meta.width ?? 1024) * (meta.height ?? 1024);
  const scale = Math.min(1, Math.sqrt(1_000_000 / pixels));
  const out = await sharp(bytes)
    .resize({ width: Math.max(1, Math.floor((meta.width ?? 1024) * scale)), height: Math.max(1, Math.floor((meta.height ?? 1024) * scale)), fit: 'inside' })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();
  return `data:image/jpeg;base64,${out.toString('base64')}`;
}

/** A small JPEG of a photo for the classifier to look at. */
export async function previewUri(bytes: Buffer): Promise<string> {
  const out = await sharp(bytes).resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  return `data:image/jpeg;base64,${out.toString('base64')}`;
}
