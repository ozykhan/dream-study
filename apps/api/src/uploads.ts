// Photos people upload: for Reimagine (an old creation) and for Create (a photo to edit).
// Each one is re-encoded without metadata, capped at 2048 px and stored like any other image.

import { readFile } from 'node:fs/promises';
import { Effect } from 'effect';
import type { Multipart } from 'effect/http';
import { MAX_UPLOAD_BYTES } from '@dream-study/contract/api';
import { closestAspect, type AspectId } from '@dream-study/contract/aspect';
import { refuse } from './errors';
import { prepareImage, sanitizeUpload, saveImage, sniffImageType } from './images';

export { MAX_UPLOAD_BYTES };

export type StoredUpload = { imageId: string; width: number; height: number; aspect: AspectId };

/** The bytes of the first file in a multipart field, or null when there is none. */
export const readUpload = (files: ReadonlyArray<Multipart.PersistedFile> | undefined) =>
  files?.[0] ? Effect.promise(() => readFile(files[0].path)) : Effect.succeed(null);

/** Checks, cleans and stores an uploaded image, or refuses it. `what` names it in messages ("photo", "image"). */
export const storeUpload = Effect.fn('storeUpload')(function* (raw: Buffer | null, what: string = 'image') {
  if (!raw || raw.length === 0) return yield* refuse(400, 'invalid', `Pick the ${what} first.`);
  if (raw.length > MAX_UPLOAD_BYTES) return yield* refuse(413, 'too_large', `Keep the ${what} under 8 MB.`);
  if (!sniffImageType(raw)) return yield* refuse(415, 'invalid', 'Use a JPEG, PNG or WebP image.');
  const prepared = yield* sanitizeUpload(raw).pipe(
    Effect.flatMap((clean) => prepareImage(clean)),
    Effect.catchTag('ImageError', () => Effect.fail(refuse(415, 'invalid', "That file couldn't be read as an image."))),
  );
  const imageId = yield* saveImage(prepared);
  return { imageId, width: prepared.width, height: prepared.height, aspect: closestAspect(prepared.width, prepared.height) } satisfies StoredUpload;
});
