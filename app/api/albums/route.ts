import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import type { NextRequest } from 'next/server';
import { getDb } from '@/lib/db';
import { albums } from '@/lib/db/schema';
import { fail, json, readJson, visitorOf } from '@/lib/http';
import { listAlbums } from '@/lib/queries';
import { AlbumBody, firstIssue } from '@/lib/schemas';

export async function GET(req: NextRequest) {
  const visitor = visitorOf(req);
  return json({ albums: visitor.isNew ? [] : await listAlbums(visitor.id) }, 200, visitor);
}

export async function POST(req: NextRequest) {
  const visitor = visitorOf(req);
  const body = AlbumBody.safeParse(await readJson(req));
  if (!body.success) return fail(400, 'invalid', firstIssue(body.error), visitor);
  const db = await getDb();
  const [{ n }] = await db.select({ n: count() }).from(albums).where(eq(albums.visitorId, visitor.id));
  if (n >= 50) return fail(400, 'too_many', 'That is 50 albums, the limit here.', visitor);
  const id = randomUUID();
  await db.insert(albums).values({ id, visitorId: visitor.id, name: body.data.name });
  return json({ album: { id, name: body.data.name, count: 0, cover: null } }, 201, visitor);
}
