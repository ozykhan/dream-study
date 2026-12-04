import { inArray } from 'drizzle-orm';
import { getDb } from './db';
import { creations } from './db/schema';
import { seed } from './seed';

/** Runs once per server start: migrations (inside getDb), interrupted renders, seed data. */
export async function startup(): Promise<void> {
  const db = await getDb();
  await db
    .update(creations)
    .set({ status: 'failed', error: 'The server restarted during this render. Nothing was charged for it here.', costUsd: 0, finishedAt: new Date() })
    .where(inArray(creations.status, ['routing', 'running']));
  try {
    const { loaded } = await seed();
    if (loaded) console.log('[startup] loaded the 2026-12-04 comparison');
  } catch (err) {
    console.error('[startup] seed failed', err);
  }
}
