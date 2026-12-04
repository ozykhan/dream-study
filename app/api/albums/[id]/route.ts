import { and, eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from '@/lib/db';
import { albumItems, albums } from '@/lib/db/schema';
import { refuse } from '@/lib/errors';
import { json, readJson, visitorRoute } from '@/lib/http';
import { getAlbum } from '@/lib/queries';
import { AlbumBody, decodeBody } from '@/lib/schemas';

const noSuchAlbum = () => refuse(404, 'not_found', 'No such album.');

export const GET = visitorRoute<{ id: string }>((_req, visitor, { id }) =>
  Effect.gen(function* () {
    const album = yield* getAlbum(id, visitor.id);
    if (!album) return yield* noSuchAlbum();
    return json({ album });
  }),
);

export const PATCH = visitorRoute<{ id: string }>((req, visitor, { id }) =>
  Effect.gen(function* () {
    const body = yield* readJson(req).pipe(Effect.flatMap(decodeBody(AlbumBody)));
    const updated = yield* query((db) =>
      db
        .update(albums)
        .set({ name: body.name })
        .where(and(eq(albums.id, id), eq(albums.visitorId, visitor.id)))
        .returning({ id: albums.id }),
    );
    if (updated.length === 0) return yield* noSuchAlbum();
    return json({ ok: true });
  }),
);

export const DELETE = visitorRoute<{ id: string }>((_req, visitor, { id }) =>
  Effect.gen(function* () {
    const deleted = yield* query((db) =>
      db
        .delete(albums)
        .where(and(eq(albums.id, id), eq(albums.visitorId, visitor.id)))
        .returning({ id: albums.id }),
    );
    if (deleted.length === 0) return yield* noSuchAlbum();
    yield* query((db) => db.delete(albumItems).where(eq(albumItems.albumId, id)));
    return json({ ok: true });
  }),
);
