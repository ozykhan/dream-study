// A tiny W.AI-style coordinator: contributor nodes join with a token, pull jobs
// over an outbound long-poll (no open ports at home), get routed by capability,
// hold a lease while they work, earn credits, and get spot-checked by a second node.
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { dhash, hamming } from './imagehash.mjs';

// Rough relative compute per step at 512x512. Credits = weight x steps x megapixel factor.
const MODEL_WEIGHT = { 'sdxl-turbo': 2, 'sd-turbo': 1, sd15: 1, sdxl: 2, stub: 1 };
const MATCH_THRESHOLD = 10; // max differing dHash bits (of 64) for "same image"

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function creditsFor({ model, steps = 1, size = '512x512' }) {
  const [w, h] = String(size).split('x').map(Number);
  const mp = ((w || 512) * (h || 512)) / (512 * 512);
  return Math.max(1, Math.round((MODEL_WEIGHT[model] ?? 1) * steps * mp));
}

export class Network {
  constructor({ dataDir, leaseMs = 600_000, nodeOfflineMs = 90_000, verifyRate = 0.5, joinToken = '', jobTimeoutMs = 15 * 60_000, random = Math.random, now = Date.now }) {
    this.leaseMs = leaseMs;
    this.nodeOfflineMs = nodeOfflineMs;
    this.verifyRate = verifyRate;
    this.joinToken = joinToken;
    this.jobTimeoutMs = jobTimeoutMs;
    this.random = random;
    this.now = now;
    this.nodes = new Map(); // nodeId -> node
    this.jobs = new Map(); // jobId -> job
    this.pending = []; // jobIds waiting for a node
    this.waiters = new Set(); // long-polling nodes
    this.ledgerFile = dataDir ? path.join(dataDir, 'ledger.jsonl') : null;
    this.ledger = [];
    if (this.ledgerFile) {
      mkdirSync(dataDir, { recursive: true });
      if (existsSync(this.ledgerFile)) {
        this.ledger = readFileSync(this.ledgerFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
      }
    }
    this.timer = setInterval(() => this.sweep(), 2_000);
    this.timer.unref?.();
  }

  close() { clearInterval(this.timer); for (const w of this.waiters) w.resolve(null); }

  // ---- nodes -------------------------------------------------------------
  register({ name, chip, ramGb, models, backend, device }, presentedToken) {
    if (!this.joinToken || !safeEqual(presentedToken || '', this.joinToken)) {
      const err = new Error('bad join token'); err.status = 401; throw err;
    }
    if (!Array.isArray(models) || models.length === 0) {
      const err = new Error('node must declare at least one model'); err.status = 400; throw err;
    }
    const node = {
      id: randomUUID(), token: randomBytes(24).toString('hex'),
      name: String(name || 'node').slice(0, 40), chip: String(chip || 'unknown').slice(0, 60),
      ramGb: Number(ramGb) || null, models: models.map(String), backend: String(backend || ''), device: String(device || ''),
      joinedAt: this.now(), lastSeen: this.now(), jobsDone: 0, verifiedOk: 0, verifiedBad: 0, leasesLost: 0, busyJob: null,
    };
    this.nodes.set(node.id, node);
    return { nodeId: node.id, token: node.token };
  }

  auth(nodeId, token) {
    const node = this.nodes.get(nodeId);
    if (!node || !safeEqual(token || '', node.token)) { const err = new Error('unknown node or bad token'); err.status = 401; throw err; }
    node.lastSeen = this.now();
    return node;
  }

  isOnline(node) { return this.now() - node.lastSeen <= this.nodeOfflineMs; }

  onlineNodesFor(model, exceptNodeId) {
    return [...this.nodes.values()].filter((n) => n.id !== exceptNodeId && this.isOnline(n) && n.models.includes(model));
  }

  // ---- jobs --------------------------------------------------------------
  /** Queues a generation job. Resolves when a node returns it (or it times out). */
  submit(spec, { onVerified } = {}) {
    const job = this.#newJob({ ...spec, kind: 'primary' });
    job.onVerified = onVerified;
    const done = new Promise((resolve) => { job.resolve = resolve; });
    this.#enqueue(job);
    return { jobId: job.id, done };
  }

  #newJob(spec) {
    const job = {
      id: randomUUID(), kind: spec.kind, model: spec.model, prompt: spec.prompt, seed: spec.seed ?? 42,
      steps: spec.steps ?? 2, size: spec.size || '512x512', excludeNode: spec.excludeNode || null, parentId: spec.parentId || null,
      state: 'pending', nodeId: null, createdAt: this.now(), leaseUntil: 0, attempts: 0,
    };
    this.jobs.set(job.id, job);
    return job;
  }

