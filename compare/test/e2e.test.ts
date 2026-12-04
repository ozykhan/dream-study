// Full path: HTTP server + mock Singular, with a Dream screenshot on disk.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import type { CompareConfig } from '../src/config';
import type { Run } from '../src/runs';
import { createApp } from '../src/server';
import { makePng, startMockProvider, waitFor } from './helpers';

async function setup(t: TestContext, { frontierModel = 'SET_ME', singularMode = 'b64' as const }: { frontierModel?: string; singularMode?: 'b64' | 'points' } = {}) {
  const singular = await startMockProvider(singularMode);
  const dataDir = mkdtempSync(path.join(tmpdir(), 'drd-data-'));
  const dreamDir = mkdtempSync(path.join(tmpdir(), 'drd-dream-'));
  writeFileSync(path.join(dreamDir, 'shop-sign.png'), makePng(7));
  writeFileSync(path.join(dreamDir, 'shop-sign.json'), JSON.stringify({ seconds: 14.2, style: 'Realistic', capturedAt: '2026-12-05' }));
  process.env.TEST_SINGULAR_KEY = 'sk-test';
  const config: CompareConfig = {
    host: '127.0.0.1',
    port: 0,
    dataDir,
    dreamDir,
    providerTimeoutMs: 5_000,
    providers: { singular: { baseUrl: singular.url, keyEnv: 'TEST_SINGULAR_KEY', label: 'Singular' } },
    lanes: [
      { id: 'dream', kind: 'dream-screenshot', title: 'Dream today' },
      { id: 'singular', kind: 'openai-images', provider: 'singular', title: 'Open model', model: 'flux-schnell', size: '1024x1024', pricePerImageUsd: 0.003 },
      { id: 'singular-frontier', kind: 'openai-images', provider: 'singular', title: 'Frontier model', model: frontierModel, size: '1024x1024' },
    ],
    presets: [{ id: 'shop-sign', label: 'Readable text', prompt: 'A sign that says OPEN LATE', why: 'text' }],
  };
  const { server } = createApp(config);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
    singular.close();
  });
  const api = async (p: string, opts?: RequestInit) => {
    const r = await fetch(base + p, { headers: { 'content-type': 'application/json' }, ...opts });
    return { status: r.status, body: await r.json() };
  };
  const runToEnd = async (body: Record<string, unknown>): Promise<Run> => {
    const created = await api('/api/runs', { method: 'POST', body: JSON.stringify(body) });
    assert.equal(created.status, 201);
    return waitFor(async () => {
      const r = (await api(`/api/runs/${created.body.id}`)).body as Run;
      return Object.values(r.lanes).every((l) => !['queued', 'running'].includes(l.status)) ? r : null;
    });
  };
  return { base, api, runToEnd, dataDir, singular };
}

test('a preset prompt fills the Dream and Singular columns; an unset model is skipped and flagged', async (t) => {
  const { base, runToEnd, dataDir, singular } = await setup(t);
  const run = await runToEnd({ presetId: 'shop-sign' });

  assert.equal(run.lanes.dream.status, 'done');
  assert.equal(run.lanes.dream.ms, 14200);
  assert.equal(run.lanes.singular.status, 'done');
  assert.match(run.lanes.singular.cost!, /0\.003/);
  assert.ok(existsSync(path.join(dataDir, 'images', path.basename(run.lanes.singular.image!))));
  assert.equal(run.lanes['singular-frontier'].status, 'skipped');
  assert.equal(run.lanes['singular-frontier'].configMissing, true);
  assert.equal(singular.calls.filter((c) => c.url === '/v1/images/generations').length, 1, 'no call for an unset model');
  assert.equal(singular.calls[0].body?.prompt, 'A sign that says OPEN LATE');

  const page = await fetch(base + '/');
  assert.match(await page.text(), /Dream, refreshed/);
  assert.equal((await fetch(base + run.lanes.dream.image)).status, 200);
  assert.equal((await fetch(base + run.lanes.singular.image)).status, 200);
});

test('a custom prompt says why Dream has no column, and both Singular models run', async (t) => {
  const { runToEnd, singular } = await setup(t, { frontierModel: 'gpt-image-1' });
  const run = await runToEnd({ prompt: 'a lighthouse at night' });
  assert.equal(run.lanes.dream.status, 'skipped');
  assert.match(run.lanes.dream.reason!, /no public API/);
  assert.equal(run.lanes.singular.status, 'done');
  assert.equal(run.lanes['singular-frontier'].status, 'done');
  assert.deepEqual(
    singular.calls
      .filter((c) => c.url === '/v1/images/generations')
      .map((c) => c.body?.model)
      .sort(),
    ['flux-schnell', 'gpt-image-1'],
  );
});

test('a Singular error is shown with its status instead of an endless spinner', async (t) => {
  const { runToEnd } = await setup(t, { singularMode: 'points' });
  const run = await runToEnd({ presetId: 'shop-sign' });
  assert.equal(run.lanes.singular.status, 'error');
  assert.equal(run.lanes.singular.httpStatus, 402);
});

test('runs are listed newest first, and an unknown run is a 404', async (t) => {
  const { api, runToEnd } = await setup(t);
  await runToEnd({ prompt: 'first' });
  await runToEnd({ prompt: 'second' });
  const list = (await api('/api/runs')).body as Array<{ prompt: string }>;
  assert.deepEqual(
    list.map((r) => r.prompt),
    ['second', 'first'],
  );
  assert.equal((await api('/api/runs/does-not-exist')).status, 404);
});

test('an empty prompt is turned down with a 400', async (t) => {
  const { api } = await setup(t);
  const r = await api('/api/runs', { method: 'POST', body: JSON.stringify({ prompt: '   ' }) });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /prompt is required/);
});
