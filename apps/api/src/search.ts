// Web search for the chat agent, through Tavily (POST /search). The agent asks for a search in its
// JSON when a message leans on a named look it can't picture well ("in the aesthetics of Dune");
// the server runs at most one per message, reuses a recent identical query, and keeps every
// search inside its own limits. Singular's API offers no web search, so this is a separate key.

import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { Clock, Context, Effect, Layer } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';
import { startOfUtcDay } from './budget';
import { AppConfig } from './config';
import { query } from './db';
import { webSearches, type SearchHit } from './db/schema';
import { SearchError, type SearchErrorCode } from './errors';
import { withoutTraceHeaders } from './tracing';

/** Tavily's pay-as-you-go price for a basic search (1 credit at $0.008). Free-plan searches are logged at it too. */
export const SEARCH_PRICE_USD = 0.008;

/** How many results the agent reads, and how much of each. */
export const SEARCH_RESULTS = 5;
export const SNIPPET_CHARS = 600;

/** Longest query sent. */
export const QUERY_CHARS = 120;

/** A repeat of a query within this long reuses its results. */
export const SEARCH_CACHE_MS = 7 * 86_400_000;

export const SEARCH_TIMEOUT_MS = 8_000;

export type SearchAnswer = { hits: SearchHit[]; ms: number };

export const searchError = (code: SearchErrorCode, opts: { status?: number; detail?: string } = {}) =>
  new SearchError({ code, status: opts.status ?? 0, detail: opts.detail ?? '' });

