// Moodboards over HTTP like the frontend: boards, pins (images made here, references, notes), the
// palette, the link to a thread on Create, and what the chat agent gets from a linked board. The
// mock Singular reads references with a canned answer and puts the board's palette in its prompts.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { PALETTE_VERSION, READ_MAX_TOKENS, REFERENCE_HOURLY_LIMIT, colorName, guessTag, paletteFromPixels, parseReading, splitNote } from '../src/boards';
import { boardPins, boards, chatMessages, creations, images, llmCalls, threadBoards } from '../src/db/schema';
import { runApp, waitForJobs } from '../src/runtime';
import { startup } from '../src/startup';
import { call, getDb, locked, OTHER, request, setupApp, unlocked } from './helpers/app';
import type { MockSingular } from './helpers/mock-singular';

let app: Awaited<ReturnType<typeof setupApp>>;
let mock: MockSingular;

before(async () => {
  app = await setupApp();
  mock = app.mock;
});
after(() => app.close());

beforeEach(async () => {
  await waitForJobs();
  mock.reset();
  app.fal.reset();
  const db = await getDb();
  await db.delete(chatMessages);
  await db.delete(creations);
  await db.delete(llmCalls);
  await db.delete(boardPins);
  await db.delete(boards);
  await db.delete(threadBoards);
});

const chips = { styleId: 'realistic', aspect: '16:9', model: 'auto' };

async function newBoard(name = 'Lighthouse storm', cookies = unlocked()) {
  const r = await call(request('/api/boards', { body: { name }, cookies }));
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json.board.id as string;
}

/** An image made through the chat, finished. */
async function made(text = 'A lighthouse on a cliff in a storm', cookies = unlocked()) {
  const r = await call(request('/api/chat', { body: { text, ...chips }, cookies }));
  assert.equal(r.status, 202, JSON.stringify(r.json));
  await waitForJobs();
  return r.json.creationId as string;
}

async function reference(boardId: string, text?: string, color = '#c0702a', cookies = unlocked()) {
  const bytes = await sharp({ create: { width: 800, height: 1000, channels: 3, background: color } }).jpeg().toBuffer();
  const form = new FormData();
  form.set('image', new File([new Uint8Array(bytes)], 'ref.jpg', { type: 'image/jpeg' }));
  if (text) form.set('text', text);
  return call(request(`/api/boards/${boardId}/pins`, { form, cookies }));
}

const pin = (boardId: string, body: Record<string, unknown>, cookies = unlocked()) => call(request(`/api/boards/${boardId}/pins`, { body, cookies }));
const getBoard = (boardId: string, cookies = unlocked()) => call(request(`/api/boards/${boardId}`, { cookies }));
const agentCalls = () => mock.chats().filter((c) => JSON.stringify(c.body.messages).includes('You are the image agent'));

