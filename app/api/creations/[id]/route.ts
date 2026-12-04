import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { albumItems, creations, images, reimaginings } from '@/lib/db/schema';
import { type Ctx, fail, json, visitorOf } from '@/lib/http';
import { getCreation } from '@/lib/queries';
import { sweepStaleRendersSometimes } from '@/lib/startup';
import { canSee, creationView } from '@/lib/views';

export async function GET(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  await sweepStaleRendersSometimes();
  const c = await getCreation(id);
  if (!c || !canSee(c, visitor.id)) return fail(404, 'not_found', 'No such creation.', visitor);
  return json({ creation: await creationView(c, visitor.id) }, 200, visitor);
}

export async function DELETE(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  const c = await getCreation(id);
  if (!c || c.visitorId !== visitor.id || c.featured) return fail(404, 'not_found', 'No such creation.', visitor);
  if (c.status === 'routing' || c.status === 'running') return fail(409, 'busy', 'Wait for the render to finish first.', visitor);
  const db = await getDb();
  await db.delete(albumItems).where(eq(albumItems.creationId, id));
  await db.delete(reimaginings).where(and(eq(reimaginings.creationId, id), eq(reimaginings.visitorId, visitor.id)));
  await db.delete(creations).where(eq(creations.id, id));
  if (c.imageId) await db.delete(images).where(eq(images.id, c.imageId));
  return json({ ok: true }, 200, visitor);
}