/** Tavily's error answers: 432 and 433 are the plan's and the pay-as-you-go limit. */
export function classifySearch(status: number, body: string): { code: SearchErrorCode; detail: string } {
  let detail = body.slice(0, 300);
  try {
    const json = JSON.parse(body);
    const msg = json?.detail?.error ?? json?.detail ?? json?.error ?? json?.message;
    if (msg) detail = (typeof msg === 'string' ? msg : JSON.stringify(msg)).slice(0, 300);
  } catch {
    /* body is not JSON */
  }
  if (status === 401 || status === 403) return { code: 'auth', detail };
  if (status === 432 || status === 433) return { code: 'used_up', detail };
  if (status === 429) return { code: 'rate_limited', detail };
  if (status >= 500) return { code: 'upstream', detail };
  return { code: 'bad_request', detail };
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A query as sent and as cached: one line, at most QUERY_CHARS, lowercase. */
export function cleanQuery(raw: string): string {
  return squash(raw.replace(/["“”<>{}[\]]/g, ' '))
    .toLowerCase()
    .slice(0, QUERY_CHARS)
    .trim();
}

/** Only web pages, each with a title and a snippet cut to SNIPPET_CHARS. */
export function cleanHits(raw: unknown): SearchHit[] {
  if (!Array.isArray(raw)) return [];
  const out: SearchHit[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    const url = typeof r?.url === 'string' ? r.url : '';
    if (!/^https?:\/\//i.test(url)) continue;
    const snippet = squash(typeof r.content === 'string' ? r.content : '');
    if (!snippet) continue;
    const title = squash(typeof r.title === 'string' ? r.title : '') || new URL(url).hostname;
    out.push({ title: title.slice(0, 120), url, snippet: snippet.length > SNIPPET_CHARS ? `${snippet.slice(0, SNIPPET_CHARS - 3)}...` : snippet });
    if (out.length === SEARCH_RESULTS) break;
  }
  return out;
}

export class Search extends Context.Service<Search, { search(query: string): Effect.Effect<SearchAnswer, SearchError> }>()('dream-study/Search') {
  static readonly layer = Layer.effect(
    Search,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      const search = Effect.fn('Search.search')(function* (q: string) {
        const { searchBaseUrl, searchApiKey } = yield* AppConfig.pipe(Effect.orDie);
        if (!searchApiKey) return yield* searchError('no_key');
        const started = yield* Clock.currentTimeMillis;
        const { status, text } = yield* HttpClientRequest.post(`${searchBaseUrl}/search`).pipe(
          HttpClientRequest.setHeaders({ 'content-type': 'application/json', authorization: `Bearer ${searchApiKey}` }),
          HttpClientRequest.bodyJsonUnsafe({
            query: q,
            search_depth: 'basic',
            max_results: SEARCH_RESULTS,
            chunks_per_source: 2,
            include_answer: false,
            include_raw_content: false,
            include_images: false,
            safe_search: true,
          }),
          (request) => withoutTraceHeaders(client.execute(request)),
          Effect.flatMap((res) => Effect.map(res.text, (text) => ({ status: res.status, text }))),
          Effect.timeout(SEARCH_TIMEOUT_MS),
          Effect.catchTag('TimeoutError', () => Effect.fail(searchError('timeout'))),
          Effect.catchTag('HttpClientError', (err) => Effect.fail(searchError('network', { detail: err.message }))),
        );
        if (status < 200 || status >= 300) {
          const { code, detail } = classifySearch(status, text);
          return yield* searchError(code, { status, detail });
        }
        const json = yield* Effect.try({ try: () => JSON.parse(text) as { results?: unknown }, catch: () => searchError('bad_response', { status, detail: text.slice(0, 200) }) });
        const ms = (yield* Clock.currentTimeMillis) - started;
        return { hits: cleanHits(json.results), ms } satisfies SearchAnswer;
      });

      return Search.of({ search });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
}

/** Whether the agent may search for this message: a key set, and both search limits leave room for one. */
export type SearchState = 'open' | 'off' | 'used_up';

const searchesSince = (since: Date, visitorId?: string) =>
  query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(webSearches)
      .where(and(eq(webSearches.cached, false), gte(webSearches.createdAt, since), visitorId ? eq(webSearches.visitorId, visitorId) : undefined)),
  ).pipe(Effect.map(([row]) => Number(row?.n ?? 0)));

export const searchState = Effect.fn('searchState')(function* (visitorId: string) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  if (!c.searchApiKey) return 'off' satisfies SearchState;
  const now = new Date();
  const [mine, today] = yield* Effect.all([searchesSince(new Date(now.getTime() - 3_600_000), visitorId), searchesSince(startOfUtcDay(now))], {
    concurrency: 'unbounded',
  });
  return (mine < c.searchHourlyLimit && today < c.searchDailyLimit ? 'open' : 'used_up') satisfies SearchState;
});

/** What a search gave the agent: the query and the pages, or why there are none. */
export type Research = { query: string; hits: SearchHit[]; cached: boolean };

/**
 * One web search for a chat message: the cached results of the same query from the last 7 days,
 * or a new call if the limits still allow one. Every search is logged, failures too. Fails with
 * SearchError; the caller goes on without results.
 */
export const webSearch = Effect.fn('webSearch')(function* (visitorId: string, raw: string) {
  const q = cleanQuery(raw);
  if (q.length < 3) return yield* searchError('bad_request', { detail: 'empty query' });
  const log = (row: Partial<typeof webSearches.$inferInsert>) =>
    query((db) => db.insert(webSearches).values({ id: randomUUID(), visitorId, query: q, provider: 'tavily', ok: false, ...row }));

  const [hit] = yield* query((db) =>
    db
      .select({ results: webSearches.results })
      .from(webSearches)
      .where(and(eq(webSearches.query, q), eq(webSearches.ok, true), gte(webSearches.createdAt, new Date(Date.now() - SEARCH_CACHE_MS))))
      .orderBy(desc(webSearches.createdAt))
      .limit(1),
  );
  if (hit?.results && hit.results.length > 0) {
    yield* log({ ok: true, cached: true, results: hit.results });
    return { query: q, hits: hit.results, cached: true } satisfies Research;
  }

  // The limits again, right before the call: the check before the agent was a moment ago.
  if ((yield* searchState(visitorId)) !== 'open') return yield* searchError('used_up', { detail: 'search limit reached' });
  const search = yield* Search;
  const answer = yield* search.search(q).pipe(Effect.tapError((err) => log({ error: `${err.code} ${err.detail}`.slice(0, 300) }).pipe(Effect.ignore)));
  yield* log({ ok: answer.hits.length > 0, results: answer.hits, costUsd: SEARCH_PRICE_USD, ms: answer.ms, error: answer.hits.length > 0 ? null : 'no results' });
  if (answer.hits.length === 0) return yield* searchError('bad_response', { detail: 'no results' });
  return { query: q, hits: answer.hits, cached: false } satisfies Research;
});
