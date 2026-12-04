import type { NextRequest } from 'next/server';
import { clientIp } from '@/lib/access';
import { createCreation } from '@/lib/actions';
import { fail, hasAccess, json, LOCKED_MESSAGE, readJson, visitorOf } from '@/lib/http';
import { getCreation, listMine } from '@/lib/queries';
import { CreateBody, firstIssue } from '@/lib/schemas';
import { creationView } from '@/lib/views';

export async function GET(req: NextRequest) {
  const visitor = visitorOf(req);
  const limit = Math.min(100, Math.max(1, Number(req.nextUrl.searchParams.get('limit') ?? 60) || 60));
  return json({ creations: visitor.isNew ? [] : await listMine(visitor.id, limit) }, 200, visitor);
}

export async function POST(req: NextRequest) {
  const visitor = visitorOf(req);
  if (!hasAccess(req)) return fail(403, 'locked', LOCKED_MESSAGE, visitor);
  const body = CreateBody.safeParse(await readJson(req));
  if (!body.success) return fail(400, 'invalid', firstIssue(body.error), visitor);
  const made = await createCreation(
    { prompt: body.data.prompt, styleId: body.data.styleId, aspect: body.data.aspect, choice: body.data.model },
    { visitorId: visitor.id, ip: clientIp(req.headers) },
  );
  if (!made.ok) return fail(made.status, made.error, made.message, visitor);
  const c = await getCreation(made.id);
  return json({ id: made.id, creation: c ? await creationView(c, visitor.id) : null }, 202, visitor);
}
