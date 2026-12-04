import type { NextRequest } from 'next/server';
import { type Ctx, fail, json, visitorOf } from '@/lib/http';
import { getLabRun } from '@/lib/queries';
import { sweepStaleRendersSometimes } from '@/lib/startup';

export async function GET(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  await sweepStaleRendersSometimes();
  const run = await getLabRun(id, visitor.id);
  if (!run) return fail(404, 'not_found', 'No such Lab run.', visitor);
  return json({ run }, 200, visitor);
}