describe('boards', () => {
  it('sit behind the unlock screen like the rest of the app', async () => {
    assert.equal((await call(request('/api/boards', { cookies: locked() }))).status, 403);
    assert.equal((await call(request('/api/boards', { body: { name: 'x' }, cookies: locked() }))).status, 403);
  });

  it('are made, listed and renamed, and belong to the browser that made them', async () => {
    const id = await newBoard();
    const list = await call(request('/api/boards', { cookies: unlocked() }));
    assert.deepEqual(
      list.json.boards.map((b: { name: string; pins: number }) => [b.name, b.pins]),
      [['Lighthouse storm', 0]],
    );
    let r = await getBoard(id);
    assert.deepEqual(r.json.board.palette, []);

    r = await call(request(`/api/boards/${id}`, { method: 'PATCH', body: { name: 'Storm', description: 'Cold sea, one warm light' }, cookies: unlocked() }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.board.name, 'Storm');
    assert.equal(r.json.board.description, 'Cold sea, one warm light');
    assert.equal((await call(request('/api/boards', { body: { name: '  ' }, cookies: unlocked() }))).status, 400);

    // Another browser can't see it, change it or pin to it.
    assert.equal((await getBoard(id, unlocked(OTHER))).status, 404);
    assert.equal((await call(request(`/api/boards/${id}`, { method: 'PATCH', body: { name: 'Mine' }, cookies: unlocked(OTHER) }))).status, 404);
    assert.equal((await pin(id, { note: 'hello' }, unlocked(OTHER))).status, 404);
    assert.deepEqual((await call(request('/api/boards', { cookies: unlocked(OTHER) }))).json.boards, []);
  });

  it('pin images made here, once each, with their prompt, model and shape, and work out a palette', async () => {
    const id = await newBoard();
    const creationId = await made();
    let r = await pin(id, { creationId });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    const p = r.json.pin;
    assert.equal(p.kind, 'image');
    assert.equal(p.tag, 'generated');
    assert.equal(p.creationId, creationId);
    assert.equal(p.model, 'FLUX.2 [dev]');
    assert.equal(p.meta, '16:9 · Realistic');
    assert.match(p.caption, /lighthouse/i);
    assert.ok(p.image.thumbUrl);
    assert.ok(r.json.board.palette.length >= 1, 'a palette from the image');
    for (const c of r.json.board.palette) assert.match(c, /^#[0-9a-f]{6}$/);

    // Pinning it again keeps one pin.
    r = await pin(id, { creationId });
    assert.equal(r.status, 201);
    assert.equal(r.json.board.pins.length, 1);
    assert.equal(r.json.pin.id, p.id);

    // The picker sees which boards hold it.
    const list = await call(request(`/api/boards?creationId=${creationId}`, { cookies: unlocked() }));
    assert.equal(list.json.boards[0].pinId, p.id);
    assert.equal(list.json.boards[0].pins, 1);
    assert.ok(list.json.boards[0].cover);

    // Someone else's unfeatured image can't be pinned.
    const theirs = await made('A cat on a windowsill', unlocked(OTHER));
    assert.equal((await pin(id, { creationId: theirs })).status, 404);
    // Nor nothing at all.
    assert.equal((await pin(id, {})).status, 400);

    // A deleted image drops off the board.
    assert.equal((await call(request(`/api/creations/${creationId}`, { method: 'DELETE', cookies: unlocked() }))).status, 200);
    assert.equal((await getBoard(id)).json.board.pins.length, 0);
  });

  it('pin notes, titled by their first sentence', async () => {
    const id = await newBoard();
    const r = await pin(id, { note: 'Keep the lamp warm, everything else cold. Avoid cyan neon highlights in the clouds.' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.pin.kind, 'note');
    assert.equal(r.json.pin.tag, 'note');
    assert.equal(r.json.pin.title, 'Keep the lamp warm, everything else cold');
    assert.equal(r.json.pin.caption, 'Avoid cyan neon highlights in the clouds.');
    assert.equal(r.json.pin.image, null);
    assert.deepEqual(r.json.board.palette, [], 'notes have no colours');
    assert.equal((await pin(id, { note: 'x'.repeat(501) })).status, 400);
  });

  it('read a reference once in the background: caption, tag and a safety check, counted as a chat call', async () => {
    const id = await newBoard();
    let r = await reference(id);
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.pin.reading, true);
    assert.equal(r.json.pin.caption, null);
    assert.equal(r.json.pin.meta, '3:4 · Reference');
    assert.ok(r.json.board.palette.length >= 1);
    await waitForJobs();
    let p = (await getBoard(id)).json.board.pins[0];
    assert.equal(p.reading, false);
    assert.equal(p.caption, 'Warm amber lamp light cutting through cold navy fog');
    assert.equal(p.tag, 'lighting');
    const reads = await (await getDb()).select().from(llmCalls).where(eq(llmCalls.purpose, 'board'));
    assert.equal(reads.length, 1);
    // The model saw the image.
    assert.match(JSON.stringify(mock.chats().at(-1)!.body.messages), /data:image\/jpeg;base64/);
    // With room for the JSON after any text the model writes first (300 cut captions off live).
    assert.equal(mock.chats().at(-1)!.body.max_tokens, READ_MAX_TOKENS);

    // The visitor's own line stays as the caption, and a tag it names stays too.
    r = await reference(id, 'the rough wet rock texture');
    await waitForJobs();
    p = (await getBoard(id)).json.board.pins.find((x: { id: string }) => x.id === r.json.pin.id);
    assert.equal(p.caption, 'the rough wet rock texture');
    assert.equal(p.tag, 'texture');

    // A failed read keeps the pin, without a caption.
    r = await reference(id, '[read-down]');
    await waitForJobs();
    p = (await getBoard(id)).json.board.pins.find((x: { id: string }) => x.id === r.json.pin.id);
    assert.equal(p.reading, false);

    // An image that isn't safe to keep is taken off and deleted.
    r = await reference(id, '[unsafe] keep this');
    const imageId = r.json.pin.image.url.split('/').pop();
    await waitForJobs();
    assert.equal((await getBoard(id)).json.board.pins.some((x: { id: string }) => x.id === r.json.pin.id), false);
    assert.equal((await (await getDb()).select().from(images).where(eq(images.id, imageId))).length, 0);
  });

  it('limit references per hour, and refuse files that are not images', async () => {
    const id = await newBoard();
    const db = await getDb();
    const [img] = await db.select({ id: images.id }).from(images).limit(1);
    await db.insert(boardPins).values(
      Array.from({ length: REFERENCE_HOURLY_LIMIT }, (_, i) => ({ id: `ref-${i}`, boardId: id, kind: 'image' as const, imageId: img?.id ?? 'x', tag: 'mood' })),
    );
    const r = await reference(id);
    assert.equal(r.status, 429);
    await db.delete(boardPins);

    const form = new FormData();
    form.set('image', new File([new Uint8Array(Buffer.from('not an image'))], 'x.jpg', { type: 'image/jpeg' }));
    assert.equal((await call(request(`/api/boards/${id}/pins`, { form, cookies: unlocked() }))).status, 415);
  });

  it('work out a palette made the old way again on start, without moving the board', async () => {
    const id = await newBoard();
    assert.equal((await reference(id, undefined, '#2f6e9e')).status, 201);
    await waitForJobs();
    const fresh = (await getBoard(id)).json.board.palette;
    assert.ok(fresh.length >= 1);
    const db = await getDb();
    const [row] = await db.select().from(boards).where(eq(boards.id, id));
    assert.equal(row.paletteVersion, PALETTE_VERSION);

    // As a board saved before this way of picking colours: greys, version 0.
    await db.update(boards).set({ palette: ['#202121', '#747878', '#f4f4f4'], paletteVersion: 0 }).where(eq(boards.id, id));
    await runApp(startup);
    const [after] = await db.select().from(boards).where(eq(boards.id, id));
    assert.deepEqual(after.palette, fresh);
    assert.equal(after.paletteVersion, PALETTE_VERSION);
    assert.equal(after.updatedAt.getTime(), row.updatedAt.getTime(), 'the board keeps its place in the list');
  });

  it('keep one hero, shown first, and drop pins and boards cleanly', async () => {
    const id = await newBoard();
    const a = (await pin(id, { creationId: await made() })).json.pin.id;
    const b = (await pin(id, { note: 'Low-key contrast.' })).json.pin.id;
    let r = await call(request(`/api/boards/${id}/pins/${a}`, { method: 'PATCH', body: { hero: true }, cookies: unlocked() }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.board.pins[0].id, a);
    r = await call(request(`/api/boards/${id}/pins/${b}`, { method: 'PATCH', body: { hero: true }, cookies: unlocked() }));
    assert.deepEqual(
      r.json.board.pins.map((p: { id: string; hero: boolean }) => [p.id, p.hero]),
      [
        [b, true],
        [a, false],
      ],
    );
    // An image made here keeps its Generated tag; its caption can be rewritten, and cleared back to the prompt.
    assert.equal((await call(request(`/api/boards/${id}/pins/${a}`, { method: 'PATCH', body: { tag: 'mood' }, cookies: unlocked() }))).status, 400);
    r = await call(request(`/api/boards/${id}/pins/${a}`, { method: 'PATCH', body: { caption: 'The anchor shot' }, cookies: unlocked() }));
    assert.equal(r.json.board.pins.find((p: { id: string }) => p.id === a).caption, 'The anchor shot');
    r = await call(request(`/api/boards/${id}/pins/${a}`, { method: 'PATCH', body: { caption: '' }, cookies: unlocked() }));
    assert.match(r.json.board.pins.find((p: { id: string }) => p.id === a).caption, /lighthouse/i);

    r = await call(request(`/api/boards/${id}/pins/${b}`, { method: 'DELETE', cookies: unlocked() }));
    assert.equal(r.status, 200);
    assert.equal(r.json.board.pins.length, 1);
    assert.equal((await call(request(`/api/boards/${id}/pins/${b}`, { method: 'DELETE', cookies: unlocked() }))).status, 404);

    assert.equal((await call(request(`/api/boards/${id}/use`, { method: 'POST', cookies: unlocked() }))).status, 200);
    assert.equal((await call(request(`/api/boards/${id}`, { method: 'DELETE', cookies: unlocked() }))).status, 200);
    const db = await getDb();
    assert.equal((await db.select().from(boardPins)).length, 0);
    assert.equal((await db.select().from(threadBoards)).length, 0);
    assert.equal((await getBoard(id)).status, 404);
  });
});

describe('boards on Create', () => {
  it('"Use in Create" links the board to the empty current thread, or starts a new one', async () => {
    const id = await newBoard();
    let r = await call(request(`/api/boards/${id}/use`, { method: 'POST', cookies: unlocked() }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const first = r.json.thread;
    let chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.thread, first);
    assert.equal(chat.json.board.id, id);
    assert.equal(chat.json.board.name, 'Lighthouse storm');

    // Once the thread has messages, the board gets a new thread of its own.
    await made();
    r = await call(request(`/api/boards/${id}/use`, { method: 'POST', cookies: unlocked() }));
    assert.equal(r.json.thread, first + 1);
    chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.thread, first + 1);
    assert.equal(chat.json.board.id, id);
    assert.deepEqual(
      (await getBoard(id)).json.board.threads.map((t: { id: number; title: string }) => [t.id, t.title]),
      [
        [first + 1, 'New thread'],
        [first, 'A lighthouse on a cliff in a storm'],
      ],
    );
  });

  it('a thread can take a board, change it and drop it, but only one of the visitor’s own', async () => {
    const id = await newBoard();
    let r = await call(request('/api/chat/board', { method: 'PUT', body: { boardId: id }, cookies: unlocked() }));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.board.id, id);
    r = await call(request('/api/chat/board', { method: 'PUT', body: { boardId: null }, cookies: unlocked() }));
    assert.equal(r.json.board, null);
    assert.equal((await call(request('/api/chat', { cookies: unlocked() }))).json.board, null);

    const theirs = await newBoard('Theirs', unlocked(OTHER));
    assert.equal((await call(request('/api/chat/board', { method: 'PUT', body: { boardId: theirs }, cookies: unlocked() }))).status, 404);
    assert.equal((await call(request('/api/chat/board', { method: 'PUT', body: { boardId: id }, cookies: locked() }))).status, 403);
  });

  it('the agent writes new images in the board’s look, from a brief with no extra calls', async () => {
    const id = await newBoard();
    await pin(id, { creationId: await made('A lighthouse at night with a warm beam') });
    await pin(id, { note: 'Keep the lamp warm, everything else cold.' });
    const thread = (await call(request(`/api/boards/${id}/use`, { method: 'POST', cookies: unlocked() }))).json.thread;
    mock.reset();

    const r = await call(request('/api/chat', { body: { text: 'A fishing boat in a harbour', ...chips, thread: String(thread) }, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const calls = agentCalls();
    assert.equal(calls.length, 1, 'one agent call, as without a board');
    const [system, user] = calls[0].body.messages as Array<{ content: string }>;
    assert.match(system.content, /Moodboard: this thread uses one of the visitor's moodboards/);
    assert.match(user.content, /^Moodboard "Lighthouse storm"/m);
    // One fixed level: no influence step or palette lock to read.
    assert.doesNotMatch(user.content, /^Influence:/m);
    assert.match(user.content, /^Palette: .+ \(lean on these colours\)$/m);
    // The codes are there for a route's spec; prompts name colours in words.
    assert.match(user.content, /^Palette as hex codes, darkest first: #[0-9a-f]{6}.* \(for a route's "spec" only, never in a prompt\)$/m);
    assert.match(system.content, /Name the board's colours in words in a prompt/);
    assert.match(user.content, /^Pin \(generated\): .*lighthouse/im);
    assert.match(user.content, /^Note: Keep the lamp warm, everything else cold\.$/m);
    // The mock puts the palette in the prompt and says so, like the real agent is asked to.
    assert.match(r.json.agent.text, /board's palette/);
    await waitForJobs();
    const c = (await call(request(`/api/creations/${r.json.creationId}`, { cookies: unlocked() }))).json.creation;
    assert.match(c.prompt, /palette/);
    // The agent wrote the colours as words; FLUX.2 gets the board's codes next to them, added after routing.
    assert.doesNotMatch(c.prompt, /color #/);
    // The board's image goes to the model with the prompt: a new image on FLUX.2 [dev] edit, shaped as for FLUX.2.
    assert.equal(c.model.id, 'flux-2-edit');
    assert.equal(c.references.length, 1);
    assert.equal(c.references[0].role, 'look');
    assert.match(c.finalPrompt, /^Image 1 sets the look: its rendering style, palette and light, not its subject\. Make a new picture: /);
    assert.match(c.finalPrompt, /\(color #[0-9a-f]{6}\)/);
    const codes = (await getBoard(id)).json.board.palette as string[];
    assert.ok([...c.finalPrompt.matchAll(/\(color (#[0-9a-f]{6})\)/g)].every((m) => codes.includes(m[1])));

    // A set in the board's thread: each route's spec keeps the board's own codes.
    const set = await call(request('/api/chat', { body: { text: 'Three directions for a harbour poster', ...chips, thread: String(thread) }, cookies: unlocked() }));
    assert.deepEqual(set.json.agent.directions[0].spec.palette, codes.slice(0, 5));
    await waitForJobs();

    // A thread without a board gets no brief.
    mock.reset();
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    await call(request('/api/chat', { body: { text: 'A fishing boat in a harbour', ...chips }, cookies: unlocked() }));
    assert.doesNotMatch(JSON.stringify(agentCalls()[0].body.messages), /Moodboard/);
  });

  it('when the agent is down, a new image still takes the board’s colours', async () => {
    const id = await newBoard();
    await pin(id, { creationId: await made() });
    await call(request(`/api/boards/${id}/use`, { method: 'POST', cookies: unlocked() }));
    const r = await call(request('/api/chat', { body: { text: 'A quiet harbour at dawn [agent-down]', ...chips }, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    await waitForJobs();
    const c = (await call(request(`/api/creations/${r.json.creationId}`, { cookies: unlocked() }))).json.creation;
    assert.match(c.prompt, /^A quiet harbour at dawn \[agent-down\], in a palette of /);
  });
});

describe('board helpers', () => {
  it('a palette stands for the pixels, darkest first, without near-twins', () => {
    const px = (hex: string, n: number, w = 1) =>
      Array.from({ length: n }, () => ({ rgb: [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)] as [number, number, number], w }));
    const palette = paletteFromPixels([...px('#0b1020', 50), ...px('#0c1121', 50), ...px('#e8a040', 30), ...px('#6c3ce9', 20), ...px('#e6e8ee', 20)]);
    assert.equal(palette.length, 4);
    assert.equal(palette[0].slice(0, 3), '#0b');
    assert.deepEqual(paletteFromPixels([]), []);
    // A colour almost no pixel is near is left out.
    assert.equal(paletteFromPixels([...px('#000000', 999), ...px('#ffffff', 1)]).length, 1);
  });

  it('a palette shows the colours, not the white and grey around them', () => {
    const px = (hex: string, n: number) =>
      Array.from({ length: n }, () => ({ rgb: [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)] as [number, number, number], w: 1 }));
    // A cut-out on white, a night sky in greys, and a few colours: the colours lead, one grey stays.
    const palette = paletteFromPixels([
      ...px('#ffffff', 600),
      ...px('#3a3f44', 500),
      ...px('#1c1d22', 400),
      ...px('#8a8f90', 300),
      ...px('#b5651d', 60),
      ...px('#2f9e7a', 30),
      ...px('#a8326e', 30),
      ...px('#4b2f6e', 30),
    ]);
    assert.equal(palette.length, 5, JSON.stringify(palette));
    const names = palette.map(colorName);
    for (const want of ['#b5651d', '#2f9e7a', '#a8326e', '#4b2f6e']) assert.ok(palette.includes(want), `${want} in ${names.join(', ')}`);
    // A board of black and white images still gets its greys.
    assert.equal(paletteFromPixels([...px('#ffffff', 100), ...px('#3a3f44', 100), ...px('#8a8f90', 100), ...px('#111111', 100)]).length, 4);
    // Five shades of one brown don't fill the palette when there are other colours.
    const browns = paletteFromPixels([...px('#5d2a1f', 100), ...px('#6d3424', 100), ...px('#87462e', 100), ...px('#9a5636', 100), ...px('#2f6e9e', 40)]);
    assert.ok(browns.includes('#2f6e9e'), browns.join(', '));
  });

  it('colours get plain names', () => {
    assert.equal(colorName('#0b1020'), 'deep navy');
    assert.equal(colorName('#e8a040'), 'orange');
    assert.equal(colorName('#6c3ce9'), 'violet');
    assert.equal(colorName('#e6e8ee'), 'off-white');
    assert.equal(colorName('#2f3a4d'), 'dark muted navy');
    assert.equal(colorName('#777777'), 'grey');
  });

  it('notes split into a title and the rest; a line names a tag when it says one', () => {
    assert.deepEqual(splitNote('Rain streaks on the lens'), { title: 'Rain streaks on the lens', body: null });
    assert.deepEqual(splitNote('Cold sea. Warm lamp only.'), { title: 'Cold sea', body: 'Warm lamp only.' });
    assert.equal(guessTag('the warm lamp light'), 'lighting');
    assert.equal(guessTag('this rough stone'), 'texture');
    assert.equal(guessTag('the colours here'), 'color');
    assert.equal(guessTag('just the vibe'), null);
  });

  it('a reading is checked before it is kept', () => {
    assert.deepEqual(parseReading('{"caption": "Soft fog — pale light", "tag": "lighting", "safe": true}'), { caption: 'Soft fog, pale light', tag: 'lighting', subject: null, safe: true });
    assert.deepEqual(parseReading('{"caption": "x", "tag": "weird"}'), { caption: null, tag: 'mood', subject: null, safe: true });
    assert.deepEqual(parseReading('no json here'), { caption: null, tag: 'mood', subject: null, safe: true });
    // What it shows, when it is a product, a character or a place; anything else lends only its look.
    assert.equal(parseReading('{"caption": "A bottle", "tag": "color", "subject": "Product"}').subject, 'product');
    assert.equal(parseReading('{"caption": "A wall", "tag": "texture", "subject": "none"}').subject, null);
    assert.equal(parseReading('{"caption": "A wall", "tag": "texture", "subject": "logo"}').subject, null);
    assert.equal(parseReading('{"caption": "Nice", "safe": false}').safe, false);
  });
});
