import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { albumItems, albums } from '@/lib/db/schema';
import { type Ctx, fail, json, readJson, visitorOf } from '@/lib/http';
import { getAlbum } from '@/lib/queries';
import { AlbumBody, firstIssue } from '@/lib/schemas';

export async function GET(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  const album = await getAlbum(id, visitor.id);
  if (!album) return fail(404, 'not_found', 'No such album.', visitor);
  return json({ album }, 200, visitor);
}

export async function PATCH(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  const body = AlbumBody.safeParse(await readJson(req));
  if (!body.success) return fail(400, 'invalid', firstIssue(body.error), visitor);
  const db = await getDb();
  const updated = await db
    .update(albums)
    .set({ name: body.data.name })
    .where(and(eq(albums.id, id), eq(albums.visitorId, visitor.id)))
    .returning({ id: albums.id });
  if (updated.length === 0) return fail(404, 'not_found', 'No such album.', visitor);
  return json({ ok: true }, 200, visitor);
}

export async function DELETE(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  const db = await getDb();
  const deleted = await db
    .delete(albums)
    .where(and(eq(albums.id, id), eq(albums.visitorId, visitor.id)))
    .returning({ id: albums.id });
  if (deleted.length === 0) return fail(404, 'not_found', 'No such album.', visitor);
  await db.delete(albumItems).where(eq(albumItems.albumId, id));
  return json({ ok: true }, 200, visitor);
}
