import { and, inArray, lt } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from './db';
import { creations } from './db/schema';
import { seed } from './seed';

/**
 * A render still pending after this long was cut off: its process stopped, or the function hit its
 * max duration (300 s on Vercel). Renders give up on their own well before this (IMAGE_TIMEOUT_MS).
 */
export const STALE_RENDER_MS = 6 * 60_000;

const g = globalThis as unknown as { __dreamLastSweep?: number };

/**
 * Marks renders that were cut off as failed, so pages stop waiting for them and the budget stops
 * counting their estimate. Only old ones: on Vercel many instances share the database, and a new
 * one starting must not fail renders that another one is still running.
 */
export const sweepStaleRenders = Effect.fn('sweepStaleRenders')(function* (now: Date = new Date()) {
  g.__dreamLastSweep = now.getTime();
  yield* query((db) =>
    db
      .update(creations)
      .set({ status: 'failed', error: 'The server stopped during this render. Nothing was charged for it here.', costUsd: 0, finishedAt: now })
      .where(and(inArray(creations.status, ['routing', 'running']), lt(creations.createdAt, new Date(now.getTime() - STALE_RENDER_MS)))),
  );
});

/** For the routes pages poll: sweeps at most once a minute per server instance. */
export const sweepStaleRendersSometimes = (now: Date = new Date()) =>
  Effect.suspend(() => (now.getTime() - (g.__dreamLastSweep ?? 0) < 60_000 ? Effect.void : sweepStaleRenders(now)));

/** Runs once per server start: migrations (on the first query), cut-off renders, seed data. */
export const startup = Effect.gen(function* () {
  yield* sweepStaleRenders();
  yield* seed().pipe(
    Effect.tap(({ loaded }) => (loaded ? Effect.log('startup: loaded the 2026-12-04 comparison') : Effect.void)),
    Effect.catchCause((cause) => Effect.logError('startup: seed failed', cause)),
  );
});
