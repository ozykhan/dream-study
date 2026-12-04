import { randomUUID } from 'node:crypto';
import { and, count, eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Api, CurrentVisitor } from '@dream-study/contract/api';
import { query } from '../db';
import { albumItems, albums } from '../db/schema';
import { refuse } from '../errors';
import { albumsWith, getAlbum, getCreation, listAlbums } from '../queries';
import { canSee } from '../views';
import { appHandlers } from './answer';

const noSuchAlbum = () => refuse(404, 'not_found', 'No such album.');

/** Refuses unless the album is the visitor's own. */
const requireOwnAlbum = (id: string, visitorId: string) =>
  query((db) =>
    db
      .select({ id: albums.id })
      .from(albums)
      .where(and(eq(albums.id, id), eq(albums.visitorId, visitorId))),
  ).pipe(Effect.flatMap(([a]) => (a ? Effect.void : Effect.fail(noSuchAlbum()))));

export const AlbumsHandlers = HttpApiBuilder.group(Api, 'albums', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('list', ({ query: q }) =>
        Effect.gen(function* () {
          const visitor = yield* CurrentVisitor;
          if (visitor.isNew) return { albums: [] };
          const list = yield* listAlbums(visitor.id);
          if (!q.creationId) return { albums: list };
          const has = new Set(yield* albumsWith(q.creationId, visitor.id));
          return { albums: list.map((a) => ({ ...a, has: has.has(a.id) })) };
        }).pipe(orDie),
      )
      .handle('create', ({ payload }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const [{ n }] = yield* query((db) => db.select({ n: count() }).from(albums).where(eq(albums.visitorId, visitor.id)));
            if (n >= 50) return yield* refuse(400, 'too_many', 'That is 50 albums, the limit here.');
            const id = randomUUID();
            const createdAt = new Date();
            yield* query((db) => db.insert(albums).values({ id, visitorId: visitor.id, name: payload.name, createdAt }));
            return { album: { id, name: payload.name, count: 0, cover: null, createdAt: createdAt.toISOString() } };
          }),
        ),
      )
      .handle('get', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const album = visitor.isNew ? null : yield* getAlbum(params.id, visitor.id);
            if (!album) return yield* noSuchAlbum();
            return { album };
          }),
        ),
      )
      .handle('rename', ({ params: { id }, payload }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const updated = yield* query((db) =>
              db
                .update(albums)
                .set({ name: payload.name })
                .where(and(eq(albums.id, id), eq(albums.visitorId, visitor.id)))
                .returning({ id: albums.id }),
            );
            if (updated.length === 0) return yield* noSuchAlbum();
            return { ok: true };
          }),
        ),
      )
      .handle('remove', ({ params: { id } }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const deleted = yield* query((db) =>
              db
                .delete(albums)
                .where(and(eq(albums.id, id), eq(albums.visitorId, visitor.id)))
                .returning({ id: albums.id }),
            );
            if (deleted.length === 0) return yield* noSuchAlbum();
            yield* query((db) => db.delete(albumItems).where(eq(albumItems.albumId, id)));
            return { ok: true };
          }),
        ),
      )
      .handle('add', ({ params: { id }, payload }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            yield* requireOwnAlbum(id, visitor.id);
            const c = yield* getCreation(payload.creationId);
            if (!c || !canSee(c, visitor.id) || c.status !== 'done') return yield* refuse(404, 'not_found', 'No such image.');
            yield* query((db) => db.insert(albumItems).values({ albumId: id, creationId: c.id }).onConflictDoNothing());
            return { ok: true };
          }),
        ),
      )
      .handle('take', ({ params: { id }, query: q }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            yield* requireOwnAlbum(id, visitor.id);
            yield* query((db) => db.delete(albumItems).where(and(eq(albumItems.albumId, id), eq(albumItems.creationId, q.creationId ?? ''))));
            return { ok: true };
          }),
        ),
      ),
  ),
);
