// The database as an Effect service. Postgres at DATABASE_URL, else an embedded PGlite (on disk,
// or in memory for tests and Vercel previews). Migrations run on the first query. A failed open is
// not kept, so the next query tries again (Railway's Postgres can still be starting).

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { type Config, Context, Effect, Layer } from 'effect';
import { DbConfig } from '../config';
import { DbError } from '../errors';
import * as schema from './schema';

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;
export type Driver = 'postgres' | 'pglite';
type Opened = { db: DB; driver: Driver; close: () => Promise<void> };

export class Db extends Context.Service<
  Db,
  {
    /** Runs one Drizzle query (or several, in the callback) and fails with DbError if it throws. */
    query<A>(f: (db: DB) => PromiseLike<A>): Effect.Effect<A, DbError>;
    /** Which database this is, opening it if needed. */
    readonly driver: Effect.Effect<Driver, DbError>;
    /** The Drizzle client itself, for tests and scripts that set up or inspect rows. */
    readonly client: Effect.Effect<DB, DbError>;
  }
>()('dream-study/Db') {
  static readonly layer = Layer.effect(
    Db,
    Effect.gen(function* () {
      let opened: Promise<Opened> | undefined;

      const connect = Effect.gen(function* () {
        const settings = yield* DbConfig.pipe(Effect.orDie);
        return yield* Effect.tryPromise({
          try: () =>
            (opened ??= open(settings).catch((err) => {
              opened = undefined;
              throw err;
            })),
          catch: (cause) => new DbError({ cause }),
        });
      });

      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          const current = opened;
          opened = undefined;
          const o = await current?.catch(() => null);
          await o?.close();
        }),
      );

      return Db.of({
        query: (f) =>
          connect.pipe(
            Effect.flatMap(({ db }) => Effect.tryPromise({ try: () => Promise.resolve(f(db)), catch: (cause) => new DbError({ cause }) })),
          ),
        driver: connect.pipe(Effect.map((o) => o.driver)),
        client: connect.pipe(Effect.map((o) => o.db)),
      });
    }),
  );
}

/** One Drizzle query through the Db service: `yield* query((db) => db.select().from(images))`. */
export const query = <A>(f: (db: DB) => PromiseLike<A>): Effect.Effect<A, DbError, Db> => Db.use((db) => db.query(f));

async function open(settings: Config.Success<typeof DbConfig>): Promise<Opened> {
  const migrationsFolder = path.join(process.cwd(), 'drizzle');
  const { databaseUrl: url, serverless } = settings;
  if (url) {
    const { default: postgres } = await import('postgres');
    const { drizzle } = await import('drizzle-orm/postgres-js');
    const { migrate } = await import('drizzle-orm/postgres-js/migrator');
    // On Vercel many short-lived instances connect over the public internet: keep few
    // connections each, let idle ones go, and encrypt unless the URL says otherwise.
    // (postgres.js lets any key given here win over the URL, so keys are left out, not undefined.)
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
  const dir = settings.pgliteDir || (serverless ? 'memory://' : path.join(process.cwd(), '.data', 'pglite'));
  const inMemory = dir === 'memory://';
  if (!inMemory) mkdirSync(dir, { recursive: true });
  const client = inMemory ? new PGlite() : new PGlite(dir);
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  return { db: db as unknown as DB, driver: 'pglite', close: () => client.close() };
}
