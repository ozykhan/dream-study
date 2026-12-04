import type { NextRequest } from 'next/server';
import { type Ctx, fail, json, visitorOf } from '@/lib/http';
import { getReimagining } from '@/lib/queries';
import { sweepStaleRendersSometimes } from '@/lib/startup';

export async function GET(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  await sweepStaleRendersSometimes();
  const r = await getReimagining(id, visitor.id);
  if (!r) return fail(404, 'not_found', 'No such reimagining.', visitor);
  return json({ reimagining: r }, 200, visitor);
}
