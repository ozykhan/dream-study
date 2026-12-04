// A "run" is one prompt sent down every lane at once. Runs are JSON files under the data
// directory; a run that is still going is kept in memory so the page sees each lane finish.

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Cause, Effect } from 'effect';
import { FetchHttpClient } from 'effect/http';
import type { CompareConfig, Lane } from './config';
import { CompareError, generateImage, type ImageResult } from './providers/openai-images';

const DREAM_EXT = ['png', 'jpg', 'jpeg', 'webp'];

export type LaneStatus = 'queued' | 'running' | 'done' | 'error' | 'skipped';

export type LaneResult = {
  status: LaneStatus;
  title: string;
  subtitle: string;
  kind: string;
  startedAt?: string;
  reason?: string;
  configMissing?: boolean;
  error?: string;
  code?: string;
  image?: string;
  model?: string;
  provider?: string;
  ms?: number | null;
  timeText?: string | null;
  httpStatus?: number;
  headers?: Record<string, string>;
  usage?: Record<string, unknown> | null;
  cost?: string;
  note?: string | null;
  capturedAt?: string | null;
  appVersion?: string | null;
};

export type Run = { id: string; prompt: string; presetId: string | null; seed: number; createdAt: string; lanes: Record<string, LaneResult> };

export type RunsConfig = Pick<CompareConfig, 'dataDir' | 'dreamDir' | 'providers' | 'lanes' | 'presets'> & { providerTimeoutMs?: number };

/** A request the server turns down, with its HTTP status. */
export class HttpRefusal extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** "$0.0215" from 0.0215333424: three significant figures are plenty for a price per image. */
export function formatUsd(n: number | string): string {
  return `$${Number(Number(n).toPrecision(3))}`;
}

