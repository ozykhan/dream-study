'use client';

/**
 * Uploads pass through Vercel on their way to the backend, and Vercel caps request bodies at
 * 4.5 MB, under the 8 MB the backend allows for a photo. A photo
 * bigger than SEND_AS_IS_BYTES is re-encoded here first, as a JPEG at most 2048 px on its longest
 * side: the server makes the same JPEG of every upload anyway (sanitizeUpload in apps/api/src/images.ts).
 */
const SEND_AS_IS_BYTES = 4_000_000;
const MAX_SIDE = 2048;

export async function shrinkPhoto(file: File): Promise<Blob> {
  if (file.size <= SEND_AS_IS_BYTES) return file;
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
