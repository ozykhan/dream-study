// Upscale 2x and Cut out (issue #13): tools that run on a finished image on fal, with no prompt and
// no router. Over HTTP like the frontend, against the mock fal (SeedVR answers the image at twice
// the size, Bria a PNG with a transparent disc) and the mock Singular for the chat.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { cleanKeep, toolPriceUsd, toolRefusal, TOOL_MODELS, UPSCALE_MAX_PIXELS } from '@dream-study/contract/models';
import { agentSystemPrompt, parseAgentAnswer, toolWord } from '../src/agent';
import { chatMessages, creations, llmCalls } from '../src/db/schema';
import { buildToolInput } from '../src/fal';
import { reasonIn } from '../src/lang';
import { waitForJobs } from '../src/runtime';
import { call, getDb, locked, OTHER, request, setupApp, unlocked } from './helpers/app';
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
});

const chips = { styleId: 'realistic', aspect: '1:1', model: 'auto' };
const UPSCALE = 'fal-ai/seedvr/upscale/image';
const CUTOUT = 'bria/rmbg-3';
const toolSubmits = () => fal.submits().filter((r) => r.path === `/${UPSCALE}` || r.path === `/${CUTOUT}`);
const agentCalls = () => mock.chats().filter((c) => JSON.stringify(c.body.messages).includes('You are the image agent'));
const classifierCalls = () => mock.chats().filter((c) => JSON.stringify(c.body.messages).includes('You check prompts'));

async function finished(id: string, cookies: Record<string, string> = unlocked()) {
  await waitForJobs();
  const r = await call(request(`/api/creations/${id}`, { cookies }));
  assert.equal(r.status, 200);
  return r.json.creation;
}

/** One finished image of the visitor's, from a prompt. */
async function made(prompt = 'A lighthouse on a cliff at dusk', cookies = unlocked()) {
  const r = await call(request('/api/creations', { body: { prompt, styleId: 'none' }, cookies }));
  assert.equal(r.status, 202, JSON.stringify(r.json));
  const c = await finished(r.json.id, cookies);
  assert.equal(c.status, 'done');
  return c;
}

const tool = (id: string, kind: 'upscale' | 'cutout', cookies: Record<string, string> = unlocked()) => call(request(`/api/creations/${id}/${kind}`, { method: 'POST', cookies }));

async function bytesOf(url: string, query = '') {
  const res = await call(request(`${url}${query}`, { cookies: unlocked() }));
  return { res: res.res, bytes: Buffer.from(await res.res.arrayBuffer()) };
}

