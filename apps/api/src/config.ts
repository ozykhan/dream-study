// Settings come from the environment through Effect's Config. `liveEnv` reads process.env on
// every lookup (Effect's own env provider reads it once), so tests can change a setting mid-run.

import { Config, ConfigProvider, Effect } from 'effect';

/** A ConfigProvider over process.env that sees changes. Empty values count as unset. */
export const liveEnv = ConfigProvider.make((path) =>
  Effect.sync(() => {
    const value = process.env[path.join('_')];
    return value === undefined || value === '' ? undefined : ConfigProvider.makeValue(value);
  }),
);

/** A number setting: unset, empty or not a finite number gives the fallback. */
const num = (name: string, fallback: number) => Config.Finite(name).pipe(Config.orElse(() => Config.succeed(fallback)));
const text = (name: string, fallback: string) => Config.String(name).pipe(Config.withDefault(fallback));
const url = (name: string, fallback: string) => text(name, fallback).pipe(Config.map((u) => u.replace(/\/$/, '')));

/** The chat agent's model when AGENT_MODEL is unset. */
export const DEFAULT_AGENT_MODEL = 'anthropic/claude-sonnet-5.5';

/**
 * How long the agent loop of one message may take when AGENT_DEADLINE_MS is unset: its agent calls
 * and the renders it waits for, together. Vercel gives up on the backend after 120 s without an
 * answer, and the rest of the message needs a few seconds.
 */
export const DEFAULT_AGENT_DEADLINE_MS = 100_000;

/**
 * The same for a live turn when LIVE_DEADLINE_MS is unset. A live turn runs after its request has
 * answered, so Vercel's limit does not bind it: this leaves time to wait out a slow queue at fal (78 s
 * on 2026-12-09) and still check the image and its fix. STALE_TURN_MS (startup.ts) stays above it.
 */
export const DEFAULT_LIVE_DEADLINE_MS = 210_000;

