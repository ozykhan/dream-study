import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { probeEdits } from '../src/probe-edits';
import { generateImage, listModels, runWithFetch } from '../src/providers/openai-images';
import { formatUsd, Runs, sniffImageExt } from '../src/runs';
import { makePng, startMockProvider, waitFor } from './helpers';

test('images client: b64 response gives a data URL, cost headers kept', async () => {
  const mock = await startMockProvider('b64');
  try {
    const r = await runWithFetch(generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'm', prompt: 'p', size: '512x512' }));
    assert.equal(r.ok, true);
    assert.match(r.image!, /^data:image\/png;base64,/);
    assert.equal(r.headers['x-cost-usd'], '0.003');
    assert.equal(mock.calls[0].auth, 'Bearer k');
    assert.equal(mock.calls[0].body?.stream, undefined, 'never streams');
  } finally {
    mock.close();
  }
});

test('images client: url response is downloaded and inlined', async () => {
  const mock = await startMockProvider('url');
  try {
    const r = await runWithFetch(generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'm', prompt: 'p' }));
    assert.equal(r.ok, true);
    assert.match(r.image!, /^data:image\/png;base64,/);
  } finally {
    mock.close();
  }
});

test('images client: W.AI 402 surfaces the points error instead of hanging', async () => {
  const mock = await startMockProvider('points');
  try {
    const r = await runWithFetch(generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'flux2-klein-4b', prompt: 'p' }));
    assert.equal(r.ok, false);
    assert.equal(r.status, 402);
    assert.equal(r.code, 'insufficient_points');
    assert.match(r.error!, /Insufficient W.AI points/);
    assert.equal(r.headers['x-points-required'], '1.65');
  } finally {
    mock.close();
  }
});

test('images client: a provider that never answers times out cleanly', async () => {
  const mock = await startMockProvider('hang');
  try {
    const r = await runWithFetch(generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'm', prompt: 'p', timeoutMs: 300 }));
    assert.equal(r.ok, false);
    assert.equal(r.code, 'timeout');
  } finally {
    mock.close();
  }
});

test('listModels reads data[]', async () => {
  const mock = await startMockProvider('b64');
  try {
    assert.deepEqual(
      (await runWithFetch(listModels({ baseUrl: mock.url }))).map((m) => m.id),
      ['flux-schnell', 'gpt-4o-mini'],
    );
  } finally {
    mock.close();
  }
});

test('probe-edits: sends the photo as multipart and reports a missing route plainly', async () => {
  const none = await startMockProvider('b64');
  const yes = await startMockProvider('edits');
  try {
    const miss = await runWithFetch(probeEdits({ baseUrl: none.url, apiKey: 'k', model: 'bria-fibo-edit', image: makePng(2), prompt: 'new background' }));
    assert.equal(miss.ok, false);
    assert.equal(miss.status, 404);
    assert.match(miss.error!, /Unknown route/);
    const hit = await runWithFetch(probeEdits({ baseUrl: yes.url, apiKey: 'k', model: 'bria-fibo-edit', image: makePng(2), prompt: 'new background' }));
    assert.equal(hit.ok, true);
    assert.ok(hit.b64);
    const sent = yes.calls.find((c) => c.url === '/v1/images/edits');
    assert.match(String(sent?.body?.contentType), /^multipart\/form-data/);
    assert.match(String(sent?.body?.raw), /name="model"\r\n\r\nbria-fibo-edit/);
  } finally {
    none.close();
    yes.close();
  }
});

test('Dream column: a time range timed by eye is shown as text, not turned into a number', async () => {
  const dreamDir = mkdtempSync(path.join(tmpdir(), 'drd-dream-'));
  writeFileSync(path.join(dreamDir, 'hands.jpg'), makePng(4));
  writeFileSync(path.join(dreamDir, 'hands.json'), JSON.stringify({ seconds: '5-8', style: 'Realistic v4' }));
  const runs = new Runs({
    dataDir: mkdtempSync(path.join(tmpdir(), 'drd-data-')),
    dreamDir,
    providers: {},
    lanes: [{ id: 'dream', kind: 'dream-screenshot', title: 'Dream today' }],
    presets: [{ id: 'hands', label: 'Hands', prompt: 'hands playing an oud', why: 'hands' }],
  });
  const { id } = runs.create({ presetId: 'hands' });
  const lane = await waitFor(() => {
    const l = runs.get(id)?.lanes.dream;
    return l && l.status === 'done' ? l : null;
  });
  assert.equal(lane.timeText, '5-8 s');
  assert.equal(lane.ms, null);
  assert.equal(lane.image, '/dream/hands.jpg');
  assert.match(lane.model!, /Realistic v4/);
});

test('catalog prices are rounded to three significant figures', () => {
  assert.equal(formatUsd(0.0215333424), '$0.0215');
  assert.equal(formatUsd(0.06914947356), '$0.0691');
  assert.equal(formatUsd(0.003), '$0.003');
});

test('saved images are named by their real format, not the one the answer implied', () => {
  assert.equal(sniffImageExt(makePng(1)), 'png');
  assert.equal(sniffImageExt(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1])), 'jpg');
  assert.equal(sniffImageExt(Buffer.from([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50])), 'webp');
  assert.equal(sniffImageExt(Buffer.from('not an image at all')), null);
});
