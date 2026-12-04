// Photos people upload: for Reimagine (an old creation) and for Create (a photo to edit).
// Each one is re-encoded without metadata, capped at 2048 px and stored like any other image.

import { closestAspect, type AspectId } from './aspect';
import { prepareImage, sanitizeUpload, saveImage, sniffImageType } from './images';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

export type StoredUpload =
  | { ok: true; imageId: string; width: number; height: number; aspect: AspectId }
  | { ok: false; status: number; error: string; message: string };

/** Checks, cleans and stores an uploaded image. `what` names it in messages ("photo", "image"). */
export async function storeUpload(file: FormDataEntryValue | null, what = 'image'): Promise<StoredUpload> {
  if (!(file instanceof File) || file.size === 0) return { ok: false, status: 400, error: 'invalid', message: `Pick the ${what} first.` };
  if (file.size > MAX_UPLOAD_BYTES) return { ok: false, status: 413, error: 'too_large', message: `Keep the ${what} under 8 MB.` };
  const raw = Buffer.from(await file.arrayBuffer());
  if (!sniffImageType(raw)) return { ok: false, status: 415, error: 'invalid', message: 'Use a JPEG, PNG or WebP image.' };
  try {
    const prepared = await prepareImage(await sanitizeUpload(raw));
    const imageId = await saveImage(prepared);
    return { ok: true, imageId, width: prepared.width, height: prepared.height, aspect: closestAspect(prepared.width, prepared.height) };
  } catch {
    return { ok: false, status: 415, error: 'invalid', message: "That file couldn't be read as an image." };
  }
}