describe('tools: pure parts', () => {
  it('prices an upscale by the megapixels out, rounded up, and a cut-out by the image', () => {
    // 1024x1024 made 2048x2048 is 4.2 MP: five cents a thousand.
    assert.equal(toolPriceUsd('upscale', 1024, 1024), 0.005);
    assert.equal(toolPriceUsd('upscale', 1280, 720), 0.004);
    assert.equal(toolPriceUsd('upscale', 100, 100), 0.001);
    assert.equal(toolPriceUsd('cutout', 1024, 1024), TOOL_MODELS['bria-rmbg-3'].pricePerImageUsd);
    assert.equal(toolPriceUsd('cutout', 4096, 4096), 0.018);
  });

  it('turns down an upscale of a big image or of a cut-out, and a second cut-out', () => {
    assert.equal(toolRefusal('upscale', { width: 1248, height: 832 }, false), null);
    assert.equal(toolRefusal('cutout', { width: 4096, height: 4096 }, false), null);
    assert.match(toolRefusal('upscale', { width: 2048, height: 2048 }, false) ?? '', /up to about 2 megapixels/);
    assert.match(toolRefusal('upscale', { width: 3000, height: 400 }, false) ?? '', /2048|megapixels/);
    assert.ok(2048 * 2048 > UPSCALE_MAX_PIXELS);
    assert.match(toolRefusal('upscale', { width: 512, height: 512 }, true) ?? '', /Upscale the image first, then cut it out/);
    assert.match(toolRefusal('cutout', { width: 512, height: 512 }, true) ?? '', /cut-out already/);
  });

  it('sends SeedVR a factor of 2 and asks for a JPEG; RMBG-3 gets the image, and a prompt only for one thing to keep', () => {
    const up = buildToolInput('upscale', 'data:image/jpeg;base64,AAAA');
    assert.equal(up.upscale_factor, 2);
    assert.equal(up.upscale_mode, 'factor');
    assert.equal(up.output_format, 'jpg');
    assert.equal(up.sync_mode, true);
    assert.equal(up.prompt, undefined);
    assert.deepEqual(buildToolInput('cutout', 'data:image/png;base64,AAAA'), { image_url: 'data:image/png;base64,AAAA', sync_mode: true });
    assert.deepEqual(buildToolInput('cutout', 'data:image/png;base64,AAAA', 'only the white mug'), { image_url: 'data:image/png;base64,AAAA', prompt: 'only the white mug', sync_mode: true });
    assert.equal(buildToolInput('upscale', 'data:image/jpeg;base64,AAAA', 'only the mug').prompt, undefined);
  });

  it('keeps what to keep to one short line, or nothing', () => {
    assert.equal(cleanKeep('  "only the white mug."  '), 'only the white mug');
    assert.equal(cleanKeep('only the\n  woman'), 'only the woman');
    assert.equal(cleanKeep('x'), null);
    assert.equal(cleanKeep(null), null);
    assert.equal(cleanKeep('a '.repeat(100))?.length, 80);
  });

  it('says in Turkish what a cut-out keeps', () => {
    assert.equal(
      reasonIn('Cut out: Bria RMBG-3 keeps “only the mug” on a transparent background', 'tr'),
      'Kesip çıkarma: Bria RMBG-3 “only the mug” kısmını şeffaf bir arka planda bırakıyor',
    );
    assert.equal(
      reasonIn('Cut out: Bria RMBG-3 keeps the main subject on a transparent background, with no prompt', 'tr'),
      'Kesip çıkarma: Bria RMBG-3 ana konuyu şeffaf bir arka planda bırakıyor, istem olmadan',
    );
  });

  it("reads the agent's tool in the words a model might use", () => {
    assert.equal(toolWord('upscale'), 'upscale');
    assert.equal(toolWord('upscale_2x'), 'upscale');
    assert.equal(toolWord('remove_background'), 'cutout');
    assert.equal(toolWord('cut-out'), 'cutout');
    assert.equal(toolWord('edit'), null);
    assert.equal(toolWord(null), null);
    const answer = parseAgentAnswer('{"action": "edit", "target": "abc", "tool": "remove_background"}');
    assert.equal(answer.tool, 'cutout');
    assert.equal(parseAgentAnswer('{"action": "edit", "prompt": "make it night"}').tool, null);
  });

  it('tells the agent about both tools, unless the message is a marked edit', () => {
    const plain = agentSystemPrompt(1);
    assert.match(plain, /19\. Tools:/);
    assert.match(plain, /"tool": null/);
    assert.match(plain, /Bria RMBG-3 cuts out at \$0\.018, the main subject or the thing in "keep"/);
    assert.match(plain, /"tool": null, "keep": null/);
    assert.match(plain, /put that in "keep" in a few English words/);
    assert.doesNotMatch(agentSystemPrompt(1, 'off', true), /19\. Tools:/);
  });
});

