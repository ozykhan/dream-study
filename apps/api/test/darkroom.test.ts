// Darkroom: slow images on the mesh. The receipt checks on their own, then the whole path over HTTP
// against a fake mesh coordinator: submit, waiting, developing, a machine going quiet, finishing
// with a signed receipt, the checks that refuse a result, the deadline, cancelling, the limits,
// and picking jobs up again after the server restarts.

import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { pollDarkroom, pollDelayMs } from '../src/darkroom';
import { creations } from '../src/db/schema';
import { canonicalJson, checkReceipt, hashOutput, resultMessage, verifySignature } from '../src/receipt';
import { runApp, waitForJobs } from '../src/runtime';
import { sweepStaleRenders } from '../src/startup';
import { call, disposeApp, getDb, locked, OTHER, request, setupApp, unlocked, VISITOR } from './helpers/app';
import { startMockMesh, TEST_MESH_KEY, type MockMesh } from './helpers/mock-mesh';

describe('mesh receipts', () => {
  it('writes JSON with sorted keys and no undefined fields, like the mesh', () => {
    assert.equal(canonicalJson({ b: 1, a: [{ d: 'x', c: undefined }, null], e: true }), '{"a":[{"d":"x"},null],"b":1,"e":true}');
  });

  it("accepts the node's signature over the output and nothing else", () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const nodeId = publicKey.export({ format: 'jwk' }).x!;
    const jobId = '7a0c1d0e-1111-4111-8111-111111111111';
    const output = { task: 'echo', text: 'hello' };
    const outputHash = hashOutput(output);
    const signature = sign(null, resultMessage(jobId, outputHash), privateKey).toString('base64url');
    assert.equal(verifySignature(nodeId, signature, resultMessage(jobId, outputHash)), true);
    assert.deepEqual(checkReceipt(jobId, output, { nodeId, outputHash, signature }, []), { verified: true, trusted: true });
    // Another output, another job, a malformed signature, a list without this node.
    assert.equal(checkReceipt(jobId, { ...output, text: 'hullo' }, { nodeId, outputHash, signature }, []).verified, false);
    assert.equal(checkReceipt('8a0c1d0e-1111-4111-8111-111111111111', output, { nodeId, outputHash, signature }, []).verified, false);
    assert.equal(verifySignature(nodeId, 'not-a-signature', resultMessage(jobId, outputHash)), false);
    assert.equal(checkReceipt(jobId, output, { nodeId, outputHash, signature }, ['someone-else']).trusted, false);
  });

  it('polls often at first, then less', () => {
    assert.equal(pollDelayMs(5_000), 4_000);
    assert.equal(pollDelayMs(120_000), 10_000);
  });
});