export const AppConfig = Config.all({
  singularBaseUrl: url('SINGULAR_BASE_URL', 'https://api.impossi.build/v1'),
  singularApiKey: text('SINGULAR_API_KEY', ''),
  /** Codes that unlock creating. With none set, the app is browse-only. */
  accessCodes: text('ACCESS_CODES', '').pipe(
    Config.map((raw) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ),
  /** Hard stop on Singular spend per UTC day: the chat calls (agent, classifier, Enhance, critic). fal has its own caps below. */
  dailyCapUsd: num('DAILY_SPEND_CAP_USD', 2),
  /** Hard stop on all Singular spend by this app, ever, so it can't drain the balance. */
  totalCapUsd: num('TOTAL_SPEND_CAP_USD', 5),
  /** Images one visitor (or one IP) can start per rolling hour. */
  hourlyImageLimit: num('HOURLY_IMAGE_LIMIT', 30),
  /** Chat messages one visitor can send per rolling hour. Each one is an agent call, even when it makes no image. */
  hourlyMessageLimit: num('HOURLY_MESSAGE_LIMIT', 60),
  /** Renders in flight across the whole app. */
  maxInFlight: num('MAX_IN_FLIGHT', 6),
  /** fal makes every image. With no key, the app is browse-only. */
  falApiKey: text('FAL_KEY', ''),
  falQueueUrl: url('FAL_QUEUE_URL', 'https://queue.fal.run'),
  /** Hard stops on fal spend (every image), per UTC day and in total, kept apart from Singular's. */
  falDailyCapUsd: num('FAL_DAILY_SPEND_CAP_USD', 1),
  falTotalCapUsd: num('FAL_TOTAL_SPEND_CAP_USD', 3),
  /** Tavily runs the chat agent's web searches. With no key, the agent never searches. */
  searchApiKey: text('TAVILY_API_KEY', ''),
  searchBaseUrl: url('TAVILY_BASE_URL', 'https://api.tavily.com'),
  /** Web searches one visitor can start per rolling hour (cached answers don't count). */
  searchHourlyLimit: num('SEARCH_HOURLY_LIMIT', 10),
  /** Web searches across the whole app per UTC day, so a month's free searches can't go in one evening. */
  searchDailyLimit: num('SEARCH_DAILY_LIMIT', 50),
  /** The mesh's coordinator (Darkroom). With no address or key, Darkroom is closed. */
  meshUrl: url('MESH_URL', ''),
  meshApiKey: text('MESH_API_KEY', ''),
  /** The mesh task Darkroom sends: `image`, or `echo` (the mesh's stand-in, for trying the loop before its image task exists; Darkroom draws a placeholder). */
  meshTask: text('MESH_TASK', 'image').pipe(Config.map((t): 'image' | 'echo' => (t === 'echo' ? 'echo' : 'image'))),
  /** A model to ask the mesh for; empty lets any machine that makes images take it. */
  meshModel: text('MESH_MODEL', ''),
  /** With MESH_TASK=echo: how long the machine pretends to work, in ms. */
  meshEchoDelayMs: num('MESH_ECHO_DELAY_MS', 20_000),
  /** Node ids (comma separated) that alone may take Darkroom's jobs, and whose results Darkroom accepts. Empty lets any node take them and accepts any good signature. */
  meshTrustedNodes: text('MESH_TRUSTED_NODES', '').pipe(
    Config.map((raw) =>
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ),
  /** How long Darkroom waits for an image before it gives up and cancels it. */
  meshTimeoutMs: num('MESH_TIMEOUT_MS', 15 * 60_000),
  /** Darkroom images one visitor (or one IP) can start per rolling hour. */
  darkroomHourlyLimit: num('DARKROOM_HOURLY_LIMIT', 6),
  /** Darkroom images waiting or developing across the whole app, so the mesh's machines aren't flooded. */
  darkroomMaxActive: num('DARKROOM_MAX_ACTIVE', 4),
  /** The small chat model: the classifier, Enhance, the critic, board reads and the eval judge. */
  routerModel: text('ROUTER_MODEL', 'anthropic/claude-haiku-5.5'),
  /**
   * The chat agent on Create, which steers each thread. Sonnet 5.5 since 2026-12-07 (Haiku 5.5 was
   * not smart enough to steer threads); about twenty times Haiku's price per call.
   * AGENT_MODEL=anthropic/claude-haiku-5.5 puts the old one back without a code change.
   */
  agentModel: text('AGENT_MODEL', DEFAULT_AGENT_MODEL),
  /** The time one message's agent loop has (DEFAULT_AGENT_DEADLINE_MS). Tests make it shorter; above 100 s a message can outlast Vercel's 120 s. */
  agentDeadlineMs: num('AGENT_DEADLINE_MS', DEFAULT_AGENT_DEADLINE_MS),
  /** The time a live turn's loop has (DEFAULT_LIVE_DEADLINE_MS). */
  liveDeadlineMs: num('LIVE_DEADLINE_MS', DEFAULT_LIVE_DEADLINE_MS),
  imageTimeoutMs: num('IMAGE_TIMEOUT_MS', 180_000),
  chatTimeoutMs: num('CHAT_TIMEOUT_MS', 15_000),
  repoUrl: text('REPO_URL', 'https://github.com/ozykhan/dream-study'),
});

export type AppConfig = Config.Success<typeof AppConfig>;

/** Where the database lives: Postgres at DATABASE_URL, else an embedded PGlite in PGLITE_DIR. */
export const DbConfig = Config.all({
  databaseUrl: text('DATABASE_URL', ''),
  pgliteDir: text('PGLITE_DIR', ''),
});

/**
 * How traces go out (tracing.ts). The endpoint, its headers and the service name are OpenTelemetry's
 * own OTEL_* variables, which Effect reads itself; Railway sets them when tracing is on for the service.
 */
export const TracingConfig = Config.all({
  /** http/protobuf (what Railway's receiver takes) or http/json (the tests' receiver). */
  protocol: Config.String('OTEL_EXPORTER_OTLP_TRACES_PROTOCOL').pipe(Config.orElse(() => text('OTEL_EXPORTER_OTLP_PROTOCOL', 'http/protobuf'))),
  /** The deployed commit, which Railway sets, so a trace says which code made it. */
  version: text('RAILWAY_GIT_COMMIT_SHA', '').pipe(Config.map((sha) => sha.slice(0, 7) || undefined)),
});

/** The frontend, where a browser that opens the backend's own URL is sent (links from before the split pointed here). */
export const WebUrl = url('WEB_URL', 'https://dream-study-vercel-proxy.vercel.app');

/** The port the HTTP server listens on: API_PORT, else PORT (Railway sets it), else 4000. */
export const ServerPort = Config.Finite('API_PORT').pipe(Config.orElse(() => num('PORT', 4000)));

/**
 * The settings, read now. Every field has a fallback, so this cannot fail; it reads through
 * `liveEnv` whatever provider the caller has, for code outside the app runtime.
 */
export const readConfig = (): AppConfig => Effect.runSync(AppConfig.parse(liveEnv).pipe(Effect.orDie));