describe('tools: upscale', () => {
  it('makes a new image twice the size on SeedVR2, priced first, with no router, prompt or check', async () => {
    const c = await made();
    const chatsBefore = mock.chats().length;
    const r = await tool(c.id, 'upscale');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.notEqual(r.json.id, c.id);
    // Priced from the source's size before it runs (the mock answers a quarter-size image, 256x256).
    assert.equal(r.json.creation.estimateUsd, toolPriceUsd('upscale', c.image.width, c.image.height));
    assert.equal(r.json.creation.tool.kind, 'upscale');

    const up = await finished(r.json.id);
    assert.equal(up.status, 'done', up.error);
    assert.equal(up.image.width, c.image.width * 2);
    assert.equal(up.image.height, c.image.height * 2);
    assert.equal(up.model.id, 'seedvr-upscale');
    assert.equal(up.model.label, 'SeedVR2');
    assert.equal(up.costUsd, toolPriceUsd('upscale', c.image.width, c.image.height));
    assert.deepEqual(up.tool, { kind: 'upscale', of: c.id, fromWidth: c.image.width, fromHeight: c.image.height });
    assert.equal(up.source.url, c.image.url);
    assert.equal(up.finalPrompt, '');
    assert.equal(up.prompt, c.prompt);
    assert.match(up.routeReason, /^Upscale 2x: SeedVR2/);
    assert.ok(up.notes.some((n: string) => n === `Upscaled 2x from ${c.image.width}×${c.image.height} to ${c.image.width * 2}×${c.image.height * 2}`), up.notes.join(' | '));
    // No check: there is no prompt to judge it against.
    assert.equal(up.check, null);
    // No chat model was called for it: no classifier and no critic.
    assert.equal(mock.chats().length, chatsBefore);

    const [sent] = toolSubmits();
    assert.equal(sent.path, `/${UPSCALE}`);
    assert.equal(sent.body.upscale_factor, 2);
    assert.equal(sent.body.output_format, 'jpg');
    assert.equal(sent.body.prompt, undefined);
    assert.match(String(sent.body.image_url), /^data:image\/jpeg;base64,/);

    const { res, bytes } = await bytesOf(up.image.url);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    const meta = await sharp(bytes).metadata();
    assert.equal(meta.width, c.image.width * 2);
  });

  it('returns the upscale already made when asked again, and spends nothing more', async () => {
    const c = await made();
    const first = await tool(c.id, 'upscale');
    await waitForJobs();
    const again = await tool(c.id, 'upscale');
    assert.equal(again.status, 202);
    assert.equal(again.json.id, first.json.id);
    assert.equal(toolSubmits().length, 1);
  });

  it('turns down an upscale of an image that is big already, before spending', async () => {
    const c = await made();
    await (await getDb()).update(creations).set({ width: 2048, height: 1536 }).where(eq(creations.id, c.id));
    const r = await tool(c.id, 'upscale');
    assert.equal(r.status, 409);
    assert.match(r.json.message, /2048×1536 already/);
    assert.equal(toolSubmits().length, 0);
  });

  it('writes a failed job on the image, and a 5xx costs nothing', async () => {
    const c = await made();
    fal.failTool('upscale', 500);
    const r = await tool(c.id, 'upscale');
    assert.equal(r.status, 202);
    const up = await finished(r.json.id);
    assert.equal(up.status, 'failed');
    assert.equal(up.error, 'The model had a problem. Try again.');
    assert.equal(up.costUsd, 0);
    assert.equal(up.image, null);
    // A failed one doesn't stand in the way of trying again.
    const again = await tool(c.id, 'upscale');
    assert.notEqual(again.json.id, r.json.id);
    assert.equal((await finished(again.json.id)).status, 'done');
  });
});

