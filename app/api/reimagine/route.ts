import type { NextRequest } from 'next/server';
import { clientIp } from '@/lib/access';
import { createReimagining, estimateFor } from '@/lib/actions';
import { ASPECTS, type AspectId } from '@/lib/aspect';
import { checkLimits } from '@/lib/budget';
import { fail, hasAccess, json, LOCKED_MESSAGE, visitorOf } from '@/lib/http';
import { prepareImage, sanitizeUpload, saveImage, sniffImageType } from '@/lib/images';
import { getReimagining, listReimaginings } from '@/lib/queries';
import { blockedMessage, checkPromptRules } from '@/lib/safety';

const MAX_UPLOAD = 8 * 1024 * 1024;

export async function GET(req: NextRequest) {
  const visitor = visitorOf(req);
  return json({ reimaginings: await listReimaginings(visitor.id) }, 200, visitor);
}

function closestAspect(width: number, height: number): AspectId {
  const r = width / height;
  return ASPECTS.reduce((best, a) => (Math.abs(Math.log(a.w / a.h / r)) < Math.abs(Math.log(best.w / best.h / r)) ? a : best)).id;
}

export async function POST(req: NextRequest) {
  const visitor = visitorOf(req);
  if (!hasAccess(req)) return fail(403, 'locked', LOCKED_MESSAGE, visitor);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail(400, 'invalid', 'Send the image and its prompt as a form.', visitor);
  }
  const file = form.get('image');
  const prompt = String(form.get('prompt') ?? '').trim();
  const note = String(form.get('note') ?? '').trim().slice(0, 200) || null;
  if (!(file instanceof File) || file.size === 0) return fail(400, 'invalid', 'Pick the old image to reimagine.', visitor);
  if (file.size > MAX_UPLOAD) return fail(413, 'too_large', 'Keep the image under 8 MB.', visitor);
  if (prompt.length < 3) return fail(400, 'invalid', 'Add the prompt you used for it, or describe it.', visitor);
  if (prompt.length > 1000) return fail(400, 'invalid', 'Keep the prompt under 1,000 characters.', visitor);
  const rules = checkPromptRules(prompt);
  if (rules.blocked) return fail(422, 'blocked', blockedMessage(rules.reason), visitor);

  const who = { visitorId: visitor.id, ip: clientIp(req.headers) };
  const limits = await checkLimits({ ...who, estimateUsd: estimateFor('auto') + 0.001, images: 1 });
  if (!limits.ok) return fail(limits.status, limits.error, limits.message, visitor);

  const raw = Buffer.from(await file.arrayBuffer());
  if (!sniffImageType(raw)) return fail(415, 'invalid', 'Use a JPEG, PNG or WebP image.', visitor);
  let originalImageId: string;
  let aspect: AspectId;
  try {
    const prepared = await prepareImage(await sanitizeUpload(raw));
    originalImageId = await saveImage(prepared);
    aspect = closestAspect(prepared.width, prepared.height);
  } catch {
    return fail(415, 'invalid', "That file couldn't be read as an image.", visitor);
  }

  const made = await createReimagining({ originalImageId, prompt, note, aspect }, who);
  if (!made.ok) return fail(made.status, made.error, made.message, visitor);
  return json({ id: made.id, reimagining: await getReimagining(made.id, visitor.id) }, 202, visitor);
}
