import type { NextRequest } from 'next/server';
import { clientIp } from '@/lib/access';
import { createCreation, photosEnabled, spendFor } from '@/lib/actions';
import { checkLimits } from '@/lib/budget';
import { fail, hasAccess, json, LOCKED_MESSAGE, readJson, visitorOf } from '@/lib/http';
import { getCreation, listMine } from '@/lib/queries';
import { blockedMessage, checkPromptRules } from '@/lib/safety';
import { CreateBody, firstIssue } from '@/lib/schemas';
import { storeUpload } from '@/lib/uploads';
import { creationView } from '@/lib/views';

export async function GET(req: NextRequest) {
  const visitor = visitorOf(req);
  const limit = Math.min(100, Math.max(1, Number(req.nextUrl.searchParams.get('limit') ?? 60) || 60));
  return json({ creations: visitor.isNew ? [] : await listMine(visitor.id, limit) }, 200, visitor);
}

/** JSON renders from a prompt; a multipart form with an `image` edits that photo (through fal). */
export async function POST(req: NextRequest) {
  const visitor = visitorOf(req);
  if (!hasAccess(req)) return fail(403, 'locked', LOCKED_MESSAGE, visitor);
  const who = { visitorId: visitor.id, ip: clientIp(req.headers) };

  let fields: unknown;
  let form: FormData | null = null;
  if ((req.headers.get('content-type') ?? '').includes('multipart/form-data')) {
    try {
      form = await req.formData();
    } catch {
      return fail(400, 'invalid', 'Send the photo and the prompt as a form.', visitor);
    }
    const field = (name: string) => {
      const v = form!.get(name);
      return typeof v === 'string' && v !== '' ? v : undefined;
    };
    fields = { prompt: field('prompt') ?? '', styleId: field('styleId'), aspect: field('aspect'), model: field('model') };
  } else {
    fields = await readJson(req);
  }
  const body = CreateBody.safeParse(fields);
  if (!body.success) return fail(400, 'invalid', firstIssue(body.error), visitor);
  let { aspect } = body.data;

  let sourceImageId: string | null = null;
  if (form) {
    if (!photosEnabled()) return fail(501, 'not_offered', 'Photo input is off on this server.', visitor);
    const rules = checkPromptRules(body.data.prompt);
    if (rules.blocked) return fail(422, 'blocked', blockedMessage(rules.reason), visitor);
    const limits = await checkLimits({ ...who, spend: spendFor(body.data.model, true), images: 1 });
    if (!limits.ok) return fail(limits.status, limits.error, limits.message, visitor);
    const stored = await storeUpload(form.get('image'), 'photo');
    if (!stored.ok) return fail(stored.status, stored.error, stored.message, visitor);
    sourceImageId = stored.imageId;
    if (!form.get('aspect')) aspect = stored.aspect;
  }

  const made = await createCreation({ prompt: body.data.prompt, styleId: body.data.styleId, aspect, choice: body.data.model, sourceImageId }, who);
  if (!made.ok) return fail(made.status, made.error, made.message, visitor);
  const c = await getCreation(made.id);
  return json({ id: made.id, creation: c ? await creationView(c, visitor.id) : null }, 202, visitor);
}
