'use client';

/**
 * Uploads pass through Vercel on their way to the backend, and Vercel caps request bodies at
 * 4.5 MB, under the 8 MB the backend allows for a photo. A photo
 * bigger than SEND_AS_IS_BYTES is re-encoded here first, as a JPEG at most 2048 px on its longest
 * side: the server makes the same JPEG of every upload anyway (sanitizeUpload in apps/api/src/images.ts).
 * So is an image the server can't read (it takes JPEG, PNG and WebP) when the browser can: a
 * pasted or dropped TIFF, HEIC, AVIF or GIF.
 */
const SEND_AS_IS_BYTES = 4_000_000;
const MAX_SIDE = 2048;
const SENDABLE = new Set(['image/jpeg', 'image/png', 'image/webp']);

export async function shrinkPhoto(file: Blob): Promise<Blob> {
  if (file.size <= SEND_AS_IS_BYTES && SENDABLE.has(file.type)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    for (const quality of [0.92, 0.85, 0.75]) {
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= SEND_AS_IS_BYTES) return blob;
    }
  } catch {
    // The browser couldn't decode it: send it as it is and let the server say what's wrong.
  }
  return file;
}

/**
 * The image in a paste or a drop, or null. Office apps and some pages copy a picture of the
 * selection along with its text, and then the text is what was meant. A file copied in Finder
 * brings its name as text, and an image copied from a page can bring its address: those are
 * still the image.
 */
export function imageIn(data: DataTransfer | null, how: 'paste' | 'drop'): File | null {
  if (!data) return null;
  const file =
    [...data.files].find((f) => f.type.startsWith('image/')) ??
    [...data.items]
      .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
      .map((i) => i.getAsFile())
      .find((f) => f != null) ??
    null;
  if (!file || how === 'drop') return file;
  const text = data.getData('text/plain').trim();
  if (!text || text === file.name || text.endsWith(`/${file.name}`) || /^(https?|file):\/\/\S+$/.test(text)) return file;
  return null;
}

/** Whether a drag carries files, so the page takes the drop instead of the browser opening the file. */
export const dragsFiles = (data: DataTransfer | null) => !!data && [...data.types].includes('Files');
