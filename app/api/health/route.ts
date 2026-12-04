import { sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from '@/lib/db';
import { route } from '@/lib/http';

export const dynamic = 'force-dynamic';

export const GET = route(() =>
  query((db) => db.execute(sql`select 1`)).pipe(
    Effect.as(Response.json({ ok: true })),
    Effect.orElseSucceed(() => Response.json({ ok: false }, { status: 503 })),
  ),
);
