// Spending guardrails: hard caps on spend per provider (Singular for prompts and chat calls,
// fal for photo edits), per UTC day and in total; an hourly image limit per visitor and per IP;
// and a cap on renders in flight. Unfinished renders count at their estimate.

import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { AppConfig } from './config';
import { query } from './db';
import { creations, llmCalls } from './db/schema';
import { refuse } from './errors';
import type { Provider } from './models';

export function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function nextUtcMidnight(now = new Date()): Date {
  return new Date(startOfUtcDay(now).getTime() + 86_400_000);
}

const PENDING = ['routing', 'running'] as const;

/** One provider's spend since `since` (all time when null). Chat calls are all Singular's. */
export const spentSinceUsd = Effect.fn('spentSinceUsd')(function* (since: Date | null, provider: Provider = 'singular') {
  const filters = [sql`${creations.kind} <> 'seed'`, eq(creations.provider, provider)];
  if (since) filters.push(gte(creations.createdAt, since));
  const [img] = yield* query((db) =>
    db
      .select({
        total: sql<number>`coalesce(sum(case when ${creations.status} in ('routing', 'running') then greatest(${creations.estimateUsd}, ${creations.costUsd}) else ${creations.costUsd} end), 0)`,
      })
      .from(creations)
      .where(and(...filters)),
  );
  if (provider !== 'singular') return Number(img?.total ?? 0);
  const [chat] = yield* query((db) =>
    db
      .select({ total: sql<number>`coalesce(sum(${llmCalls.costUsd}), 0)` })
      .from(llmCalls)
      .where(since ? gte(llmCalls.createdAt, since) : undefined),
  );
  return Number(img?.total ?? 0) + Number(chat?.total ?? 0);
});

export const spentTodayUsd = (now = new Date(), provider: Provider = 'singular') => spentSinceUsd(startOfUtcDay(now), provider);

function capsFor(c: AppConfig, provider: Provider): { daily: number; total: number } {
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

const providerBudget = Effect.fn('providerBudget')(function* (provider: Provider, now: Date) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  const [spentUsd, totalSpentUsd] = yield* Effect.all([spentTodayUsd(now, provider), spentSinceUsd(null, provider)], { concurrency: 'unbounded' });
  const { daily: capUsd, total: totalCapUsd } = capsFor(c, provider);
  return { spentUsd, capUsd, leftUsd: Math.max(0, Math.min(capUsd - spentUsd, totalCapUsd - totalSpentUsd)), totalSpentUsd, totalCapUsd } satisfies ProviderBudget;
});

export const budget = Effect.fn('budget')(function* (now: Date = new Date()) {
  const { falApiKey } = yield* AppConfig.pipe(Effect.orDie);
  const [singular, photos] = yield* Effect.all([providerBudget('singular', now), falApiKey ? providerBudget('fal', now) : Effect.succeed(null)], {
    concurrency: 'unbounded',
  });
  return { ...singular, resetsAt: nextUtcMidnight(now).toISOString(), photos } satisfies Budget;
});

/** The worst-case cost of a request, per provider. */
export type Spend = Partial<Record<Provider, number>>;

/** Everything that must pass before a render starts. Fails with the Refusal to send back. */
export const checkLimits = Effect.fn('checkLimits')(function* (args: { visitorId: string; ip: string | null; spend: Spend; images: number }) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  const now = new Date();

  for (const [provider, estimate] of Object.entries(args.spend) as Array<[Provider, number]>) {
    if (!(estimate > 0)) continue;
    const caps = capsFor(c, provider);
    const what = provider === 'fal' ? 'photo budget' : 'budget';
    const total = yield* spentSinceUsd(null, provider);
    if (total + estimate > caps.total) {
      return yield* refuse(
        429,
        'budget',
        `This demo's total ${what} is used up ($${total.toFixed(2)} of $${caps.total.toFixed(2)}), so it can't make more ${provider === 'fal' ? 'photo edits' : 'images'}.`,
      );
    }
    const spent = yield* spentTodayUsd(now, provider);
    if (spent + estimate > caps.daily) {
      return yield* refuse(429, 'budget', `Today's ${what} is used up ($${spent.toFixed(2)} of $${caps.daily.toFixed(2)}). It resets at 00:00 UTC.`);
    }
  }

  const hourAgo = new Date(now.getTime() - 3_600_000);
  const who = args.ip ? or(eq(creations.visitorId, args.visitorId), eq(creations.ip, args.ip)) : eq(creations.visitorId, args.visitorId);
  const [recent] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(creations)
      .where(and(gte(creations.createdAt, hourAgo), who)),
  );
  if (Number(recent?.n ?? 0) + args.images > c.hourlyImageLimit) {
    return yield* refuse(429, 'rate_limited', `That's ${c.hourlyImageLimit} images this hour, the limit here. Try again later.`);
  }

  const tenMinutesAgo = new Date(now.getTime() - 600_000);
  const [inFlight] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(creations)
      .where(and(inArray(creations.status, [...PENDING]), gte(creations.createdAt, tenMinutesAgo))),
  );
  if (Number(inFlight?.n ?? 0) + args.images > c.maxInFlight) {
    return yield* refuse(503, 'busy', 'Lots of renders are running right now. Try again in a minute.');
  }
});