describe('tools: cut out', () => {
  it('keeps the subject on a transparent background, stored and downloaded as a PNG', async () => {
    const c = await made();
    const r = await tool(c.id, 'cutout');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.creation.estimateUsd, 0.018);
    const cut = await finished(r.json.id);
    assert.equal(cut.status, 'done', cut.error);
    assert.equal(cut.model.id, 'bria-rmbg-3');
    assert.equal(cut.costUsd, 0.018);
    assert.equal(cut.image.width, c.image.width);
    assert.equal(cut.tool.kind, 'cutout');
    assert.ok(cut.notes.some((n: string) => /a PNG with a transparent background/.test(n)));

    const [sent] = toolSubmits();
    assert.equal(sent.path, `/${CUTOUT}`);
    assert.deepEqual(Object.keys(sent.body).sort(), ['image_url', 'sync_mode']);

    const full = await bytesOf(cut.image.url, '?download=1');
    assert.equal(full.res.headers.get('content-type'), 'image/png');
    assert.match(full.res.headers.get('content-disposition') ?? '', /filename="dream-study-[0-9a-f]{8}\.png"/);
    const meta = await sharp(full.bytes).metadata();
    assert.equal(meta.format, 'png');
    assert.equal(meta.hasAlpha, true);
    // A corner is transparent; the middle is not.
    const { data, info } = await sharp(full.bytes).raw().toBuffer({ resolveWithObject: true });
    assert.equal(data[3], 0);
    const mid = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4 + 3;
    assert.equal(data[mid], 255);
    // The thumbnail keeps the transparency too.
    const thumb = await bytesOf(cut.image.thumbUrl);
    assert.equal((await sharp(thumb.bytes).metadata()).hasAlpha, true);
  });

  it("can't cut out a cut-out or upscale one", async () => {
    const c = await made();
    const cut = await finished((await tool(c.id, 'cutout')).json.id);
    fal.reset();
    const again = await tool(cut.id, 'cutout');
    assert.equal(again.status, 409);
    assert.match(again.json.message, /cut-out already/);
    const up = await tool(cut.id, 'upscale');
    assert.equal(up.status, 409);
    assert.match(up.json.message, /Upscale the image first/);
    assert.equal(toolSubmits().length, 0);
  });

  it('cuts out an upscale, and an edit of a cut-out starts from it on white', async () => {
    const c = await made();
    const up = await finished((await tool(c.id, 'upscale')).json.id);
    const cut = await finished((await tool(up.id, 'cutout')).json.id);
    assert.equal(cut.status, 'done');
    assert.equal(cut.image.width, up.image.width);
    fal.reset();
    const r = await call(request('/api/chat', { body: { text: 'put it on a beach', ...chips, targetId: cut.id }, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    await waitForJobs();
    const edit = fal.submits().find((s) => s.path === '/blackforestlabs/flux-3.1/fast/edit-image');
    assert.ok(edit, 'an edit was sent');
    const sent = Buffer.from(String((edit.body.image_urls as string[])[0]).split(',')[1], 'base64');
    // The transparent corner went in white, not black.
    const { data } = await sharp(sent).raw().toBuffer({ resolveWithObject: true });
    assert.ok(data[0] > 240 && data[1] > 240 && data[2] > 240, `corner is ${data[0]},${data[1]},${data[2]}`);
  });

  it('marks a content policy refusal blocked, and keeps its cost (fal may bill a 422)', async () => {
    const c = await made();
    fal.failTool('cutout', 422);
    const cut = await finished((await tool(c.id, 'cutout')).json.id);
    assert.equal(cut.status, 'blocked');
    assert.equal(cut.costUsd, 0.018);
  });
});

describe('tools: limits', () => {
  it('needs the access cookie and the image to be the visitor own', async () => {
    const c = await made();
    assert.equal((await tool(c.id, 'upscale', locked())).status, 403);
    const other = await tool(c.id, 'cutout', unlocked(OTHER));
    assert.equal(other.status, 404);
    assert.equal((await tool('no-such-id', 'upscale')).status, 404);
    assert.equal(toolSubmits().length, 0);
  });

  it('turns a tool down when the fal cap has no room for it, before anything is sent', async () => {
    const c = await made();
    // FLUX 3.1 Fast cost $0.015; a cap of $0.02 leaves less than a cut-out's $0.018.
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.02';
    try {
      const r = await tool(c.id, 'cutout');
      assert.equal(r.status, 429);
      assert.equal(r.json.error, 'budget');
      assert.match(r.json.message, /image budget is used up/);
      // An upscale ($0.001 for the mock's small image) still fits.
      assert.equal((await tool(c.id, 'upscale')).status, 202);
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
    await waitForJobs();
    assert.deepEqual(
      toolSubmits().map((s) => s.path),
      [`/${UPSCALE}`],
    );
  });

  it('counts tools in the hourly image limit', async () => {
    const c = await made();
    process.env.HOURLY_IMAGE_LIMIT = '1';
    try {
      const r = await tool(c.id, 'upscale');
      assert.equal(r.status, 429);
      assert.equal(r.json.error, 'rate_limited');
    } finally {
      process.env.HOURLY_IMAGE_LIMIT = '30';
    }
  });
});

describe('tools: in the chat', () => {
  it('runs a tool tapped on an image with no agent call, and its image is the reply', async () => {
    const first = await call(request('/api/chat', { body: { text: 'A red fox asleep in tall grass', ...chips }, cookies: unlocked() }));
    const fox = await finished(first.json.creationId);
    mock.reset();
    const r = await call(request('/api/chat', { body: { text: 'Upscale 2x', ...chips, targetId: fox.id, tool: 'upscale' }, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(agentCalls().length, 0);
    assert.equal(r.json.agent.action, 'edit');
    assert.equal(r.json.agent.text, 'Making it twice the size.');
    assert.equal(r.json.agent.creation.tool.kind, 'upscale');
    assert.equal(r.json.user.note, 'Upscale 2x of the fox');
    // The follow-ups stay those of the image before.
    assert.deepEqual(r.json.suggestions, ['Make it night', 'Try it at 16:9', 'Add a ship']);
    const up = await finished(r.json.creationId);
    assert.equal(up.status, 'done');
    assert.equal(up.image.width, fox.image.width * 2);

    // The thread shows it after a reload, and the agent knows it as an upscale.
    const view = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(view.json.messages.at(-1).creation.tool.kind, 'upscale');
    await call(request('/api/chat', { body: { text: 'what is the latest image?', ...chips }, cookies: unlocked() }));
    assert.match(JSON.stringify(agentCalls().at(-1)!.body.messages), /; upscaled 2x; done/);
  });

  it('turns a tapped tool down in the reply to the request, and stores nothing', async () => {
    const first = await call(request('/api/chat', { body: { text: 'A red fox asleep in tall grass', ...chips }, cookies: unlocked() }));
    await finished(first.json.creationId);
    const before = (await (await getDb()).select().from(chatMessages)).length;
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.02';
    try {
      const r = await call(request('/api/chat', { body: { text: 'Cut out', ...chips, targetId: first.json.creationId, tool: 'cutout' }, cookies: unlocked() }));
      assert.equal(r.status, 429);
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
    assert.equal((await (await getDb()).select().from(chatMessages)).length, before);
    assert.equal((await call(request('/api/chat', { body: { text: 'Cut out', ...chips, tool: 'cutout' }, cookies: unlocked() }))).status, 400);
  });

  it('runs the tool the agent names when asked in words, and does not check its image', async () => {
    const first = await call(request('/api/chat', { body: { text: 'A red fox asleep in tall grass', ...chips }, cookies: unlocked() }));
    await finished(first.json.creationId);
    mock.reset();
    const r = await call(request('/api/chat', { body: { text: 'cut it out please [agent-tool-word]', ...chips }, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'edit');
    const cut = await finished(r.json.creationId);
    assert.equal(cut.tool.kind, 'cutout');
    assert.equal(cut.tool.of, first.json.creationId);
    assert.equal(cut.check, null);
    assert.equal(r.json.user.note, 'Cut-out of the fox');
    // The agent was called once: no look at the result.
    assert.equal(agentCalls().filter((c) => JSON.stringify(c.body.messages).includes('cut it out please')).length, 1);
    assert.equal(mock.chats().filter((c) => JSON.stringify(c.body.messages).includes('You made an image for the visitor')).length, 0);

    // Asked to upscale the cut-out, the refusal is the reply.
    // (A cut-out of one named thing is below.)
    const up = await call(request('/api/chat', { body: { text: 'now upscale it', ...chips }, cookies: unlocked() }));
    assert.equal(up.status, 202);
    assert.equal(up.json.agent.action, 'answer');
    assert.match(up.json.agent.text, /Upscale the image first/);
  });

  it('cuts out only the thing the message names, with that as the prompt, and keeps each version apart', async () => {
    const first = await call(request('/api/chat', { body: { text: 'A red fox asleep in tall grass', ...chips }, cookies: unlocked() }));
    await finished(first.json.creationId);
    fal.reset();
    const r = await call(request('/api/chat', { body: { text: 'cut out just the fox', ...chips }, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const cut = await finished(r.json.creationId);
    assert.equal(cut.status, 'done', cut.error);
    assert.equal(cut.model.id, 'bria-rmbg-3');
    assert.equal(cut.tool.of, first.json.creationId);
    assert.equal(cut.routeReason, 'Cut out: Bria RMBG-3 keeps “only the fox” on a transparent background');
    assert.ok(cut.notes.some((n: string) => /keeping “only the fox”: a PNG with a transparent background/.test(n)), JSON.stringify(cut.notes));
    const [sent] = toolSubmits();
    assert.equal(sent.path, `/${CUTOUT}`);
    assert.equal(sent.body.prompt, 'only the fox');
    const db = await getDb();
    const [row] = await db.select().from(creations).where(eq(creations.id, cut.id));
    assert.equal(row.meta?.tool?.keep, 'only the fox');

    // The same ask again returns the same cut-out; a plain cut-out of the same image is a new one.
    const again = await call(request(`/api/creations/${first.json.creationId}/cutout`, { method: 'POST', cookies: unlocked() }));
    assert.equal(again.status, 202);
    assert.notEqual(again.json.id, cut.id);
    const plain = await finished(again.json.id);
    assert.equal(plain.routeReason, 'Cut out: Bria RMBG-3 keeps the main subject on a transparent background, with no prompt');
    const repeat = await call(request('/api/chat', { body: { text: 'cut out just the fox', ...chips, targetId: first.json.creationId }, cookies: unlocked() }));
    assert.equal(repeat.json.creationId, cut.id);
    await waitForJobs();
    assert.deepEqual(toolSubmits().map((x) => x.body.prompt ?? null), ['only the fox', null]);
  });

  it('screens a photo with the classifier before cutting it out', async () => {
    const bytes = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
    const form = new FormData();
    form.set('image', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
    form.set('text', 'remove the background');
    for (const [k, v] of Object.entries(chips)) form.set(k, v);
    const r = await call(request('/api/chat', { form, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const cut = await finished(r.json.creationId);
    assert.equal(cut.status, 'done', cut.error);
    assert.equal(cut.tool.kind, 'cutout');
    assert.equal(cut.tool.of, null);
    assert.equal(cut.image.width, 900);
    assert.equal(r.json.user.note, 'Cut-out of your photo');
    // The classifier saw the photo with the message.
    const screened = classifierCalls().find((c) => JSON.stringify(c.body.messages).includes('remove the background'));
    assert.ok(screened, 'the classifier screened the photo');
    assert.match(JSON.stringify(screened.body.messages), /data:image\/jpeg;base64/);
  });

  it('blocks a photo the classifier turns down, before fal sees it', async () => {
    const bytes = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#553377' } }).jpeg().toBuffer();
    const form = new FormData();
    form.set('image', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
    form.set('text', 'remove the background [unsafe]');
    for (const [k, v] of Object.entries(chips)) form.set(k, v);
    const r = await call(request('/api/chat', { form, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const cut = await finished(r.json.creationId);
    assert.equal(cut.status, 'blocked');
    assert.equal(cut.costUsd, 0);
    assert.equal(toolSubmits().length, 0);
  });
});
