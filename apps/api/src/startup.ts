import { and, eq, inArray, isNotNull, lt, ne, or, sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { refreshOldPalettes } from './boards';
import { query } from './db';
import { chatMessages, creations } from './db/schema';
import { seed } from './seed';

/**
 * A render still pending after this long was cut off: the server stopped or was replaced by a new
 * deploy. Renders give up on their own well before this (IMAGE_TIMEOUT_MS).
 */
export const STALE_RENDER_MS = 6 * 60_000;

/**
 * A chat turn still working after this long was cut off the same way. A turn ends on its own within
 * its deadline (LIVE_DEADLINE_MS, 210 s by default), and one that the server stops ends itself (chat.ts).
 */
export const STALE_TURN_MS = 5 * 60_000;

/** The reply a cut-off turn ends with. */
export const STOPPED_TURN = 'The server stopped during this message. Send it again.';

/** A chat row of a turn still working (ChatMeta's `working`). */
export const workingRow = isNotNull(sql`${chatMessages.meta} ->> 'working'`);

/**
 * Ends the working messages among `ids`, or those that started before `before`: the text says why,
 * `working` goes, and the message keeps whatever image it had started.
 */
export const endWorking = (text: string, where: { ids: string[] } | { before: Date }) =>
  query((db) =>
    db
      .update(chatMessages)
      .set({ text, action: sql`coalesce(${chatMessages.action}, 'answer')`, meta: sql`${chatMessages.meta} - 'working'` })
      .where(and(workingRow, 'ids' in where ? inArray(chatMessages.id, where.ids) : lt(chatMessages.createdAt, where.before))),
  );

const g = globalThis as unknown as { __dreamLastSweep?: number };

/**
 * Marks renders that were cut off as failed, so pages stop waiting for them and the budget stops
 * counting their estimate, and ends chat turns that were cut off. Only old ones: during a deploy the
 * old and new server share the database, and the new one starting must not fail renders that the
 * old one is still running.
 */
export const sweepStaleRenders = Effect.fn('sweepStaleRenders')(function* (now: Date = new Date()) {
  g.__dreamLastSweep = now.getTime();
  yield* query((db) =>
    db
      .update(creations)
      .set({ status: 'failed', error: 'The server stopped during this render. Nothing was charged for it here.', costUsd: 0, finishedAt: now })
      .where(
        and(
          // A Darkroom image that is running is waiting on the mesh, which keeps it through a restart; darkroom.ts polls it and gives up on its own.
          or(eq(creations.status, 'routing'), and(eq(creations.status, 'running'), ne(creations.kind, 'darkroom'))),
          lt(creations.createdAt, new Date(now.getTime() - STALE_RENDER_MS)),
        ),
      ),
  );
  yield* endWorking(STOPPED_TURN, { before: new Date(now.getTime() - STALE_TURN_MS) });
});

/** For the routes pages poll: sweeps at most once a minute per server instance. */
export const sweepStaleRendersSometimes = (now: Date = new Date()) =>
  Effect.suspend(() => (now.getTime() - (g.__dreamLastSweep ?? 0) < 60_000 ? Effect.void : sweepStaleRenders(now)));

/** Runs once per server start: migrations (on the first query), cut-off renders, old board palettes, seed data. */
export const startup = Effect.gen(function* () {
  yield* sweepStaleRenders();
  yield* refreshOldPalettes().pipe(
    Effect.tap((n) => (n > 0 ? Effect.log(`startup: worked out ${n} board palettes again`) : Effect.void)),
    Effect.catchCause((cause) => Effect.logError('startup: board palettes failed', cause)),
  );
  yield* seed().pipe(
    Effect.tap(({ loaded }) => (loaded ? Effect.log('startup: loaded the 2026-12-04 comparison') : Effect.void)),
    Effect.catchCause((cause) => Effect.logError('startup: seed failed', cause)),
  );
});
