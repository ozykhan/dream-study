import type { NextRequest } from 'next/server';
import { clientIp } from '@/lib/access';
import { createReimagining, photosEnabled, spendFor } from '@/lib/actions';
import { checkLimits } from '@/lib/budget';
import { fail, hasAccess, json, LOCKED_MESSAGE, visitorOf } from '@/lib/http';
import { getReimagining, listReimaginings } from '@/lib/queries';
import { blockedMessage, checkPromptRules } from '@/lib/safety';
import { storeUpload } from '@/lib/uploads';

export async function GET(req: NextRequest) {
  const visitor = visitorOf(req);
  return json({ reimaginings: await listReimaginings(visitor.id) }, 200, visitor);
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
  if (prompt.length < 3) return fail(400, 'invalid', 'Add the prompt you used for it, or describe it.', visitor);
  if (prompt.length > 1000) return fail(400, 'invalid', 'Keep the prompt under 1,000 characters.', visitor);
  const rules = checkPromptRules(prompt);
  if (rules.blocked) return fail(422, 'blocked', blockedMessage(rules.reason), visitor);

  // With photo input on, the old image itself goes to the edit model.
  const fromImage = photosEnabled();
  const who = { visitorId: visitor.id, ip: clientIp(req.headers) };
  const limits = await checkLimits({ ...who, spend: spendFor('auto', fromImage), images: 1 });
  if (!limits.ok) return fail(limits.status, limits.error, limits.message, visitor);

  const stored = await storeUpload(file, 'old image');
  if (!stored.ok) return fail(stored.status, stored.error, stored.message, visitor);

  const made = await createReimagining({ originalImageId: stored.imageId, prompt, note, aspect: stored.aspect, fromImage }, who);
  if (!made.ok) return fail(made.status, made.error, made.message, visitor);
  return json({ id: made.id, reimagining: await getReimagining(made.id, visitor.id) }, 202, visitor);
}
