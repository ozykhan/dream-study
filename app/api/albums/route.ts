import { randomUUID } from 'node:crypto';
import { count, eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from '@/lib/db';
import { albums } from '@/lib/db/schema';
import { refuse } from '@/lib/errors';
import { json, readJson, visitorRoute } from '@/lib/http';
import { albumsWith, listAlbums } from '@/lib/queries';
import { AlbumBody, decodeBody } from '@/lib/schemas';

export const GET = visitorRoute((req, visitor) =>
  Effect.gen(function* () {
    if (visitor.isNew) return json({ albums: [] });
    const list = yield* listAlbums(visitor.id);
    const creationId = req.nextUrl.searchParams.get('creationId');
    if (!creationId) return json({ albums: list });
    const has = new Set(yield* albumsWith(creationId, visitor.id));
    return json({ albums: list.map((a) => ({ ...a, has: has.has(a.id) })) });
  }),
);

export const POST = visitorRoute((req, visitor) =>
  Effect.gen(function* () {
    const body = yield* readJson(req).pipe(Effect.flatMap(decodeBody(AlbumBody)));
    const [{ n }] = yield* query((db) => db.select({ n: count() }).from(albums).where(eq(albums.visitorId, visitor.id)));
    if (n >= 50) return yield* refuse(400, 'too_many', 'That is 50 albums, the limit here.');
    const id = randomUUID();
    yield* query((db) => db.insert(albums).values({ id, visitorId: visitor.id, name: body.name }));
    return json({ album: { id, name: body.name, count: 0, cover: null } }, 201);
  }),
);