  #enqueue(job) {
    job.state = 'pending'; job.nodeId = null;
    this.pending.push(job.id);
    this.#dispatch();
  }

  #eligible(job, node) {
    return node.models.includes(job.model) && job.excludeNode !== node.id && !node.busyJob;
  }

  #assign(job, node) {
    this.pending = this.pending.filter((id) => id !== job.id);
    job.state = 'leased'; job.nodeId = node.id; job.attempts += 1; job.leaseUntil = this.now() + this.leaseMs;
    node.busyJob = job.id;
    return { id: job.id, kind: job.kind, model: job.model, prompt: job.prompt, seed: job.seed, steps: job.steps, size: job.size, leaseMs: this.leaseMs };
  }

  #dispatch() {
    for (const waiter of [...this.waiters]) {
      const job = this.pending.map((id) => this.jobs.get(id)).find((j) => j && this.#eligible(j, waiter.node));
      if (!job) continue;
      this.waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve(this.#assign(job, waiter.node));
    }
  }

  /** Long-poll for the next job this node can run. Resolves null on timeout. */
  next(node, waitMs = 25_000) {
    node.lastSeen = this.now();
    const job = this.pending.map((id) => this.jobs.get(id)).find((j) => j && this.#eligible(j, node));
    if (job) return Promise.resolve(this.#assign(job, node));
    return new Promise((resolve) => {
      const waiter = { node, resolve };
      waiter.timer = setTimeout(() => { this.waiters.delete(waiter); resolve(null); }, waitMs);
      this.waiters.add(waiter);
    });
  }

  complete(node, jobId, { png, ms, device }) {
    const job = this.jobs.get(jobId);
    if (!job || job.nodeId !== node.id || job.state !== 'leased') { const err = new Error('job is not leased to this node'); err.status = 409; throw err; }
    let hash;
    try { hash = dhash(png); } catch (e) { const err = new Error(`unreadable PNG: ${e.message}`); err.status = 400; throw err; }
    node.busyJob = null; node.jobsDone += 1; node.lastSeen = this.now();
    job.state = 'done'; job.hash = hash; job.ms = ms; job.device = device;
    const credits = creditsFor(job);
    this.#record({ type: 'earn', node: node.name, nodeId: node.id, jobId, credits, model: job.model, kind: job.kind });

    if (job.kind === 'verify') {
      this.#settleVerification(job, node);
    } else {
      job.verification = this.#maybeVerify(job);
      job.resolve?.({ ok: true, jobId, nodeId: node.id, nodeName: node.name, chip: node.chip, device, ms, png, credits, verification: job.verification });
    }
    this.#dispatch();
    return { credits };
  }

  fail(node, jobId, error) {
    const job = this.jobs.get(jobId);
    if (!job || job.nodeId !== node.id) return;
    node.busyJob = null;
    job.lastError = String(error || 'failed').slice(0, 300);
    if (job.attempts < 3) this.#enqueue(job);
    else this.#finishFailed(job, job.lastError);
  }

  #finishFailed(job, error) {
    job.state = 'failed'; job.error = error;
    this.pending = this.pending.filter((id) => id !== job.id);
    if (job.kind === 'verify') {
      const parent = this.jobs.get(job.parentId);
      if (parent) this.#setVerification(parent, { status: 'skipped', reason: `verifier failed: ${error}` });
    } else job.resolve?.({ ok: false, error });
  }

  #maybeVerify(job) {
    if (this.random() >= this.verifyRate) return { status: 'not-sampled', rate: this.verifyRate };
    const others = this.onlineNodesFor(job.model, job.nodeId);
    if (others.length === 0) return { status: 'skipped', reason: 'no second node with this model online' };
    const v = this.#newJob({ kind: 'verify', model: job.model, prompt: job.prompt, seed: job.seed, steps: job.steps, size: job.size, excludeNode: job.nodeId, parentId: job.id });
    this.#enqueue(v);
    return { status: 'pending', verifyJobId: v.id };
  }

  #settleVerification(vjob, verifier) {
    const parent = this.jobs.get(vjob.parentId);
    if (!parent) return;
    const primary = this.nodes.get(parent.nodeId);
    const distance = hamming(parent.hash, vjob.hash);
    const ok = distance <= MATCH_THRESHOLD;
    if (primary) { if (ok) primary.verifiedOk += 1; else primary.verifiedBad += 1; }
    if (!ok) this.#record({ type: 'clawback', node: primary?.name, nodeId: parent.nodeId, jobId: parent.id, credits: -creditsFor(parent), reason: `re-run on ${verifier.name} differs by ${distance}/64 bits` });
    this.#setVerification(parent, { status: ok ? 'verified' : 'mismatch', distance, threshold: MATCH_THRESHOLD, verifier: verifier.name });
  }

  #setVerification(job, v) {
    job.verification = v;
    job.onVerified?.(v);
  }

  sweep() {
    const now = this.now();
    for (const job of this.jobs.values()) {
      if (job.state === 'leased' && job.leaseUntil < now) {
        const node = this.nodes.get(job.nodeId);
        if (node) { node.leasesLost += 1; if (node.busyJob === job.id) node.busyJob = null; }
        job.lastError = 'lease expired (node went quiet)';
        if (job.attempts < 3) this.#enqueue(job); else this.#finishFailed(job, job.lastError);
      } else if (job.state === 'pending' && now - job.createdAt > this.jobTimeoutMs) {
        this.#finishFailed(job, 'no contributor node with this model picked the job up in time');
      }
    }
  }

  // ---- ledger ------------------------------------------------------------
  #record(entry) {
    const e = { ts: new Date(this.now()).toISOString(), ...entry };
    this.ledger.push(e);
    if (this.ledgerFile) appendFileSync(this.ledgerFile, JSON.stringify(e) + '\n');
  }

  balances() {
    const byNode = {};
    for (const e of this.ledger) {
      const b = (byNode[e.node] ||= { node: e.node, credits: 0, jobs: 0, verifyJobs: 0, clawbacks: 0 });
      b.credits += e.credits;
      if (e.type === 'earn' && e.kind === 'verify') b.verifyJobs += 1;
      else if (e.type === 'earn') b.jobs += 1;
      if (e.type === 'clawback') b.clawbacks += 1;
    }
    return Object.values(byNode).sort((a, b) => b.credits - a.credits);
  }

  snapshot() {
    return {
      nodes: [...this.nodes.values()].map((n) => ({
        name: n.name, chip: n.chip, ramGb: n.ramGb, models: n.models, backend: n.backend, device: n.device,
        online: this.isOnline(n), busy: Boolean(n.busyJob), jobsDone: n.jobsDone,
        verifiedOk: n.verifiedOk, verifiedBad: n.verifiedBad, leasesLost: n.leasesLost,
      })),
      pending: this.pending.length,
      balances: this.balances(),
      recent: this.ledger.slice(-12).reverse(),
    };
  }
}
