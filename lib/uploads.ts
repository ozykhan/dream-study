// Photos people upload: for Reimagine (an old creation) and for Create (a photo to edit).
// Each one is re-encoded without metadata, capped at 2048 px and stored like any other image.

import { Effect } from 'effect';
import { closestAspect, type AspectId } from './aspect';
import { refuse } from './errors';
import { prepareImage, sanitizeUpload, saveImage, sniffImageType } from './images';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export type StoredUpload = { imageId: string; width: number; height: number; aspect: AspectId };

/** Checks, cleans and stores an uploaded image, or refuses it. `what` names it in messages ("photo", "image"). */
export const storeUpload = Effect.fn('storeUpload')(function* (file: FormDataEntryValue | null, what: string = 'image') {
  if (!(file instanceof File) || file.size === 0) return yield* refuse(400, 'invalid', `Pick the ${what} first.`);
  if (file.size > MAX_UPLOAD_BYTES) return yield* refuse(413, 'too_large', `Keep the ${what} under 8 MB.`);
  const raw = Buffer.from(yield* Effect.promise(() => file.arrayBuffer()));
  if (!sniffImageType(raw)) return yield* refuse(415, 'invalid', 'Use a JPEG, PNG or WebP image.');
  const prepared = yield* sanitizeUpload(raw).pipe(
    Effect.flatMap((clean) => prepareImage(clean)),
    Effect.catchTag('ImageError', () => Effect.fail(refuse(415, 'invalid', "That file couldn't be read as an image."))),
  );
  const imageId = yield* saveImage(prepared);
  return { imageId, width: prepared.width, height: prepared.height, aspect: closestAspect(prepared.width, prepared.height) } satisfies StoredUpload;
});
