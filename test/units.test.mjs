import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateImage, listModels } from '../src/providers/openai-images.mjs';
import { probeEdits } from '../src/probe-edits.mjs';
import { dhash, hamming } from '../src/imagehash.mjs';
import { Network, creditsFor } from '../src/network.mjs';
import { makePng, startMockProvider, sleep } from './helpers.mjs';

test('images client: b64 response gives a data URL, cost headers kept', async () => {
  const mock = await startMockProvider('b64');
  try {
    const r = await generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'm', prompt: 'p', size: '512x512' });
    assert.equal(r.ok, true);
    assert.match(r.image, /^data:image\/png;base64,/);
    assert.equal(r.headers['x-cost-usd'], '0.003');
    assert.equal(mock.calls[0].auth, 'Bearer k');
    assert.equal(mock.calls[0].body.stream, undefined, 'never streams');
  } finally { mock.close(); }
});

test('images client: url response is downloaded and inlined', async () => {
  const mock = await startMockProvider('url');
  try {
    const r = await generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'm', prompt: 'p' });
    assert.equal(r.ok, true);
    assert.match(r.image, /^data:image\/png;base64,/);
  } finally { mock.close(); }
});

test('images client: W.AI 402 surfaces the points error instead of hanging', async () => {
  const mock = await startMockProvider('points');
  try {
    const r = await generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'flux2-klein-4b', prompt: 'p' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 402);
    assert.equal(r.code, 'insufficient_points');
    assert.match(r.error, /Insufficient W.AI points/);
    assert.equal(r.headers['x-points-required'], '1.65');
  } finally { mock.close(); }
});

test('images client: a provider that never answers times out cleanly', async () => {
  const mock = await startMockProvider('hang');
  try {
    const r = await generateImage({ baseUrl: mock.url, apiKey: 'k', model: 'm', prompt: 'p', timeoutMs: 300 });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'timeout');
  } finally { mock.close(); }
});

test('listModels reads data[]', async () => {
  const mock = await startMockProvider('b64');
  try { assert.deepEqual((await listModels({ baseUrl: mock.url })).map((m) => m.id), ['flux-schnell', 'gpt-4o-mini']); } finally { mock.close(); }
});

test('dhash: identical images match, different images do not', () => {
  const a = dhash(makePng(1)), b = dhash(makePng(1)), c = dhash(makePng(4));
  assert.equal(hamming(a, b), 0);
  assert.ok(hamming(a, c) > 10, `expected a large distance, got ${hamming(a, c)}`);
});

test('credits scale with model, steps and size', () => {
  assert.equal(creditsFor({ model: 'sdxl-turbo', steps: 2, size: '512x512' }), 4);
  assert.equal(creditsFor({ model: 'sdxl-turbo', steps: 2, size: '1024x1024' }), 16);
  assert.equal(creditsFor({ model: 'sd-turbo', steps: 1, size: '512x512' }), 1);
});

function net(opts = {}) { return new Network({ joinToken: 'join', verifyRate: 1, random: () => 0, ...opts }); }

test('network: wrong join token is refused', () => {
  const n = net();
  assert.throws(() => n.register({ name: 'x', models: ['sd-turbo'] }, 'nope'), /bad join token/);
  n.close();
});

test('network: jobs route only to nodes that serve the model', async () => {
  const n = net({ verifyRate: 0 });
  const mac = n.auth(...Object.values(n.register({ name: 'mac', models: ['sd-turbo'] }, 'join')));
  const gpu = n.auth(...Object.values(n.register({ name: 'gpu', models: ['sdxl-turbo'] }, 'join')));
  const { done } = n.submit({ model: 'sdxl-turbo', prompt: 'p', steps: 2 });
  assert.equal(await n.next(mac, 50), null, 'mac cannot serve sdxl-turbo');
  const job = await n.next(gpu, 50);
  assert.equal(job.model, 'sdxl-turbo');
  n.complete(gpu, job.id, { png: makePng(2), ms: 10 });
  const r = await done;
  assert.equal(r.ok, true);
  assert.equal(r.nodeName, 'gpu');
  assert.equal(n.balances()[0].credits, 4);
  n.close();
});

