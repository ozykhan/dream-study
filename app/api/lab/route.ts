import type { NextRequest } from 'next/server';
import { clientIp } from '@/lib/access';
import { createLabRun } from '@/lib/actions';
import { fail, hasAccess, json, LOCKED_MESSAGE, readJson, visitorOf } from '@/lib/http';
import { getLabRun, listLabRuns } from '@/lib/queries';
import { firstIssue, LabBody } from '@/lib/schemas';

export async function GET(req: NextRequest) {
  const visitor = visitorOf(req);
  return json({ runs: await listLabRuns(visitor.id) }, 200, visitor);
}

export async function POST(req: NextRequest) {
  const visitor = visitorOf(req);
  if (!hasAccess(req)) return fail(403, 'locked', LOCKED_MESSAGE, visitor);
  const body = LabBody.safeParse(await readJson(req));
  if (!body.success) return fail(400, 'invalid', firstIssue(body.error), visitor);
  const made = await createLabRun(body.data, { visitorId: visitor.id, ip: clientIp(req.headers) });
  if (!made.ok) return fail(made.status, made.error, made.message, visitor);
  return json({ id: made.id, run: await getLabRun(made.id, visitor.id) }, 202, visitor);
}
