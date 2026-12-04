// Settings come from the environment and are read on every call, so tests can change them.

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function config() {
  return {
    singularBaseUrl: (process.env.SINGULAR_BASE_URL || 'https://api.impossi.build/v1').replace(/\/$/, ''),
    singularApiKey: process.env.SINGULAR_API_KEY || '',
    /** Codes that unlock creating. With none set, the app is browse-only. */
    accessCodes: (process.env.ACCESS_CODES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    /** Hard stop on Singular spend per UTC day, images and chat calls together. fal has its own caps below. */
    dailyCapUsd: num('DAILY_SPEND_CAP_USD', 2),
    /** Hard stop on all Singular spend by this app, ever, so it can't drain the balance. */
    totalCapUsd: num('TOTAL_SPEND_CAP_USD', 5),
    /** Images one visitor (or one IP) can start per rolling hour. */
    hourlyImageLimit: num('HOURLY_IMAGE_LIMIT', 30),
    /** Renders in flight across the whole app. */
    maxInFlight: num('MAX_IN_FLIGHT', 6),
    /** fal runs the photo edits (Singular has no image input). With no key, photo input is off. */
    falApiKey: process.env.FAL_KEY || '',
    falQueueUrl: (process.env.FAL_QUEUE_URL || 'https://queue.fal.run').replace(/\/$/, ''),
    /** Hard stops on fal spend, per UTC day and in total, kept apart from Singular's. */
    falDailyCapUsd: num('FAL_DAILY_SPEND_CAP_USD', 1),
    falTotalCapUsd: num('FAL_TOTAL_SPEND_CAP_USD', 3),
    routerModel: process.env.ROUTER_MODEL || 'anthropic/claude-haiku-5.5',
    imageTimeoutMs: num('IMAGE_TIMEOUT_MS', 180_000),
    chatTimeoutMs: num('CHAT_TIMEOUT_MS', 15_000),
    repoUrl: process.env.REPO_URL || 'https://github.com/ozykhan/dream-study',
  };
}

export type AppConfig = ReturnType<typeof config>;
