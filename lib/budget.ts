// Spending guardrails: hard caps on spend per provider (Singular for prompts and chat calls,
// fal for photo edits), per UTC day and in total; an hourly image limit per visitor and per IP;
// and a cap on renders in flight. Unfinished renders count at their estimate.

import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { config } from './config';
import { getDb } from './db';
import { creations, llmCalls } from './db/schema';
import type { Provider } from './models';

export function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function nextUtcMidnight(now = new Date()): Date {
  return new Date(startOfUtcDay(now).getTime() + 86_400_000);
}

const PENDING = ['routing', 'running'] as const;

/** One provider's spend since `since` (all time when null). Chat calls are all Singular's. */
export async function spentSinceUsd(since: Date | null, provider: Provider = 'singular'): Promise<number> {
  const db = await getDb();
  const filters = [sql`${creations.kind} <> 'seed'`, eq(creations.provider, provider)];
  if (since) filters.push(gte(creations.createdAt, since));
  const [img] = await db
    .select({
      total: sql<number>`coalesce(sum(case when ${creations.status} in ('routing', 'running') then greatest(${creations.estimateUsd}, ${creations.costUsd}) else ${creations.costUsd} end), 0)`,
    })
    .from(creations)
    .where(and(...filters));
  if (provider !== 'singular') return Number(img?.total ?? 0);
  const [chat] = await db
    .select({ total: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)` })
    .from(llmCalls)
    .where(since ? gte(llmCalls.createdAt, since) : undefined);
  return Number(img?.total ?? 0) + Number(chat?.total ?? 0);
}

export function spentTodayUsd(now = new Date(), provider: Provider = 'singular'): Promise<number> {
  return spentSinceUsd(startOfUtcDay(now), provider);
}

function capsFor(provider: Provider): { daily: number; total: number } {
  const c = config();
  return provider === 'fal' ? { daily: c.falDailyCapUsd, total: c.falTotalCapUsd } : { daily: c.dailyCapUsd, total: c.totalCapUsd };
}

export type ProviderBudget = {
  spentUsd: number;
  capUsd: number;
  /** What can still be spent: the daily cap or the total cap, whichever runs out first. */
  leftUsd: number;
  totalSpentUsd: number;
  totalCapUsd: number;
};

/** Singular's budget at the top level; `photos` is fal's, or null when photo input is off. */
export type Budget = ProviderBudget & { resetsAt: string; photos: ProviderBudget | null };

async function providerBudget(provider: Provider, now: Date): Promise<ProviderBudget> {
  const [spentUsd, totalSpentUsd] = await Promise.all([spentTodayUsd(now, provider), spentSinceUsd(null, provider)]);
  const { daily: capUsd, total: totalCapUsd } = capsFor(provider);
  return { spentUsd, capUsd, leftUsd: Math.max(0, Math.min(capUsd - spentUsd, totalCapUsd - totalSpentUsd)), totalSpentUsd, totalCapUsd };
}

export async function budget(now = new Date()): Promise<Budget> {
  const [singular, photos] = await Promise.all([providerBudget('singular', now), config().falApiKey ? providerBudget('fal', now) : null]);
  return { ...singular, resetsAt: nextUtcMidnight(now).toISOString(), photos };
}

export type LimitCheck = { ok: true } | { ok: false; status: number; error: string; message: string };

/** The worst-case cost of a request, per provider. */
export type Spend = Partial<Record<Provider, number>>;

/** Everything that must pass before a render starts. */
export async function checkLimits(args: { visitorId: string; ip: string | null; spend: Spend; images: number }): Promise<LimitCheck> {
  const { hourlyImageLimit, maxInFlight } = config();
  const db = await getDb();
  const now = new Date();

  for (const [provider, estimate] of Object.entries(args.spend) as Array<[Provider, number]>) {
    if (!(estimate > 0)) continue;
    const caps = capsFor(provider);
    const what = provider === 'fal' ? 'photo budget' : 'budget';
    const total = await spentSinceUsd(null, provider);
    if (total + estimate > caps.total) {
      return {
        ok: false,
        status: 429,
        error: 'budget',
        message: `This demo's total ${what} is used up ($${total.toFixed(2)} of $${caps.total.toFixed(2)}), so it can't make more ${provider === 'fal' ? 'photo edits' : 'images'}.`,
      };
    }
    const spent = await spentTodayUsd(now, provider);
    if (spent + estimate > caps.daily) {
      return {
        ok: false,
        status: 429,
        error: 'budget',
        message: `Today's ${what} is used up ($${spent.toFixed(2)} of $${caps.daily.toFixed(2)}). It resets at 00:00 UTC.`,
      };
    }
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