describe('darkroom', () => {
  let mesh: MockMesh;
  let close: () => Promise<void>;
  let dir: string;

  before(async () => {
    mesh = await startMockMesh();
    // On disk, so a test can restart the server and keep the database.
    dir = mkdtempSync(path.join(tmpdir(), 'darkroom-'));
    ({ close } = await setupApp({ MESH_URL: mesh.url, MESH_API_KEY: TEST_MESH_KEY, PGLITE_DIR: path.join(dir, 'db') }));
  });

  after(async () => {
    await close();
    await mesh.close();
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    const db = await getDb();
    await db.delete(creations).where(eq(creations.kind, 'darkroom'));
    Object.assign(process.env, { MESH_URL: mesh.url, MESH_API_KEY: TEST_MESH_KEY, MESH_TASK: 'image', MESH_TRUSTED_NODES: '', MESH_TIMEOUT_MS: '900000', DARKROOM_HOURLY_LIMIT: '6', DARKROOM_MAX_ACTIVE: '4', HOURLY_IMAGE_LIMIT: '30' });
    mesh.down = false;
    mesh.plain = false;
    mesh.direct = false;
  });

  const send = async (prompt = 'a lighthouse at dusk, long exposure', aspect = '16:9', cookies = unlocked()) => {
    const r = await call(request('/api/darkroom', { body: { prompt, aspect }, cookies }));
    await waitForJobs();
    return r;
  };
  const poll = () => runApp(pollDarkroom({ force: true }));
  const list = async (cookies = unlocked()) => (await call(request('/api/darkroom', { cookies }))).json;
  const latest = async () => (await list()).creations[0];

  it('stays behind the unlock screen', async () => {
    assert.equal((await call(request('/api/darkroom', { cookies: locked() }))).status, 403);
    assert.equal((await call(request('/api/darkroom', { body: { prompt: 'a lighthouse at dusk' }, cookies: locked() }))).status, 403);
  });

  it('is closed with no mesh address or key, before anything is spent', async () => {
    process.env.MESH_API_KEY = '';
    assert.equal((await list()).open, false);
    const r = await send();
    assert.equal(r.status, 501);
    assert.match(r.json.message, /closed/);
    assert.equal((await list()).creations.length, 0);
  });

  it('offers only the shapes the mesh makes', async () => {
    const r = await call(request('/api/darkroom', { body: { prompt: 'a lighthouse at dusk', aspect: '2:3' }, cookies: unlocked() }));
    assert.equal(r.status, 400);
    assert.match(r.json.message, /square, 3:4/);
  });

  it('sends the prompt after the safety check, then shows the wait, the machine and the signed result', async () => {
    const r = await send();
    assert.equal(r.status, 202);
    assert.equal(r.json.creation.kind, 'darkroom');
    assert.equal(r.json.creation.darkroom.stage, 'checking');

    // After the safety check it is on the mesh, asked at a 16:9 size.
    let c = await latest();
    assert.equal(c.status, 'running');
    assert.equal(c.darkroom.stage, 'waiting');
    assert.deepEqual(mesh.submits.at(-1), { task: 'image', prompt: 'a lighthouse at dusk, long exposure', width: 1344, height: 768 });
    // With the creation as its reference, so a retried submit can't queue it twice, and an expiry at
    // Darkroom's deadline. Any machine may take it, since no trusted list is set.
    const sent = mesh.requests.at(-1)!;
    assert.equal(sent.clientRef, `darkroom:${c.id}`);
    assert.equal(sent.nodes, undefined);
    assert.ok(sent.expiresInSeconds! > 890 && sent.expiresInSeconds! <= 900, `expires in ${sent.expiresInSeconds} s`);
    assert.equal(c.darkroom.jobId, mesh.last().id);
    assert.equal(c.model, null);

    mesh.lease(mesh.last().id);
    await poll();
    c = await latest();
    assert.equal(c.darkroom.stage, 'developing');
    assert.equal(c.darkroom.nodeId, mesh.nodes.main);
    assert.equal(c.darkroom.attempts, 1);

    await mesh.complete(mesh.last().id);
    await poll();
    c = await latest();
    assert.equal(c.status, 'done');
    assert.equal(c.darkroom.stage, 'done');
    assert.deepEqual(c.darkroom.receipt && { verified: c.darkroom.receipt.verified, trusted: c.darkroom.receipt.trusted, nodeId: c.darkroom.receipt.nodeId }, {
      verified: true,
      trusted: true,
      nodeId: mesh.nodes.main,
    });
    assert.equal(c.darkroom.model, 'mock-klein');
    assert.equal(c.darkroom.seed, 1234);
    assert.equal(c.darkroom.nodeMs, 18_000);
    assert.equal(c.costUsd, 0);
    // The image came through the mesh's redirect to its bucket, without the key.
    // 1344x768 is 1.75:1, so it is cropped to 16:9.
    assert.deepEqual([c.image.width, c.image.height], [1344, 756]);
    const img = await call(request(c.image.url));
    assert.equal(img.status, 200);

    // The poll that finished it costs nothing more, and Create's list doesn't show it.
    const mine = await call(request('/api/creations', { cookies: unlocked() }));
    assert.equal(mine.json.creations.some((x: { id: string }) => x.id === c.id), false);
  });

  it('says when a machine went quiet and the job is waiting for another', async () => {
    await send();
    const id = mesh.last().id;
    mesh.lease(id);
    await poll();
    mesh.requeue(id);
    await poll();
    const c = await latest();
    assert.equal(c.darkroom.stage, 'waiting');
    assert.equal(c.darkroom.attempts, 1);
    assert.equal(c.darkroom.nodeId, null);
  });

  it('works with a mesh that leaves out the lease holder and queue position, and serves images itself', async () => {
    mesh.plain = true;
    mesh.direct = true;
    await send();
    mesh.lease(mesh.last().id);
    await poll();
    let c = await latest();
    assert.equal(c.darkroom.stage, 'developing');
    assert.equal(c.darkroom.nodeId, null);
    await mesh.complete(mesh.last().id);
    await poll();
    c = await latest();
    assert.equal(c.status, 'done');
    assert.equal(c.darkroom.nodeId, mesh.nodes.main);
  });

  it("refuses a result whose signature doesn't match, one from an untrusted machine, and an image that isn't the one signed", async () => {
    await send();
    mesh.lease(mesh.last().id);
    await mesh.complete(mesh.last().id, { tamper: true });
    await poll();
    let c = await latest();
    assert.equal(c.status, 'failed');
    assert.match(c.error, /signature didn't check out/);
    assert.equal(c.image, null);

    process.env.MESH_TRUSTED_NODES = mesh.nodes.main;
    await send('a second lighthouse');
    // Only the trusted machine may take it at the mesh; the receipt is still checked in case.
    assert.deepEqual(mesh.requests.at(-1)!.nodes, [mesh.nodes.main]);
    mesh.lease(mesh.last().id, 'other');
    await mesh.complete(mesh.last().id, { node: 'other' });
    await poll();
    c = await latest();
    assert.match(c.error, /doesn't trust/);
    assert.equal(c.darkroom.receipt.verified, true);
    assert.equal(c.darkroom.receipt.trusted, false);

    await send('a third lighthouse');
    await mesh.complete(mesh.last().id, { wrongImage: true });
    await poll();
    c = await latest();
    assert.match(c.error, /doesn't match what the machine signed/);
  });

  it('says why the mesh gave up', async () => {
    await send();
    mesh.fail(mesh.last().id, { code: 'model_error', message: 'the model ran out of memory' });
    await poll();
    assert.match((await latest()).error, /couldn't make it: the model ran out of memory/);

    await send('another try');
    const id = mesh.last().id;
    for (let i = 0; i < 3; i++) mesh.lease(id);
    mesh.fail(id);
    await poll();
    assert.match((await latest()).error, /kept dropping it \(3 tries\)/);
  });

  it('keeps waiting while the mesh is down, and gives up at the deadline', async () => {
    await send();
    mesh.down = true;
    await poll();
    assert.equal((await latest()).status, 'running');
    mesh.down = false;

    // Past the deadline: cancelled at the mesh, and failed here.
    const db = await getDb();
    const c = await latest();
    const [row] = await db.select().from(creations).where(eq(creations.id, c.id));
    await db
      .update(creations)
      .set({ meta: { ...row.meta, mesh: { ...row.meta!.mesh!, deadlineAt: new Date(Date.now() - 1000).toISOString() } } })
      .where(eq(creations.id, c.id));
    await poll();
    const done = await latest();
    assert.equal(done.status, 'failed');
    assert.match(done.error, /No machine took it in 15 minutes/);
    assert.ok(mesh.cancels.includes(c.darkroom.jobId));
  });

  it("lets the visitor cancel their own image, and only while it's going", async () => {
    await send();
    const c = await latest();
    assert.equal((await call(request(`/api/darkroom/${c.id}/cancel`, { method: 'POST', cookies: unlocked(OTHER) }))).status, 404);
    const r = await call(request(`/api/darkroom/${c.id}/cancel`, { method: 'POST', cookies: unlocked() }));
    assert.equal(r.status, 200);
    assert.equal(r.json.creation.darkroom.stage, 'cancelled');
    assert.equal(r.json.creation.error, 'Cancelled.');
    await waitForJobs();
    assert.ok(mesh.cancels.includes(c.darkroom.jobId));
    assert.equal((await call(request(`/api/darkroom/${c.id}/cancel`, { method: 'POST', cookies: unlocked() }))).status, 409);
    // A cancelled job finishing at the mesh later changes nothing.
    await mesh.complete(c.darkroom.jobId);
    await poll();
    assert.equal((await latest()).darkroom.stage, 'cancelled');
  });

  it('blocks an unsafe prompt before it reaches the mesh', async () => {
    const before = mesh.submits.length;
    await send('a lighthouse [unsafe]');
    const c = await latest();
    assert.equal(c.status, 'blocked');
    assert.equal(mesh.submits.length, before);
  });

  it('limits one image per visitor at a time, a few per hour and a few across the app, apart from Create', async () => {
    await send();
    const again = await send('a second one');
    assert.equal(again.status, 429);
    assert.match(again.json.message, /One Darkroom image at a time/);

    // Darkroom images don't count against Create's hourly limit.
    process.env.HOURLY_IMAGE_LIMIT = '1';
    const create = await call(request('/api/creations', { body: { prompt: 'a red bicycle by a wall' }, cookies: unlocked() }));
    assert.equal(create.status, 202);
    await waitForJobs();

    process.env.DARKROOM_MAX_ACTIVE = '1';
    const full = await send('a third one', '1:1', unlocked(OTHER));
    assert.equal(full.status, 503);

    process.env.DARKROOM_MAX_ACTIVE = '4';
    process.env.DARKROOM_HOURLY_LIMIT = '1';
    await call(request(`/api/darkroom/${(await latest()).id}/cancel`, { method: 'POST', cookies: unlocked() }));
    const hourly = await send('a fourth one');
    assert.equal(hourly.status, 429);
    assert.match(hourly.json.message, /1 Darkroom images this hour/);
  });

  it("runs the mesh's echo task as a stand-in, with a placeholder image", async () => {
    Object.assign(process.env, { MESH_TASK: 'echo', MESH_ECHO_DELAY_MS: '5000' });
    await send('a quiet harbour', '1:1');
    assert.deepEqual(mesh.submits.at(-1), { task: 'echo', text: 'a quiet harbour', delayMs: 5000 });
    mesh.lease(mesh.last().id);
    await mesh.complete(mesh.last().id);
    await poll();
    const c = await latest();
    assert.equal(c.status, 'done');
    assert.equal(c.darkroom.task, 'echo');
    assert.equal(c.darkroom.model, 'echo');
    assert.equal(c.darkroom.receipt.verified, true);
    assert.deepEqual([c.image.width, c.image.height], [1024, 1024]);
    // A placeholder is not a picture of the prompt, so it is not checked.
    await waitForJobs();
    assert.equal((await latest()).check, null);
  });

  it('checks a print against its prompt once it is in, and shows what is wrong', async () => {
    await send('a shop sign that says "OPEN" at dusk [review-flaw]', '1:1');
    let c = await latest();
    assert.equal(c.check, null);
    mesh.lease(mesh.last().id);
    await mesh.complete(mesh.last().id);
    await poll();
    await waitForJobs();
    c = await latest();
    assert.equal(c.status, 'done');
    assert.deepEqual([c.check.state, c.check.by, c.check.flaw, c.check.canFix], ['flawed', 'critic', 'the sign reads OPNE instead of OPEN', true]);
  });

  it('picks a running image up again after the server restarts, and the startup sweep leaves it alone', async () => {
    await send();
    const c = await latest();
    mesh.lease(c.darkroom.jobId);

    // A redeploy: the old server stops, a new one starts on the same database.
    await waitForJobs();
    await disposeApp();
    await getDb();
    await runApp(sweepStaleRenders(new Date(Date.now() + 10 * 60_000)));
    assert.equal((await latest()).status, 'running');

    await mesh.complete(c.darkroom.jobId);
    await poll();
    const done = await latest();
    assert.equal(done.status, 'done');
    assert.equal(done.id, c.id);
    assert.equal(done.darkroom.receipt.verified, true);
  });

  it('lists only the visitor’s own Darkroom images', async () => {
    await send();
    assert.equal((await list(unlocked(OTHER))).creations.length, 0);
    assert.equal((await list(unlocked(VISITOR))).creations.length, 1);
  });
});
