import { and, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { albumItems, albums } from '@/lib/db/schema';
import { type Ctx, fail, json, readJson, visitorOf } from '@/lib/http';
import { getCreation } from '@/lib/queries';
import { AlbumItemBody, firstIssue } from '@/lib/schemas';
import { canSee } from '@/lib/views';

async function ownAlbum(id: string, visitorId: string) {
  const db = await getDb();
  const [a] = await db.select({ id: albums.id }).from(albums).where(and(eq(albums.id, id), eq(albums.visitorId, visitorId)));
  return a ?? null;
}

export async function POST(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  const body = AlbumItemBody.safeParse(await readJson(req));
  if (!body.success) return fail(400, 'invalid', firstIssue(body.error), visitor);
  if (!(await ownAlbum(id, visitor.id))) return fail(404, 'not_found', 'No such album.', visitor);
  const c = await getCreation(body.data.creationId);
  if (!c || !canSee(c, visitor.id) || c.status !== 'done') return fail(404, 'not_found', 'No such image.', visitor);
  const db = await getDb();
  await db.insert(albumItems).values({ albumId: id, creationId: c.id }).onConflictDoNothing();
  return json({ ok: true }, 201, visitor);
}

export async function DELETE(req: NextRequest, ctx: Ctx<{ id: string }>) {
  const { id } = await ctx.params;
  const visitor = visitorOf(req);
  const creationId = req.nextUrl.searchParams.get('creationId') ?? '';
  if (!(await ownAlbum(id, visitor.id))) return fail(404, 'not_found', 'No such album.', visitor);
  const db = await getDb();
  await db.delete(albumItems).where(and(eq(albumItems.albumId, id), eq(albumItems.creationId, creationId)));
  return json({ ok: true }, 200, visitor);
}
