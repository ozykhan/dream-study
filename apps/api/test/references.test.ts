// Reference images over HTTP like the frontend: a new image in a thread is drawn from the board's
// subjects and look pins, the route the thread follows, or an image the agent names, sent to the
// mock fal with the prompt. The checks follow issue #11: the order of `image_urls` matches the role
// lines that open the prompt, a new image takes at most three, and the caps count every one.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { boardPins, boards, chatMessages, creations, llmCalls, threadBoards } from '../src/db/schema';
import { waitForJobs } from '../src/runtime';
import { call, getDb, request, setupApp, unlocked } from './helpers/app';
import type { MockFal } from './helpers/mock-fal';
import type { MockSingular } from './helpers/mock-singular';

let app: Awaited<ReturnType<typeof setupApp>>;
let mock: MockSingular;
let fal: MockFal;

before(async () => {
  app = await setupApp();
  mock = app.mock;
  fal = app.fal;
});
after(() => app.close());

beforeEach(async () => {
  await waitForJobs();
  mock.reset();
  fal.reset();
  const db = await getDb();
  await db.delete(chatMessages);
  await db.delete(creations);
  await db.delete(llmCalls);
  await db.delete(boardPins);
  await db.delete(boards);
  await db.delete(threadBoards);
});

const chips = { styleId: 'realistic', aspect: '1:1', model: 'auto' };

/**
 * A blocky picture in one tint: blocks of random brightness, so two seeds never look alike to the
 * near-duplicate check (a flat colour or a smooth gradient hashes the same whatever its colour).
 */
async function blocks(seed: number, tint: 'red' | 'green' | 'blue', width = 800, height = 1000) {
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const [cols, rows] = [16, 20];
  const raw = Buffer.alloc(cols * rows * 3);
  const main = { red: 0, green: 1, blue: 2 }[tint];
  for (let i = 0; i < cols * rows; i++) {
    const v = rand();
    for (let ch = 0; ch < 3; ch++) raw[i * 3 + ch] = ch === main ? 90 + Math.round(v * 165) : Math.round(v * 50);
  }
  return sharp(raw, { raw: { width: cols, height: rows, channels: 3 } })
    .resize(width, height, { kernel: 'nearest' })
    .jpeg()
    .toBuffer();
}

