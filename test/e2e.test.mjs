// Full path: HTTP server + mock Singular/W.AI + real Python worker processes (stub backend).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ROOT } from '../src/config.mjs';
import { createApp } from '../src/server.mjs';
import { dhash } from '../src/imagehash.mjs';
import { makePng, startMockProvider, waitFor } from './helpers.mjs';

function startWorker(base, name, extra = []) {
  const p = spawn('python3', ['-I', path.join(ROOT, 'worker', 'worker.py'), '--coordinator', base, '--join-token', 'join', '--name', name, '--backend', 'stub', '--model', 'sdxl-turbo', ...extra], { stdio: ['ignore', 'pipe', 'pipe'] });
  p.log = '';
  p.stdout.on('data', (d) => { p.log += d; });
  p.stderr.on('data', (d) => { p.log += d; });
  return p;
}

async function setup(t, { waiMode = 'points' } = {}) {
  const singular = await startMockProvider('b64');
  const wai = await startMockProvider(waiMode);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'drd-data-'));
  const dreamDir = mkdtempSync(path.join(tmpdir(), 'drd-dream-'));
  writeFileSync(path.join(dreamDir, 'shop-sign.png'), makePng(7));
  writeFileSync(path.join(dreamDir, 'shop-sign.json'), JSON.stringify({ seconds: 14.2, style: 'Realistic', capturedAt: '2026-12-05' }));
  process.env.TEST_SINGULAR_KEY = 'sk-test';
  process.env.TEST_WAI_KEY = 'wsk-test';
  const config = {
    host: '127.0.0.1', port: 0, dataDir, dreamDir, joinToken: 'join', verifyRate: 1, leaseMs: 60_000, nodeOfflineMs: 60_000, providerTimeoutMs: 5_000,
    providers: { singular: { baseUrl: singular.url, keyEnv: 'TEST_SINGULAR_KEY', label: 'Singular' }, wai: { baseUrl: wai.url, keyEnv: 'TEST_WAI_KEY', label: 'W.AI' } },
    lanes: [
      { id: 'dream', kind: 'dream-screenshot', title: 'Dream today' },
      { id: 'singular', kind: 'openai-images', provider: 'singular', title: 'Singular', model: 'flux-schnell', size: '1024x1024', pricePerImageUsd: 0.003 },
      { id: 'wai', kind: 'openai-images', provider: 'wai', title: 'W.AI', model: 'flux2-klein-4b', costUnit: 'points' },
      { id: 'node', kind: 'contributor-node', title: 'Node', model: 'sdxl-turbo', size: '512x512', steps: 2 },
    ],
    credits: { perUsd: 100 },
    presets: [{ id: 'shop-sign', label: 'Readable text', prompt: 'A sign that says OPEN LATE', why: 'text' }],
  };
  const { server, network } = createApp(config);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const workers = [];
  t.after(() => { for (const w of workers) w.kill('SIGKILL'); network.close(); server.closeAllConnections?.(); server.close(); singular.close(); wai.close(); });
  const api = async (p, opts) => { const r = await fetch(base + p, { headers: { 'content-type': 'application/json' }, ...opts }); return { status: r.status, body: r.status === 204 ? null : await r.json() }; };
  return { base, api, workers, dataDir };
}

