import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import sharp from 'sharp';
import { query } from './db';
import { images } from './db/schema';
import { ImageError } from './errors';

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

/** One sharp pipeline as an Effect; whatever sharp throws becomes an ImageError. */
export const withSharp = <A>(message: string, f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (cause) => new ImageError({ message, cause }) });

const notAnImage = () => new ImageError({ message: 'not a JPEG, PNG or WebP image' });

/**
 * Checks the bytes are an image, centre-crops it to `targetRatio` (width / height) when it is
 * more than 1% off, and makes a 512 px WebP thumbnail. Uncropped renders keep their bytes.
 */
export const prepareImage = Effect.fn('prepareImage')(function* (input: Buffer, targetRatio?: number | null) {
  const type = sniffImageType(input);
  if (!type) return yield* notAnImage();
  const meta = yield* withSharp('could not read the image', () => sharp(input).metadata());
  if (!meta.width || !meta.height) return yield* new ImageError({ message: 'image has no size' });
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
    bytes = yield* withSharp('could not crop the image', () =>
      sharp(input)
        .extract({ left: Math.floor((width - box.width) / 2), top: Math.floor((height - box.height) / 2), width: box.width, height: box.height })
        .jpeg({ quality: 92, mozjpeg: true })
        .toBuffer(),
    );
    mime = 'image/jpeg';
    width = box.width;
    height = box.height;
  }

  const thumbBytes = yield* withSharp('could not make the thumbnail', () =>
    sharp(bytes).resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true }).webp({ quality: 78 }).toBuffer(),
  );
  return { bytes, mime, width, height, thumbBytes, thumbMime: 'image/webp', croppedFrom } satisfies Prepared;
});

/** Re-encodes an upload so no metadata (location, camera) is kept, capped at 2048 px. */
export const sanitizeUpload = (input: Buffer) =>
  sniffImageType(input)
    ? withSharp('could not re-encode the upload', () =>
        sharp(input).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 92, mozjpeg: true }).toBuffer(),
      )
    : Effect.fail(notAnImage());

export const saveImage = Effect.fn('saveImage')(function* (prepared: Prepared, id: string = randomUUID()) {
  yield* query((db) =>
    db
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
      .onConflictDoNothing(),
  );
  return id;
});

export function imageUrls(imageId: string | null | undefined) {
  if (!imageId) return null;
  return { url: `/api/images/${imageId}`, thumbUrl: `/api/images/${imageId}?v=thumb` };
}

/** The bytes of a stored image, or null. */
export const loadImageBytes = (id: string) =>
  query((db) => db.select({ bytes: images.bytes }).from(images).where(eq(images.id, id))).pipe(Effect.map(([row]) => row?.bytes ?? null));

/** The most a cut-out is sent at: an upscale of up to 8 MP goes in at about 4 MP, so the PNG that comes back stays a few MB. */
export const CUTOUT_MAX_PIXELS = 4_200_000;

/**
 * An image ready to send to a tool, as a data URI: as it is stored (an upscale takes at most about
 * 2 MP, so the app sends no more than that), or for a cut-out of a bigger image, shrunk to 4 MP.
 */
export const toolSourceUri = (bytes: Buffer, maxPixels: number) =>
  withSharp('could not prepare the image for the tool', async () => {
    const meta = await sharp(bytes).metadata();
    const type = sniffImageType(bytes);
    const pixels = (meta.width ?? 0) * (meta.height ?? 0);
    if (type && pixels > 0 && pixels <= maxPixels) return `data:${type};base64,${bytes.toString('base64')}`;
    const scale = Math.sqrt(maxPixels / Math.max(1, pixels));
    const out = await sharp(bytes)
      .resize({ width: Math.max(1, Math.floor((meta.width ?? 1024) * scale)), height: Math.max(1, Math.floor((meta.height ?? 1024) * scale)), fit: 'inside' })
      .png()
      .toBuffer();
    return `data:image/png;base64,${out.toString('base64')}`;
  });

/** An upscale over this many bytes is stored as a JPEG at quality 90 instead of what fal sent. */
export const UPSCALE_MAX_BYTES = 3_500_000;

/** An upscale as it is stored: as fal sent it, unless that is a big file. */
export const slimUpscale = (bytes: Buffer) =>
  bytes.length <= UPSCALE_MAX_BYTES ? Effect.succeed(bytes) : withSharp('could not re-encode the upscale', () => sharp(bytes).jpeg({ quality: 90, mozjpeg: true }).toBuffer());

/**
 * A photo ready to send for an edit: at most one megapixel (fal resized FLUX.2 inputs to that and
 * billed per megapixel; FLUX 3.1 downscales past 4 MP), as a JPEG data URI.
 */
export const editSource = (bytes: Buffer) =>
  withSharp('could not prepare the photo for the edit', async () => {
    const meta = await sharp(bytes).metadata();
    const pixels = (meta.width ?? 1024) * (meta.height ?? 1024);
    const scale = Math.min(1, Math.sqrt(1_000_000 / pixels));
    const { data, info } = await sharp(bytes)
      .resize({ width: Math.max(1, Math.floor((meta.width ?? 1024) * scale)), height: Math.max(1, Math.floor((meta.height ?? 1024) * scale)), fit: 'inside' })
      // A cut-out's transparent background would turn black as a JPEG: it goes in on white.
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 90, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    return { uri: `data:image/jpeg;base64,${data.toString('base64')}`, width: info.width, height: info.height };
  });

export const editSourceUri = (bytes: Buffer) => Effect.map(editSource(bytes), (s) => s.uri);

/**
 * A small JPEG of a photo for the classifier or the agent to look at: 512 px on its longer side,
 * or `side` px for a check that has to read small lettering.
 */
export const previewUri = (bytes: Buffer, side = 512) =>
  withSharp('could not make a preview of the photo', async () => {
    const out = await sharp(bytes)
      .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: side > 512 ? 85 : 80 })
      .toBuffer();
    return `data:image/jpeg;base64,${out.toString('base64')}`;
  });
