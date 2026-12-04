// Spending guardrails: a hard daily cap on Singular spend, an hourly image limit per visitor
// and per IP, and a cap on renders in flight. Unfinished renders count at their estimate.

import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { config } from './config';
import { getDb } from './db';
import { creations, llmCalls } from './db/schema';

export function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function nextUtcMidnight(now = new Date()): Date {
  return new Date(startOfUtcDay(now).getTime() + 86_400_000);
}

const PENDING = ['routing', 'running'] as const;

export async function spentTodayUsd(now = new Date()): Promise<number> {
  const db = await getDb();
  const since = startOfUtcDay(now);
  const [img] = await db
    .select({
      total: sql<number>`coalesce(sum(case when ${creations.status} in ('routing', 'running') then greatest(${creations.estimateUsd}, ${creations.costUsd}) else ${creations.costUsd} end), 0)`,
    })
    .from(creations)
    .where(and(gte(creations.createdAt, since), sql`${creations.kind} <> 'seed'`));
  const [chat] = await db
    .select({ total: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)` })
    .from(llmCalls)
    .where(gte(llmCalls.createdAt, since));
  return Number(img?.total ?? 0) + Number(chat?.total ?? 0);
}

export type Budget = { spentUsd: number; capUsd: number; leftUsd: number; resetsAt: string };

export async function budget(now = new Date()): Promise<Budget> {
  const spentUsd = await spentTodayUsd(now);
  const capUsd = config().dailyCapUsd;
  return { spentUsd, capUsd, leftUsd: Math.max(0, capUsd - spentUsd), resetsAt: nextUtcMidnight(now).toISOString() };
}

export type LimitCheck = { ok: true } | { ok: false; status: number; error: string; message: string };

/** Everything that must pass before a render starts. `estimateUsd` is the worst case for this request. */
export async function checkLimits(args: { visitorId: string; ip: string | null; estimateUsd: number; images: number }): Promise<LimitCheck> {
  const { dailyCapUsd, hourlyImageLimit, maxInFlight } = config();
  const db = await getDb();
  const now = new Date();

  const spent = await spentTodayUsd(now);
  if (spent + args.estimateUsd > dailyCapUsd) {
    return {
      ok: false,
      status: 429,
      error: 'budget',
      message: `Today's budget is used up ($${spent.toFixed(2)} of $${dailyCapUsd.toFixed(2)}). It resets at 00:00 UTC.`,
    };
  }

  const hourAgo = new Date(now.getTime() - 3_600_000);
  const who = args.ip ? or(eq(creations.visitorId, args.visitorId), eq(creations.ip, args.ip)) : eq(creations.visitorId, args.visitorId);
  const [recent] = await db
    .select({ n: sql<number>`count(*)` })
    .from(creations)
    .where(and(gte(creations.createdAt, hourAgo), who));
  if (Number(recent?.n ?? 0) + args.images > hourlyImageLimit) {
    return { ok: false, status: 429, error: 'rate_limited', message: `That's ${hourlyImageLimit} images this hour, the limit here. Try again later.` };
  }

  const tenMinutesAgo = new Date(now.getTime() - 600_000);
  const [inFlight] = await db
    .select({ n: sql<number>`count(*)` })
    .from(creations)
    .where(and(inArray(creations.status, [...PENDING]), gte(creations.createdAt, tenMinutesAgo)));
  if (Number(inFlight?.n ?? 0) + args.images > maxInFlight) {
    return { ok: false, status: 503, error: 'busy', message: 'Lots of renders are running right now. Try again in a minute.' };
  }
  return { ok: true };
}
