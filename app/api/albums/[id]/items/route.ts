import { and, eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from '@/lib/db';
import { albumItems, albums } from '@/lib/db/schema';
import { refuse } from '@/lib/errors';
import { json, readJson, visitorRoute } from '@/lib/http';
import { getCreation } from '@/lib/queries';
import { AlbumItemBody, decodeBody } from '@/lib/schemas';
import { canSee } from '@/lib/views';

/** Refuses unless the album is the visitor's own. */
const requireOwnAlbum = (id: string, visitorId: string) =>
  query((db) =>
    db
      .select({ id: albums.id })
      .from(albums)
      .where(and(eq(albums.id, id), eq(albums.visitorId, visitorId))),
  ).pipe(Effect.flatMap(([a]) => (a ? Effect.void : Effect.fail(refuse(404, 'not_found', 'No such album.')))));

export const POST = visitorRoute<{ id: string }>((req, visitor, { id }) =>
  Effect.gen(function* () {
    const body = yield* readJson(req).pipe(Effect.flatMap(decodeBody(AlbumItemBody)));
    yield* requireOwnAlbum(id, visitor.id);
    const c = yield* getCreation(body.creationId);
    if (!c || !canSee(c, visitor.id) || c.status !== 'done') return yield* refuse(404, 'not_found', 'No such image.');
    yield* query((db) => db.insert(albumItems).values({ albumId: id, creationId: c.id }).onConflictDoNothing());
    return json({ ok: true }, 201);
  }),
);

export const DELETE = visitorRoute<{ id: string }>((req, visitor, { id }) =>
  Effect.gen(function* () {
    const creationId = req.nextUrl.searchParams.get('creationId') ?? '';
    yield* requireOwnAlbum(id, visitor.id);
    yield* query((db) => db.delete(albumItems).where(and(eq(albumItems.albumId, id), eq(albumItems.creationId, creationId))));
    return json({ ok: true });
  }),
);
