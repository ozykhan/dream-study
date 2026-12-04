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

/** Singular spend since `since` (all time when null). Unfinished renders count at their estimate. */
export async function spentSinceUsd(since: Date | null): Promise<number> {
  const db = await getDb();
  const notSeed = sql`${creations.kind} <> 'seed'`;
  const [img] = await db
    .select({
      total: sql<number>`coalesce(sum(case when ${creations.status} in ('routing', 'running') then greatest(${creations.estimateUsd}, ${creations.costUsd}) else ${creations.costUsd} end), 0)`,
    })
    .from(creations)
    .where(since ? and(gte(creations.createdAt, since), notSeed) : notSeed);
  const [chat] = await db
    .select({ total: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)` })
    .from(llmCalls)
    .where(since ? gte(llmCalls.createdAt, since) : undefined);
  return Number(img?.total ?? 0) + Number(chat?.total ?? 0);
}

export function spentTodayUsd(now = new Date()): Promise<number> {
  return spentSinceUsd(startOfUtcDay(now));
}

export type Budget = {
  spentUsd: number;
  capUsd: number;
  leftUsd: number;
  resetsAt: string;
  totalSpentUsd: number;
  totalCapUsd: number;
};

export async function budget(now = new Date()): Promise<Budget> {
  const [spentUsd, totalSpentUsd] = await Promise.all([spentTodayUsd(now), spentSinceUsd(null)]);
  const { dailyCapUsd: capUsd, totalCapUsd } = config();
  return {
    spentUsd,
    capUsd,
    // What can still be spent: the daily cap or the total cap, whichever runs out first.
    leftUsd: Math.max(0, Math.min(capUsd - spentUsd, totalCapUsd - totalSpentUsd)),
    resetsAt: nextUtcMidnight(now).toISOString(),
    totalSpentUsd,
    totalCapUsd,
  };
}

export type LimitCheck = { ok: true } | { ok: false; status: number; error: string; message: string };

/** Everything that must pass before a render starts. `estimateUsd` is the worst case for this request. */
export async function checkLimits(args: { visitorId: string; ip: string | null; estimateUsd: number; images: number }): Promise<LimitCheck> {
  const { dailyCapUsd, totalCapUsd, hourlyImageLimit, maxInFlight } = config();
  const db = await getDb();
  const now = new Date();

  const total = await spentSinceUsd(null);
  if (total + args.estimateUsd > totalCapUsd) {
    return {
      ok: false,
      status: 429,
      error: 'budget',
      message: `This demo's total budget is used up ($${total.toFixed(2)} of $${totalCapUsd.toFixed(2)}), so it can't make more images.`,
    };
  }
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
