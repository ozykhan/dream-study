import { and, inArray, lt } from 'drizzle-orm';
import { getDb } from './db';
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
export async function sweepStaleRenders(now = new Date()): Promise<void> {
  g.__dreamLastSweep = now.getTime();
  const db = await getDb();
  await db
    .update(creations)
    .set({ status: 'failed', error: 'The server stopped during this render. Nothing was charged for it here.', costUsd: 0, finishedAt: now })
    .where(and(inArray(creations.status, ['routing', 'running']), lt(creations.createdAt, new Date(now.getTime() - STALE_RENDER_MS))));
}

/** For the routes pages poll: sweeps at most once a minute per server instance. */
export async function sweepStaleRendersSometimes(now = new Date()): Promise<void> {
  if (now.getTime() - (g.__dreamLastSweep ?? 0) < 60_000) return;
  await sweepStaleRenders(now);
}

/** Runs once per server start: migrations (inside getDb), cut-off renders, seed data. */
export async function startup(): Promise<void> {
  await sweepStaleRenders();
  try {
    const { loaded } = await seed();
    if (loaded) console.log('[startup] loaded the 2026-12-04 comparison');
  } catch (err) {
    console.error('[startup] seed failed', err);
  }
}