/** The real image format from its first bytes. A base64 answer doesn't say, so a JPEG can arrive looking like a PNG. */
export function sniffImageExt(buf: unknown): 'jpg' | 'png' | 'webp' | null {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function seedFor(prompt: string): number {
  return createHash('sha256').update(prompt).digest().readUInt32BE(0) % 1_000_000;
}

const isRunning = (l: LaneResult) => l.status === 'running' || l.status === 'queued';

export class Runs {
  readonly runsDir: string;
  readonly imagesDir: string;
  readonly live = new Map<string, Run>();

  constructor(readonly config: RunsConfig) {
    this.runsDir = path.join(config.dataDir, 'runs');
    this.imagesDir = path.join(config.dataDir, 'images');
    mkdirSync(this.runsDir, { recursive: true });
    mkdirSync(this.imagesDir, { recursive: true });
  }

  list() {
    return readdirSync(this.runsDir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(path.join(this.runsDir, f), 'utf8')) as Run)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ id, prompt, presetId, createdAt, lanes }) => ({ id, prompt, presetId, createdAt, done: Object.values(lanes).every((l) => !isRunning(l)) }));
  }

  get(id: string): Run | null {
    const live = this.live.get(id);
    if (live) return live;
    const file = path.join(this.runsDir, `${path.basename(id)}.json`);
    return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Run) : null;
  }

  #save(run: Run) {
    writeFileSync(path.join(this.runsDir, `${run.id}.json`), JSON.stringify(run, null, 2));
  }

  #saveImage(run: Run, laneId: string, dataUrl: string): string {
    const m = dataUrl.match(/^data:image\/([a-z0-9.+-]+);base64,(.*)$/i);
    if (!m) throw new Error('expected a base64 data URL');
    const buf = Buffer.from(m[2], 'base64');
    const ext = sniffImageExt(buf) || (m[1] === 'jpeg' ? 'jpg' : m[1].replace(/[^a-z0-9]/gi, ''));
    const file = `${run.id}-${laneId}.${ext}`;
    writeFileSync(path.join(this.imagesDir, file), buf);
    return `/images/${file}`;
  }

  /** Starts a run and returns it at once; the lanes fill in as they finish. */
  create({ prompt, presetId }: { prompt?: unknown; presetId?: unknown }): Run {
    const preset = presetId ? this.config.presets.find((p) => p.id === presetId) : null;
    const text = String(preset?.prompt || prompt || '')
      .trim()
      .slice(0, 1000);
    if (!text) throw new HttpRefusal(400, 'prompt is required');
    const run: Run = {
      id: `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${randomUUID().slice(0, 6)}`,
      prompt: text,
      presetId: preset?.id || null,
      seed: seedFor(text),
      createdAt: new Date().toISOString(),
      lanes: {},
    };
    for (const lane of this.config.lanes) run.lanes[lane.id] = { status: 'queued', title: lane.title, subtitle: lane.subtitle || '', kind: lane.kind };
    this.live.set(run.id, run);
    this.#save(run);
    Effect.runFork(
      Effect.forEach(this.config.lanes, (lane) => this.#runLane(run, lane), { concurrency: 'unbounded', discard: true }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#save(run);
            this.live.delete(run.id);
          }),
        ),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
    return run;
  }

  #runLane(run: Run, lane: Lane) {
    const out = run.lanes[lane.id];
    return Effect.gen({ self: this }, function* () {
      out.status = 'running';
      out.startedAt = new Date().toISOString();
      if (lane.kind === 'dream-screenshot') Object.assign(out, this.#dreamLane(run));
      else if (lane.kind === 'openai-images') Object.assign(out, yield* this.#apiLane(run, lane));
      else Object.assign(out, { status: 'skipped', reason: `unknown lane kind ${lane.kind}` });
    }).pipe(
      Effect.catchCause((cause) => Effect.sync(() => Object.assign(out, { status: 'error', error: String((Cause.squash(cause) as Error)?.message ?? cause) }))),
      Effect.ensuring(Effect.sync(() => this.#save(run))),
    );
  }

  #dreamLane(run: Run): Partial<LaneResult> {
    if (!run.presetId) return { status: 'skipped', reason: 'Dream has no public API, so this column only has screenshots for the preset prompts.' };
    const dir = this.config.dreamDir;
    const ext = DREAM_EXT.find((e) => existsSync(path.join(dir, `${run.presetId}.${e}`)));
    if (!ext) return { status: 'skipped', reason: `No screenshot yet. Save one as dream/${run.presetId}.png` };
    let meta: { style?: string; seconds?: number | string; cost?: string; note?: string; capturedAt?: string; appVersion?: string } = {};
    const metaFile = path.join(dir, `${run.presetId}.json`);
    if (existsSync(metaFile)) meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    return {
      status: 'done',
      image: `/dream/${run.presetId}.${ext}`,
      model: meta.style ? `Dream app, style "${meta.style}"` : 'Dream app',
      // seconds: a stopwatch number, or a range like "5-8" when timed by eye
      ms: typeof meta.seconds === 'number' ? Math.round(meta.seconds * 1000) : null,
      timeText: typeof meta.seconds === 'string' && meta.seconds.trim() ? `${meta.seconds.trim()} s` : null,
      cost: meta.cost || 'Dream subscription (not per image)',
      note: meta.note || null,
      capturedAt: meta.capturedAt || null,
      appVersion: meta.appVersion || null,
    };
  }

  #apiLane(run: Run, lane: Lane) {
    return Effect.gen({ self: this }, function* () {
      const provider = lane.provider ? this.config.providers[lane.provider] : undefined;
      if (!provider) return { status: 'skipped', configMissing: true, reason: `unknown provider ${lane.provider}` } satisfies Partial<LaneResult>;
      const apiKey = process.env[provider.keyEnv];
      if (!apiKey) return { status: 'skipped', configMissing: true, reason: `${provider.keyEnv} is not set in .env` } satisfies Partial<LaneResult>;
      if (!lane.model || lane.model === 'SET_ME') {
        return { status: 'skipped', configMissing: true, reason: `Pick a model id for this lane in lanes.json (npm run models ${lane.provider})` } satisfies Partial<LaneResult>;
      }
      const r = yield* generateImage({
        baseUrl: provider.baseUrl,
        apiKey,
        model: lane.model,
        prompt: run.prompt,
        size: lane.size,
        seed: lane.sendSeed ? run.seed : undefined,
        extra: lane.extra || {},
        timeoutMs: this.config.providerTimeoutMs,
      });
      const base = { model: lane.model, provider: provider.label, ms: r.ms, httpStatus: r.status, headers: r.headers };
      if (!r.ok || !r.image) return { ...base, status: 'error', error: r.error, code: r.code, cost: this.#costText(lane, r) } satisfies Partial<LaneResult>;
      const image = r.image;
      const saved = yield* Effect.try({ try: () => this.#saveImage(run, lane.id, image), catch: (err) => new CompareError({ message: String((err as Error)?.message ?? err) }) });
      return { ...base, status: 'done', image: saved, cost: this.#costText(lane, r), usage: r.usage || null } satisfies Partial<LaneResult>;
    });
  }

  #costText(lane: Lane, r: ImageResult): string {
    const pts = r.headers?.['x-points-required'];
    if (pts && !r.ok && r.headers['x-points-balance'] != null) return `needs ${pts} W.AI points (balance ${r.headers['x-points-balance']})`;
    if (pts) return `${pts} W.AI points`;
    const headerCost = Object.entries(r.headers || {}).find(([k]) => /cost|price|charge/i.test(k));
    if (headerCost) return `${headerCost[1]} (${headerCost[0]})`;
    if (r.usage?.cost != null) return `$${r.usage.cost}`;
    if (lane.pricePerImageUsd != null) return `${formatUsd(lane.pricePerImageUsd)} per image (catalog price)`;
    return lane.costUnit === 'points' ? 'W.AI points (amount not reported)' : 'not reported';
  }
}