async function newBoard(name = 'Amber launch') {
  const r = await call(request('/api/boards', { body: { name }, cookies: unlocked() }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.board.id as string;
}

/** Uploads a reference to a board; `[read-product]` in the line makes the mock read it as a product. */
async function reference(boardId: string, bytes: Buffer, text?: string) {
  const form = new FormData();
  form.set('image', new File([new Uint8Array(bytes)], 'ref.jpg', { type: 'image/jpeg' }));
  if (text) form.set('text', text);
  const r = await call(request(`/api/boards/${boardId}/pins`, { form, cookies: unlocked() }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.pin.id as string;
}

const getBoard = (boardId: string) => call(request(`/api/boards/${boardId}`, { cookies: unlocked() }));
const patchPin = (boardId: string, pinId: string, body: Record<string, unknown>) =>
  call(request(`/api/boards/${boardId}/pins/${pinId}`, { method: 'PATCH', body, cookies: unlocked() }));

/** A board linked to a new thread on Create; returns the thread. */
async function useBoard(boardId: string) {
  await waitForJobs();
  const r = await call(request(`/api/boards/${boardId}/use`, { method: 'POST', cookies: unlocked() }));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return String(r.json.thread);
}

async function say(text: string, extra: Record<string, unknown> = {}) {
  return call(request('/api/chat', { body: { text, ...chips, ...extra }, cookies: unlocked() }));
}

async function sayWithPhoto(text: string, fields: Record<string, string> = {}) {
  const bytes = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
  const form = new FormData();
  form.set('image', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
  form.set('text', text);
  for (const [k, v] of Object.entries({ ...chips, ...fields })) form.set(k, v);
  return call(request('/api/chat', { form, cookies: unlocked() }));
}

async function creation(id: string) {
  await waitForJobs();
  const r = await call(request(`/api/creations/${id}`, { cookies: unlocked() }));
  assert.equal(r.status, 200);
  return r.json.creation;
}

/** The renders sent to an edit model, in the order they went. */
const editSubmits = (endpoint = 'blackforestlabs/flux-3.1/fast/edit-image') => fal.submits().filter((s) => s.path === `/${endpoint}`);

/** Which colour an image sent inline is mostly: "red", "green" or "blue". */
async function tintOf(uri: unknown): Promise<string> {
  assert.equal(typeof uri, 'string');
  const s = uri as string;
  const stats = await sharp(Buffer.from(s.slice(s.indexOf(',') + 1), 'base64')).stats();
  const means = stats.channels.slice(0, 3).map((c) => c.mean);
  return ['red', 'green', 'blue'][means.indexOf(Math.max(...means))];
}

describe('references from a board', () => {
  it("a board's product and light go with each poster, in the order the prompt names them", async () => {
    const id = await newBoard();
    const product = await reference(id, await blocks(1, 'red'), '[read-product] the bottle we sell');
    const light = await reference(id, await blocks(2, 'blue'));
    await waitForJobs();

    // The read says what each one is: the bottle is a product, the other lends its light.
    let board = (await getBoard(id)).json.board;
    const pinOf = (pinId: string) => board.pins.find((p: { id: string }) => p.id === pinId);
    assert.equal(pinOf(product).subject, 'product');
    assert.equal(pinOf(light).subject, null);
    assert.equal(pinOf(light).tag, 'lighting');
    assert.equal(pinOf(product).reference, true);
    assert.equal(pinOf(light).reference, true);

    const thread = await useBoard(id);
    const chat = await call(request(`/api/chat?thread=${thread}`, { cookies: unlocked() }));
    assert.equal(chat.json.board.references, 2);
    mock.reset();

    const r = await say('three posters for this product', { thread });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.directions.length, 3);
    // The agent is told what goes with each new image, and the rules for it.
    const agentCall = mock.chats().find((c) => JSON.stringify(c.body.messages).includes('You are the image agent'))!;
    const [system, user] = agentCall.body.messages as Array<{ content: string }>;
    assert.match(user.content, /^Sent with each new image as a reference image \(the product, to show again\): \[read-product\] the bottle we sell$/m);
    assert.match(user.content, /^Sent with each new image as a reference image \(its light only\): Warm amber lamp light/m);
    assert.match(system.content, /^18\. Same subject, same words:/m);
    await waitForJobs();

    // Three renders on FLUX 3.1 Fast edit, each with the product first and the light second, as the prompt says.
    const sent = editSubmits();
    assert.equal(sent.length, 3);
    for (const s of sent) {
      const urls = s.body.image_urls as string[];
      assert.equal(urls.length, 2);
      assert.equal(await tintOf(urls[0]), 'red');
      assert.equal(await tintOf(urls[1]), 'blue');
      assert.match(
        String(s.body.prompt),
        /^Image 1 is the product: keep its shape, label, colours and materials exactly as they are\. Image 2 sets the light: take its direction, colour and softness, not its subject\. Make a new picture: .+\. Take nothing else from the reference images\.$/,
      );
    }
    // Nothing went to the text-to-image models.
    assert.equal(fal.submits().filter((s) => s.path === '/blackforestlabs/flux-3.1/fast/text-to-image').length, 0);

    // What is shown and charged matches what fal bills: $0.015 an image, whatever the number of inputs.
    for (const route of r.json.agent.directions) {
      const c = await creation(route.creation.id);
      assert.equal(c.status, 'done', JSON.stringify(c));
      assert.equal(c.model.id, 'flux-3.1-fast-edit');
      assert.deepEqual(
        c.references.map((x: { role: string }) => x.role),
        ['product', 'lighting'],
      );
      assert.equal(c.references[0].label, '[read-product] the bottle we sell');
      assert.ok(c.references.every((x: { url: string; thumbUrl: string }) => x.url && x.thumbUrl));
      assert.equal(c.costUsd, 0.015);
      assert.equal(c.estimateUsd, 0.015);
      assert.ok(c.notes.includes('Drawn from 2 reference images: the product and the light'), JSON.stringify(c.notes));
      assert.ok(sent.some((s) => s.body.prompt === c.finalPrompt));
    }

    // The board still says which pins go.
    board = (await getBoard(id)).json.board;
    assert.equal(board.pins.filter((p: { reference: boolean }) => p.reference).length, 2);
  });

  it('sends at most three: one view per subject, the newest first, and no near duplicates', async () => {
    const id = await newBoard();
    await reference(id, await blocks(10, 'red'), '[read-product] the old bottle');
    const newest = await reference(id, await blocks(11, 'red'), '[read-product] the new bottle');
    await reference(id, await blocks(12, 'blue'));
    const older = await reference(id, await blocks(13, 'green'), 'the rough wet rock texture');
    // The same picture again, pinned for its colours: the newer of the two goes, the older is a near duplicate.
    const twin = await reference(id, await blocks(13, 'green'), 'the colour palette');
    await waitForJobs();

    const board = (await getBoard(id)).json.board;
    const going = board.pins.filter((p: { reference: boolean }) => p.reference).map((p: { id: string }) => p.id);
    assert.equal(going.length, 3);
    assert.ok(going.includes(newest), 'the newest product');
    assert.ok(going.includes(twin));
    assert.ok(!going.includes(older), 'no near duplicate');

    const thread = await useBoard(id);
    const r = await say('A bottle on a sunny beach', { thread });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const c = await creation(r.json.creationId);
    assert.deepEqual(
      c.references.map((x: { role: string }) => x.role),
      ['product', 'color', 'lighting'],
    );
    assert.equal(c.references[0].label, '[read-product] the new bottle');
    const [s] = editSubmits();
    assert.equal((s.body.image_urls as string[]).length, 3);
    assert.deepEqual(await Promise.all((s.body.image_urls as string[]).map(tintOf)), ['red', 'green', 'blue']);
    assert.match(String(s.body.prompt), /^Image 1 is the product: .* Image 2 sets the palette, not the subject\. Image 3 sets the light: /);
    assert.equal(c.costUsd, 0.015);
  });

  it('a pin can be set to a product, a character or a place, or back to its look', async () => {
    const id = await newBoard();
    const light = await reference(id, await blocks(20, 'blue'));
    await waitForJobs();
    let r = await patchPin(id, light, { subject: 'place' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.board.pins[0].subject, 'place');

    const thread = await useBoard(id);
    const made = await creation((await say('A cafe at night', { thread })).json.creationId);
    assert.equal(made.references[0].role, 'place');
    assert.match(made.finalPrompt, /^Image 1 is the place: keep its layout, architecture and landmarks\./);

    r = await patchPin(id, light, { subject: null });
    assert.equal(r.status, 200);
    assert.equal(r.json.board.pins[0].subject, null);
    const look = await creation((await say('A cafe at dawn', { thread })).json.creationId);
    assert.equal(look.references[0].role, 'lighting');
    // A look reference lends only its look.
    assert.match(look.finalPrompt, /Show only what this description names: take no subject from the reference images\.$/);

    assert.equal((await patchPin(id, light, { subject: 'villain' })).status, 400);
    const note = (await call(request(`/api/boards/${id}/pins`, { body: { note: 'Warm lamps only' }, cookies: unlocked() }))).json.pin.id;
    assert.equal((await patchPin(id, note, { subject: 'product' })).status, 400);
  });

  it('a pin still being read waits for its safety check before it is sent', async () => {
    const id = await newBoard();
    await reference(id, await blocks(30, 'red'), '[read-product] the bottle');
    // Not waited for: the read runs in the background.
    const board = (await getBoard(id)).json.board;
    assert.equal(board.pins[0].reading, true);
    assert.equal(board.pins[0].reference, false);
  });

  it('words the picture must show go to Nano Banana 3, still with the product first', async () => {
    const id = await newBoard();
    await reference(id, await blocks(40, 'red'), '[read-product] the bottle');
    await reference(id, await blocks(41, 'blue'));
    const thread = await useBoard(id);
    const r = await say('The bottle on a shop shelf under a sign that says "FRESH"', { thread });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const c = await creation(r.json.creationId);
    assert.equal(c.model.id, 'nano-banana-3-edit');
    assert.equal(c.costUsd, 0.045);
    const [s] = editSubmits('google/nano-banana-3/edit');
    assert.deepEqual(await Promise.all((s.body.image_urls as string[]).map(tintOf)), ['red', 'blue']);
    assert.match(String(s.body.prompt), /^Image 1 is the product: /);
  });

  it('the caps count every reference before anything is spent', async () => {
    const id = await newBoard();
    await reference(id, await blocks(50, 'red'), '[read-product] the bottle');
    await reference(id, await blocks(51, 'blue'));
    await reference(id, await blocks(52, 'green'), 'the rough wet rock texture');
    const thread = await useBoard(id);
    mock.reset();
    const before = process.env.FAL_DAILY_SPEND_CAP_USD;
    try {
      // Best draws from references on Nano Banana 3, $0.045 however many there are, and a new image there is $0.05.
      process.env.FAL_DAILY_SPEND_CAP_USD = '0.04';
      let r = await say('A bottle on a sunny beach', { thread, model: 'best' });
      assert.equal(r.status, 429, JSON.stringify(r.json));
      assert.equal(r.json.error, 'budget');
      assert.equal(mock.requests.length, 0, 'refused before the agent call');
      assert.equal(fal.submits().length, 0);

      process.env.FAL_DAILY_SPEND_CAP_USD = '0.05';
      r = await say('A bottle on a sunny beach', { thread, model: 'best' });
      assert.equal(r.status, 202, JSON.stringify(r.json));
      const c = await creation(r.json.creationId);
      assert.equal(c.estimateUsd, 0.045);
      assert.equal(c.costUsd, 0.045);
      assert.equal((editSubmits('google/nano-banana-3/edit')[0].body.image_urls as string[]).length, 3);
    } finally {
      if (before === undefined) delete process.env.FAL_DAILY_SPEND_CAP_USD;
      else process.env.FAL_DAILY_SPEND_CAP_USD = before;
    }
  });

  it('an edit changes only its image: no references go with it', async () => {
    const id = await newBoard();
    await reference(id, await blocks(60, 'red'), '[read-product] the bottle');
    const thread = await useBoard(id);
    const first = await creation((await say('A bottle on a sunny beach', { thread })).json.creationId);
    fal.reset();
    const r = await say('Make it night', { thread });
    const edit = await creation(r.json.creationId);
    assert.equal(edit.references ?? null, null);
    const [s] = editSubmits();
    assert.equal((s.body.image_urls as string[]).length, 1);
    assert.ok(first.references.length === 1);
  });
});

describe('references named by the agent, and the route a thread follows', () => {
  it('a new picture of the bottle in the photo draws from the photo instead of editing it', async () => {
    const r = await sayWithPhoto('A poster of this bottle on a beach [agent-ref]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'create');
    const c = await creation(r.json.creationId);
    assert.equal(c.source ?? null, null);
    assert.equal(c.model.id, 'flux-3.1-fast-edit');
    assert.deepEqual(
      c.references.map((x: { role: string; label: string | null }) => [x.role, x.label]),
      [['product', 'amber bottle']],
    );
    const [s] = editSubmits();
    assert.deepEqual(await Promise.all((s.body.image_urls as string[]).map(tintOf)), ['blue']);
    assert.match(String(s.body.prompt), /^Image 1 is the product: /);
    // The agent was offered the rule, and the check saw the product next to the result.
    const agentSystem = (mock.chats().find((x) => JSON.stringify(x.body.messages).includes('You are the image agent'))!.body.messages as Array<{ content: string }>)[0].content;
    assert.match(agentSystem, /^17\. References:/m);
    const check = mock.chats().find((x) => JSON.stringify(x.body.messages).includes('it has just finished'));
    assert.ok(check, 'the image was checked');
    assert.match(JSON.stringify(check.body.messages), /the reference it was drawn from \(image 1, the product/);

    // Without the marker the photo is edited, as before.
    fal.reset();
    const edit = await sayWithPhoto('Make the label green');
    const e = await creation(edit.json.creationId);
    assert.equal(e.references ?? null, null);
    assert.ok(e.source);
  });

  it('an image the app made can carry its look into a new one', async () => {
    const made = await creation((await say('A lighthouse at night with a warm beam')).json.creationId);
    fal.reset();
    const r = await say('A harbour in the same look [agent-ref-look]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const c = await creation(r.json.creationId);
    assert.deepEqual(
      c.references.map((x: { role: string }) => x.role),
      ['look'],
    );
    assert.match(c.finalPrompt, /^Image 1 sets the look: .* Show only what this description names/);
    assert.notEqual(c.id, made.id);
  });

  it('a new image in a route the visitor went with is drawn from that route’s image', async () => {
    const set = await say('Three directions for a poster of a tea shop');
    await waitForJobs();
    const bold = set.json.agent.directions[1];
    await say('anything', { pick: bold.creation.id });
    fal.reset();
    const r = await say('A teapot on a wooden counter');
    const c = await creation(r.json.creationId);
    assert.equal(c.model.id, 'flux-3.1-fast-edit');
    assert.deepEqual(
      c.references.map((x: { role: string; label: string | null }) => [x.role, x.label]),
      [['series', 'Bold graphic']],
    );
    assert.match(c.finalPrompt, /^Image 1 is an earlier picture in this series: keep its rendering style, palette, light and materials/);
    assert.equal(c.costUsd, 0.015);
    const route = await creation(bold.creation.id);
    assert.equal(c.references[0].url, route.image.url);
  });
});