test('network: an expired lease puts the job back for another node', async () => {
  let now = 1_000;
  const n = net({ verifyRate: 0, leaseMs: 100, nodeOfflineMs: 1e9, now: () => now });
  const a = n.auth(...Object.values(n.register({ name: 'a', models: ['sd-turbo'] }, 'join')));
  const b = n.auth(...Object.values(n.register({ name: 'b', models: ['sd-turbo'] }, 'join')));
  const { done } = n.submit({ model: 'sd-turbo', prompt: 'p' });
  const first = await n.next(a, 50);
  now += 500; n.sweep();
  const again = await n.next(b, 50);
  assert.equal(again.id, first.id);
  assert.throws(() => n.complete(a, first.id, { png: makePng(1) }), /not leased to this node/);
  n.complete(b, again.id, { png: makePng(1) });
  assert.equal((await done).nodeName, 'b');
  assert.equal(n.snapshot().nodes.find((x) => x.name === 'a').leasesLost, 1);
  n.close();
});

test('network: a re-run on a second node verifies honest work and claws back a cheat', async () => {
  const n = net();
  const honest = n.auth(...Object.values(n.register({ name: 'honest', models: ['sd-turbo'] }, 'join')));
  const cheat = n.auth(...Object.values(n.register({ name: 'cheat', models: ['sd-turbo'] }, 'join')));

  // honest primary, cheat-free verifier -> verified
  let verified;
  const one = n.submit({ model: 'sd-turbo', prompt: 'p1' }, { onVerified: (v) => { verified = v; } });
  const j1 = await n.next(honest, 50);
  n.complete(honest, j1.id, { png: makePng(5) });
  assert.equal((await one.done).verification.status, 'pending');
  const v1 = await n.next(cheat, 50);
  assert.equal(v1.kind, 'verify');
  assert.equal(v1.seed, j1.seed);
  n.complete(cheat, v1.id, { png: makePng(5) }); // same output
  assert.equal(verified.status, 'verified');

  // cheat primary returns junk -> honest verifier disagrees -> clawback
  let v2result;
  const two = n.submit({ model: 'sd-turbo', prompt: 'p2' }, { onVerified: (v) => { v2result = v; } });
  const j2 = await n.next(cheat, 50);
  n.complete(cheat, j2.id, { png: makePng(6) });
  await two.done;
  const v2 = await n.next(honest, 50);
  n.complete(honest, v2.id, { png: makePng(1) });
  assert.equal(v2result.status, 'mismatch');
  const cheatBal = n.balances().find((b) => b.node === 'cheat');
  assert.equal(cheatBal.clawbacks, 1);
  assert.equal(n.snapshot().nodes.find((x) => x.name === 'cheat').verifiedBad, 1);
  n.close();
});

test('network: with one node, verification is skipped and says why', async () => {
  const n = net();
  const solo = n.auth(...Object.values(n.register({ name: 'solo', models: ['sd-turbo'] }, 'join')));
  const { done } = n.submit({ model: 'sd-turbo', prompt: 'p' });
  const j = await n.next(solo, 50);
  n.complete(solo, j.id, { png: makePng(1) });
  const r = await done;
  assert.equal(r.verification.status, 'skipped');
  await sleep(1);
  n.close();
});

test('probe-edits: sends the photo as multipart and reports a missing route plainly', async () => {
  const none = await startMockProvider('b64');
  const yes = await startMockProvider('edits');
  try {
    const miss = await probeEdits({ baseUrl: none.url, apiKey: 'k', model: 'bria-fibo-edit', image: makePng(2), prompt: 'new background' });
    assert.equal(miss.ok, false);
    assert.equal(miss.status, 404);
    assert.match(miss.error, /Unknown route/);
    const hit = await probeEdits({ baseUrl: yes.url, apiKey: 'k', model: 'bria-fibo-edit', image: makePng(2), prompt: 'new background' });
    assert.equal(hit.ok, true);
    assert.ok(hit.b64);
    const sent = yes.calls.find((c) => c.url === '/v1/images/edits');
    assert.match(sent.body.contentType, /^multipart\/form-data/);
    assert.match(sent.body.raw, /name="model"\r\n\r\nbria-fibo-edit/);
  } finally { none.close(); yes.close(); }
});