test('one preset prompt fills every lane; two honest nodes verify each other', async (t) => {
  const { base, api, workers, dataDir } = await setup(t);
  workers.push(startWorker(base, 'mac-a'), startWorker(base, 'mac-b'));
  await waitFor(async () => (await api('/api/network')).body.nodes.length === 2);

  const created = await api('/api/runs', { method: 'POST', body: JSON.stringify({ presetId: 'shop-sign' }) });
  assert.equal(created.status, 201);
  const run = await waitFor(async () => {
    const r = (await api(`/api/runs/${created.body.id}`)).body;
    const settled = Object.values(r.lanes).every((l) => !['queued', 'running'].includes(l.status));
    return settled && r.lanes.node.verification?.status !== 'pending' ? r : null;
  }, { timeoutMs: 20_000 });

  assert.equal(run.lanes.dream.status, 'done');
  assert.equal(run.lanes.dream.ms, 14200);
  assert.equal(run.lanes.singular.status, 'done');
  assert.match(run.lanes.singular.cost, /0\.003/);
  assert.ok(existsSync(path.join(dataDir, 'images', path.basename(run.lanes.singular.image))));

  assert.equal(run.lanes.wai.status, 'error');
  assert.equal(run.lanes.wai.httpStatus, 402);
  assert.equal(run.lanes.wai.cost, 'needs 1.65 W.AI points (balance 0.00)');

  assert.equal(run.lanes.node.status, 'done');
  assert.match(run.lanes.node.cost, /earned 4 credits/);
  assert.equal(run.lanes.node.verification.status, 'verified', JSON.stringify(run.lanes.node.verification));

  const net = (await api('/api/network')).body;
  const total = net.balances.reduce((s, b) => s + b.credits, 0);
  assert.equal(total, 8, 'primary + verifier both earn');

  // The page and its assets are served.
  const page = await fetch(base + '/');
  assert.match(await page.text(), /Dream, refreshed/);
  assert.equal((await fetch(base + run.lanes.dream.image)).status, 200);
});

test('a node that returns the wrong image is caught and its credits are clawed back', async (t) => {
  const { base, api, workers } = await setup(t, { waiMode: 'b64' });
  workers.push(startWorker(base, 'cheater', ['--corrupt']));
  await waitFor(async () => (await api('/api/network')).body.nodes.length === 1);
  const created = await api('/api/runs', { method: 'POST', body: JSON.stringify({ prompt: 'a lighthouse at night' }) });
  // The cheater takes the primary job; then an honest node joins and is asked to re-run it.
  await waitFor(async () => (await api(`/api/runs/${created.body.id}`)).body.lanes.node.status === 'done', { timeoutMs: 15_000 });
  workers.push(startWorker(base, 'honest'));
  const run = await waitFor(async () => {
    const r = (await api(`/api/runs/${created.body.id}`)).body;
    return ['mismatch', 'verified', 'skipped'].includes(r.lanes.node.verification?.status) ? r : null;
  }, { timeoutMs: 15_000 });
  // With one node online at completion time, the check is skipped (and says why).
  assert.equal(run.lanes.node.verification.status, 'skipped');
  assert.equal(run.lanes.dream.status, 'skipped', 'custom prompts have no Dream screenshot');
  assert.equal(run.lanes.wai.status, 'done');

  // Second run: both online, so the cheater gets checked whenever it takes the primary.
  let caught = false;
  for (let i = 0; i < 6 && !caught; i++) {
    const c = await api('/api/runs', { method: 'POST', body: JSON.stringify({ prompt: `test ${i}` }) });
    const r = await waitFor(async () => {
      const x = (await api(`/api/runs/${c.body.id}`)).body;
      return ['mismatch', 'verified', 'skipped'].includes(x.lanes.node.verification?.status) ? x : null;
    }, { timeoutMs: 15_000 });
    if (r.lanes.node.verification.status === 'mismatch') caught = r.lanes.node.node.startsWith('cheater');
  }
  assert.ok(caught, 'the cheating node should be caught within a few runs');
  const net = (await api('/api/network')).body;
  assert.ok(net.balances.find((b) => b.node === 'cheater').clawbacks >= 1);
});

test('stub worker output decodes with the coordinator PNG reader', async () => {
  const out = await new Promise((resolve, reject) => {
    const p = spawn('python3', ['-I', '-c', `import sys; sys.path.insert(0, ${JSON.stringify(path.join(ROOT, 'worker'))}); import worker, base64; print(base64.b64encode(worker.StubBackend('sdxl-turbo').generate('p', 1, 2, 512, 512)).decode())`]);
    let s = ''; p.stdout.on('data', (d) => { s += d; }); p.on('close', (code) => (code ? reject(new Error('python failed')) : resolve(s.trim())));
  });
  assert.match(dhash(Buffer.from(out, 'base64')), /^[0-9a-f]{16}$/);
});
