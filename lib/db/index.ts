import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import * as schema from './schema';

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;
type Opened = { db: DB; driver: 'postgres' | 'pglite'; close: () => Promise<void> };

// Route handlers, pages and instrumentation can load this module from different bundles,
// so the connection lives on globalThis to stay one per process.
const g = globalThis as unknown as { __dreamDb?: Promise<Opened> };

export function getDb(): Promise<DB> {
  g.__dreamDb ??= open().catch((err) => {
    g.__dreamDb = undefined;
    throw err;
  });
  return g.__dreamDb.then((o) => o.db);
}

export async function dbDriver(): Promise<Opened['driver']> {
  await getDb();
  return (await g.__dreamDb!).driver;
}

/** For tests: drop the connection so the next getDb() opens a fresh database. */
export async function closeDb(): Promise<void> {
  const current = g.__dreamDb;
  g.__dreamDb = undefined;
  if (current) await (await current).close();
}

async function open(): Promise<Opened> {
  const migrationsFolder = path.join(process.cwd(), 'drizzle');
  const url = process.env.DATABASE_URL;
  if (url) {
    const { default: postgres } = await import('postgres');
    const { drizzle } = await import('drizzle-orm/postgres-js');
    const { migrate } = await import('drizzle-orm/postgres-js/migrator');
    // On Vercel many short-lived instances connect over the public internet: keep few
    // connections each, let idle ones go, and encrypt unless the URL says otherwise.
    // (postgres.js lets any key given here win over the URL, so keys are left out, not undefined.)
    const serverless = !!process.env.VERCEL;
    const client = postgres(url, {
      max: serverless ? 3 : 10,
      ...(serverless ? { idle_timeout: 20 } : {}),
      ...(serverless && !/[?&]sslmode=/.test(url) ? { ssl: 'require' as const } : {}),
      onnotice: () => {},
    });
    const db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder });
    return { db: db as unknown as DB, driver: 'postgres', close: () => client.end() };
  }
  // No DATABASE_URL: an embedded Postgres (PGlite) on disk, or in memory for tests. Vercel's disk
  // is read-only, so a deploy there without DATABASE_URL (a preview) gets one in memory.
  const { PGlite } = await import('@electric-sql/pglite');
  const { drizzle } = await import('drizzle-orm/pglite');
  const { migrate } = await import('drizzle-orm/pglite/migrator');
  const dir = process.env.PGLITE_DIR || (process.env.VERCEL ? 'memory://' : path.join(process.cwd(), '.data', 'pglite'));
  const inMemory = dir === 'memory://';
  if (!inMemory) mkdirSync(dir, { recursive: true });
  const client = inMemory ? new PGlite() : new PGlite(dir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as DB, driver: 'pglite', close: () => client.close() };
}
