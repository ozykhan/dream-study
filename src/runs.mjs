// A "run" is one prompt sent down every lane at once.
import { randomUUID, createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { generateImage } from './providers/openai-images.mjs';

const DREAM_EXT = ['png', 'jpg', 'jpeg', 'webp'];

function seedFor(prompt) {
  return createHash('sha256').update(prompt).digest().readUInt32BE(0) % 1_000_000;
}

export class Runs {
  constructor(config, network) {
    this.config = config;
    this.network = network;
    this.runsDir = path.join(config.dataDir, 'runs');
    this.imagesDir = path.join(config.dataDir, 'images');
    mkdirSync(this.runsDir, { recursive: true });
    mkdirSync(this.imagesDir, { recursive: true });
    this.live = new Map();
  }

  list() {
    return readdirSync(this.runsDir).filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(path.join(this.runsDir, f), 'utf8')))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ id, prompt, presetId, createdAt, lanes }) => ({ id, prompt, presetId, createdAt, done: Object.values(lanes).every((l) => l.status !== 'running' && l.status !== 'queued') }));
  }

  get(id) {
    if (this.live.has(id)) return this.live.get(id);
    const file = path.join(this.runsDir, `${path.basename(id)}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  }

  #save(run) { writeFileSync(path.join(this.runsDir, `${run.id}.json`), JSON.stringify(run, null, 2)); }

  #saveImage(run, laneId, dataUrlOrBuf) {
    let buf = dataUrlOrBuf, ext = 'png';
    if (typeof dataUrlOrBuf === 'string') {
      const m = dataUrlOrBuf.match(/^data:image\/([a-z0-9.+-]+);base64,(.*)$/i);
      if (!m) throw new Error('expected a base64 data URL');
      ext = m[1] === 'jpeg' ? 'jpg' : m[1].replace(/[^a-z0-9]/gi, '');
      buf = Buffer.from(m[2], 'base64');
    }
    const file = `${run.id}-${laneId}.${ext}`;
    writeFileSync(path.join(this.imagesDir, file), buf);
    return `/images/${file}`;
  }

  create({ prompt, presetId }) {
    const preset = presetId ? this.config.presets.find((p) => p.id === presetId) : null;
    const text = String(preset?.prompt || prompt || '').trim().slice(0, 1000);
    if (!text) { const err = new Error('prompt is required'); err.status = 400; throw err; }
    const run = { id: `${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${randomUUID().slice(0, 6)}`, prompt: text, presetId: preset?.id || null, seed: seedFor(text), createdAt: new Date().toISOString(), lanes: {} };
    for (const lane of this.config.lanes) run.lanes[lane.id] = { status: 'queued', title: lane.title, subtitle: lane.subtitle || '', kind: lane.kind };
    this.live.set(run.id, run);
    this.#save(run);
    Promise.allSettled(this.config.lanes.map((lane) => this.#runLane(run, lane))).then(() => {
      this.#save(run);
      // Keep it live a little longer so late verification results still land.
      setTimeout(() => { this.#save(run); this.live.delete(run.id); }, 10 * 60_000).unref?.();
    });
    return run;
  }

  async #runLane(run, lane) {
    const out = run.lanes[lane.id];
    out.status = 'running';
    out.startedAt = new Date().toISOString();
    try {
      if (lane.kind === 'dream-screenshot') Object.assign(out, this.#dreamLane(run, lane));
      else if (lane.kind === 'openai-images') Object.assign(out, await this.#apiLane(run, lane));
      else if (lane.kind === 'contributor-node') Object.assign(out, await this.#nodeLane(run, lane));
      else Object.assign(out, { status: 'skipped', reason: `unknown lane kind ${lane.kind}` });
    } catch (err) {
      Object.assign(out, { status: 'error', error: String(err?.message || err) });
    }
    this.#save(run);
  }

  #dreamLane(run, lane) {
    if (!run.presetId) return { status: 'skipped', reason: 'Dream has no public API, so this column only has screenshots for the preset prompts.' };
    const dir = this.config.dreamDir;
    const ext = DREAM_EXT.find((e) => existsSync(path.join(dir, `${run.presetId}.${e}`)));
    if (!ext) return { status: 'skipped', reason: `No screenshot yet. Save one as dream/${run.presetId}.png` };
    let meta = {};
    const metaFile = path.join(dir, `${run.presetId}.json`);
    if (existsSync(metaFile)) meta = JSON.parse(readFileSync(metaFile, 'utf8'));
    return {
      status: 'done', image: `/dream/${run.presetId}.${ext}`,
      model: meta.style ? `Dream app, style "${meta.style}"` : 'Dream app',
      ms: meta.seconds != null ? Math.round(meta.seconds * 1000) : null,
      cost: meta.cost || 'Dream subscription (not per image)',
      note: meta.note || null, capturedAt: meta.capturedAt || null, appVersion: meta.appVersion || null,
    };
  }

  async #apiLane(run, lane) {
    const provider = this.config.providers[lane.provider];
    const apiKey = provider && process.env[provider.keyEnv];
    if (!provider) return { status: 'skipped', configMissing: true, reason: `unknown provider ${lane.provider}` };
    if (!apiKey) return { status: 'skipped', configMissing: true, reason: `${provider.keyEnv} is not set in .env` };
    if (!lane.model || lane.model === 'SET_ME') return { status: 'skipped', configMissing: true, reason: `Pick a model id for this lane in lanes.json (npm run models ${lane.provider})` };
    const r = await generateImage({ baseUrl: provider.baseUrl, apiKey, model: lane.model, prompt: run.prompt, size: lane.size, seed: lane.sendSeed ? run.seed : undefined, extra: lane.extra || {}, timeoutMs: this.config.providerTimeoutMs });
    const base = { model: lane.model, provider: provider.label, ms: r.ms, httpStatus: r.status, headers: r.headers };
    if (!r.ok) return { ...base, status: 'error', error: r.error, code: r.code, cost: this.#costText(lane, r) };
    return { ...base, status: 'done', image: this.#saveImage(run, lane.id, r.image), cost: this.#costText(lane, r), usage: r.usage || null };
  }

  #costText(lane, r) {
    const pts = r.headers?.['x-points-required'];
    if (pts && !r.ok && r.headers['x-points-balance'] != null) return `needs ${pts} W.AI points (balance ${r.headers['x-points-balance']})`;
    if (pts) return `${pts} W.AI points`;
    const headerCost = Object.entries(r.headers || {}).find(([k]) => /cost|price|charge/i.test(k));
    if (headerCost) return `${headerCost[1]} (${headerCost[0]})`;
    if (r.usage?.cost != null) return `$${r.usage.cost}`;
    if (lane.pricePerImageUsd != null) return `$${lane.pricePerImageUsd} per image (catalog price)`;
    return lane.costUnit === 'points' ? 'W.AI points (amount not reported)' : 'not reported';
  }

  async #nodeLane(run, lane) {
    const out = run.lanes[lane.id];
    if (this.network.onlineNodesFor(lane.model).length === 0) out.waiting = 'Waiting for a contributor node with this model to come online';
    const { done } = this.network.submit(
      { model: lane.model, prompt: run.prompt, seed: run.seed, steps: lane.steps, size: lane.size },
      { onVerified: (v) => { out.verification = v; this.#save(run); } },
    );
    const r = await done;
    delete out.waiting;
    if (!r.ok) return { status: 'error', error: r.error, model: lane.model };
    return {
      status: 'done', model: lane.model, image: this.#saveImage(run, lane.id, r.png), ms: r.ms,
      node: `${r.nodeName} (${r.chip}${r.device ? `, ${r.device}` : ''})`,
      cost: `$0 cloud cost. Node earned ${r.credits} credits`, credits: r.credits,
      verification: out.verification?.status === 'verified' || out.verification?.status === 'mismatch' ? out.verification : r.verification,
    };
  }
}
