// Spending guardrails: hard caps on spend per provider (fal for every image, Singular for the
// chat calls: agent, classifier, Enhance, critic), per UTC day and in total; an hourly image limit per visitor and per IP;
// an hourly chat message limit per visitor; and a cap on renders in flight. Unfinished renders
// count at their estimate.

import { and, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { AppConfig } from './config';
import { query } from './db';
import { chatMessages, creations, llmCalls } from './db/schema';
import { refuse } from './errors';
import type { Budget, ProviderBudget } from '@dream-study/contract/views';
import type { Provider } from '@dream-study/contract/models';

export function startOfUtcDay(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function nextUtcMidnight(now = new Date()): Date {
  return new Date(startOfUtcDay(now).getTime() + 86_400_000);
}

const PENDING = ['routing', 'running'] as const;

/** One provider's spend since `since` (all time when null). Chat calls are all Singular's, and so are the images from a prompt it made until 2026-12-04. */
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

export type { Budget, ProviderBudget };

const providerBudget = Effect.fn('providerBudget')(function* (provider: Provider, now: Date) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  const [spentUsd, totalSpentUsd] = yield* Effect.all([spentTodayUsd(now, provider), spentSinceUsd(null, provider)], { concurrency: 'unbounded' });
  const { daily: capUsd, total: totalCapUsd } = capsFor(c, provider);
  return { spentUsd, capUsd, leftUsd: Math.max(0, Math.min(capUsd - spentUsd, totalCapUsd - totalSpentUsd)), totalSpentUsd, totalCapUsd } satisfies ProviderBudget;
});

/** fal's budget (every image) at the top level and again as `photos` for older pages; Singular's (chat calls) as `messages`. */
export const budget = Effect.fn('budget')(function* (now: Date = new Date()) {
  const { falApiKey } = yield* AppConfig.pipe(Effect.orDie);
  const [images, messages] = yield* Effect.all([providerBudget('fal', now), providerBudget('singular', now)], { concurrency: 'unbounded' });
  return { ...images, resetsAt: nextUtcMidnight(now).toISOString(), photos: falApiKey ? images : null, messages } satisfies Budget;
});

/** The worst-case cost of a request, per provider. */
export type Spend = Partial<Record<Provider, number>>;

/** The spend caps alone: each provider's estimate must fit its daily and total cap. Fails with the Refusal to send back. */
export const checkSpend = Effect.fn('checkSpend')(function* (spend: Spend) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  const now = new Date();
  for (const [provider, estimate] of Object.entries(spend) as Array<[Provider, number]>) {
    if (!(estimate > 0)) continue;
    const caps = capsFor(c, provider);
    const what = provider === 'fal' ? 'image budget' : 'budget for the chat model';
    const total = yield* spentSinceUsd(null, provider);
    if (total + estimate > caps.total) {
      return yield* refuse(
        429,
        'budget',
        `This demo's total ${what} is used up ($${total.toFixed(2)} of $${caps.total.toFixed(2)}), so it can't ${provider === 'fal' ? 'make more images' : 'take more requests'}.`,
      );
    }
    const spent = yield* spentTodayUsd(now, provider);
    if (spent + estimate > caps.daily) {
      return yield* refuse(429, 'budget', `Today's ${what} is used up ($${spent.toFixed(2)} of $${caps.daily.toFixed(2)}). It resets at 00:00 UTC.`);
    }
  }
});

/** Darkroom images run on the mesh with limits of their own (darkroom.ts), so the render limits here leave them out. */
const notDarkroom = sql`${creations.kind} <> 'darkroom'`;

/** Everything that must pass before a render starts. Fails with the Refusal to send back. */
export const checkLimits = Effect.fn('checkLimits')(function* (args: { visitorId: string; ip: string | null; spend: Spend; images: number }) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  const now = new Date();
  yield* checkSpend(args.spend);

  const hourAgo = new Date(now.getTime() - 3_600_000);
  const who = args.ip ? or(eq(creations.visitorId, args.visitorId), eq(creations.ip, args.ip)) : eq(creations.visitorId, args.visitorId);
  const [recent] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(creations)
      .where(and(gte(creations.createdAt, hourAgo), who, notDarkroom)),
  );
  if (Number(recent?.n ?? 0) + args.images > c.hourlyImageLimit) {
    return yield* refuse(429, 'rate_limited', `That's ${c.hourlyImageLimit} images this hour, the limit here. Try again later.`);
  }

  const tenMinutesAgo = new Date(now.getTime() - 600_000);
  const [inFlight] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(creations)
      .where(and(inArray(creations.status, [...PENDING]), gte(creations.createdAt, tenMinutesAgo), notDarkroom)),
  );
  if (Number(inFlight?.n ?? 0) + args.images > c.maxInFlight) {
    return yield* refuse(503, 'busy', 'Lots of renders are running right now. Try again in a minute.');
  }
});

/** Chat messages a visitor sent in the last hour. Each is an agent call, so answers can't run up spend either. */
export const checkMessageLimit = Effect.fn('checkMessageLimit')(function* (visitorId: string) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  const hourAgo = new Date(Date.now() - 3_600_000);
  const [recent] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(chatMessages)
      .where(and(eq(chatMessages.visitorId, visitorId), eq(chatMessages.role, 'user'), gte(chatMessages.createdAt, hourAgo))),
  );
  if (Number(recent?.n ?? 0) + 1 > c.hourlyMessageLimit) {
    return yield* refuse(429, 'rate_limited', `That's ${c.hourlyMessageLimit} messages this hour, the limit here. Try again later.`);
  }
});
