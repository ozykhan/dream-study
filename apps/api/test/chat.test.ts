// The chat on the Create screen, over HTTP like the frontend, against the mock Singular (which
// answers agent calls with canned JSON chosen by keywords) and the mock fal.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { chatMessages, creations, llmCalls } from '../src/db/schema';
import { runApp, waitForJobs } from '../src/runtime';
import { STALE_TURN_MS, STOPPED_TURN, sweepStaleRenders } from '../src/startup';
import { call, getDb, locked, OTHER, request, setupApp, unlocked, VISITOR } from './helpers/app';
import type { MockFal } from './helpers/mock-fal';
import { defaultChat, type MockSingular } from './helpers/mock-singular';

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

async function say(text: string, extra: Record<string, unknown> = {}, cookies: Record<string, string> = unlocked()) {
  return call(request('/api/chat', { body: { text, ...chips, ...extra }, cookies }));
}

async function sayWithPhoto(text: string, fields: Record<string, string> = {}, cookies: Record<string, string> = unlocked()) {
  const bytes = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
  const form = new FormData();
  form.set('image', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
  form.set('text', text);
  for (const [k, v] of Object.entries({ ...chips, ...fields })) form.set(k, v);
  return call(request('/api/chat', { form, cookies }));
}

async function finished(id: string, cookies: Record<string, string> = unlocked()) {
  await waitForJobs();
  const r = await call(request(`/api/creations/${id}`, { cookies }));
  assert.equal(r.status, 200);
  return r.json.creation;
}

const agentCalls = () => mock.chats().filter((c) => JSON.stringify(c.body.messages).includes('You are the image agent'));
/** What the agent was sent with one call (by its place, -1 for the latest): the text, or the text and images. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const sentToAgent = (i: number): any => (agentCalls().at(i)!.body.messages as Array<{ content: unknown }>)[1].content;

describe('chat actions', () => {
  it('creates a new image from a message, through routing, and says what it sent', async () => {
    const r = await say('A red fox asleep in tall grass at golden hour');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'create');
    assert.ok(r.json.creationId);
    assert.equal(r.json.user.text, 'A red fox asleep in tall grass at golden hour');
    assert.equal(r.json.user.note, 'Realistic · 1:1 · Auto');
    assert.equal(r.json.agent.subject, 'fox');
    assert.deepEqual(r.json.suggestions, ['Make it night', 'Try it at 16:9', 'Add a ship']);

    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done');
    assert.equal(c.model.id, 'flux-3.1-fast');
    assert.match(c.routeReason, /fast model is enough/);
    // The agent's rewrite is what was routed and rendered, with the style added.
    assert.match(c.prompt, /soft natural light, rich detail/);
    assert.match(c.finalPrompt, /Photorealistic/);
    assert.equal(fal.submits()[0].body.prompt, c.finalPrompt);

    // The agent call and its check of the image are recorded, so the Singular cap counts them.
    const calls = await (await getDb()).select().from(llmCalls);
    assert.deepEqual(calls.map((x) => x.purpose).sort(), ['agent', 'agent-check', 'route']);
    assert.ok(calls.every((x) => x.costUsd > 0));
    // The agent runs on Sonnet 5.5, and so does its check; the classifier stays on Haiku 5.5.
    const modelOf = (purpose: string) => calls.find((x) => x.purpose === purpose)!.model;
    assert.equal(modelOf('agent'), 'anthropic/claude-sonnet-5.5');
    assert.equal(modelOf('agent-check'), 'anthropic/claude-sonnet-5.5');
    assert.equal(modelOf('route'), 'anthropic/claude-haiku-5.5');

    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.messages.length, 2);
    assert.equal(chat.json.messages[1].creation.status, 'done');
  });

  it('edits the latest image on fal when the message is a change to it', async () => {
    const first = await say('A lighthouse on a cliff in a storm', { aspect: '16:9' });
    const lighthouse = await finished(first.json.creationId);
    const r = await say('Make it night');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'edit');
    assert.equal(r.json.user.note, 'Edit of the lighthouse · Realistic');
    assert.equal(r.json.agent.alternative.label, 'Make a new image instead');
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.model.id, 'flux-3.1-fast-edit');
    assert.equal(c.aspect, '16:9', 'an edit keeps the shape of what it edits');
    assert.equal(c.source.url, lighthouse.image.url);
    assert.deepEqual(fal.submits().map((x) => x.path), ['/blackforestlabs/flux-3.1/fast/text-to-image', '/blackforestlabs/flux-3.1/fast/edit-image']);
  });

  it('edits an earlier image the visitor clicked, not the latest', async () => {
    const fox = await say('A red fox asleep in tall grass');
    const foxDone = await finished(fox.json.creationId);
    await finished((await say('A castle on a hill at dawn')).json.creationId);
    const r = await say('Add snow', { targetId: fox.json.creationId });
    assert.equal(r.json.agent.action, 'edit');
    assert.equal(r.json.user.note, 'Edit of the fox · Realistic');
    const c = await finished(r.json.creationId);
    assert.equal(c.source.url, foxDone.image.url);
    // The agent was told which image was clicked.
    assert.match(JSON.stringify(agentCalls().at(-1)!.body.messages), new RegExp(`Clicked image: image ${fox.json.creationId}`));
  });

  it('changes the chips without rendering when the message only names a setting', async () => {
    await finished((await say('A red fox asleep in tall grass')).json.creationId);
    mock.reset();
    fal.reset();
    const r = await say('make it 16:9');
    assert.equal(r.status, 202);
    assert.equal(r.json.agent.action, 'settings');
    assert.equal(r.json.creationId, null);
    assert.equal(r.json.chips.aspect, '16:9');
    assert.equal(r.json.chips.styleId, 'realistic');
    assert.match(r.json.agent.text, /aspect 16:9/);
    assert.equal(r.json.user.note, null);
    assert.equal(fal.submits().length, 0);
    assert.equal(agentCalls().length, 1);
    // The follow-ups for the fox stay.
    assert.deepEqual(r.json.suggestions, ['Make it night', 'Try it at 16:9', 'Add a ship']);
    // A reload shows the chips as this message left them.
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.deepEqual(chat.json.chips, { styleId: 'realistic', aspect: '16:9', model: 'auto' });
  });

  it('answers a question in words, with no render', async () => {
    const r = await say('Why not GPT Image 2?');
    assert.equal(r.json.agent.action, 'answer');
    assert.match(r.json.agent.text, /fiddly objects/);
    assert.equal(r.json.creationId, null);
    assert.equal(r.json.agent.creation, null);
    await waitForJobs();
    assert.equal(fal.submits().length, 0);
    const calls = await (await getDb()).select().from(llmCalls);
    assert.deepEqual(
      calls.map((x) => x.purpose),
      ['agent'],
    );
  });

  it('offers the other reading as one tap, and takes it when tapped', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    const r = await say('A lighthouse on a cliff in a storm');
    assert.equal(r.json.agent.action, 'create');
    assert.match(r.json.agent.text, /new image rather than an edit/);
    assert.deepEqual(r.json.agent.alternative, {
      action: 'edit',
      label: 'Edit the fox instead',
      text: 'A lighthouse on a cliff in a storm',
      targetId: fox.json.creationId,
    });
    await finished(r.json.creationId);
    const tapped = await say(r.json.agent.alternative.text, { action: 'edit', targetId: r.json.agent.alternative.targetId });
    assert.equal(tapped.json.agent.action, 'edit');
    assert.equal(tapped.json.agent.alternative, null);
    const c = await finished(tapped.json.creationId);
    assert.equal(c.model.provider, 'fal');
  });
});

describe('chat edits and photos', () => {
  it("refuses to edit someone else's creation, before spending", async () => {
    const theirs = await say('A red fox asleep in tall grass', {}, unlocked(OTHER));
    await finished(theirs.json.creationId, unlocked(OTHER));
    mock.reset();
    fal.reset();
    const r = await say('Make it night', { targetId: theirs.json.creationId });
    assert.equal(r.status, 404);
    assert.equal(mock.requests.length, 0);
    assert.equal(fal.requests.length, 0);
    // Nothing was stored for the refused message.
    const mine = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(mine.json.messages.length, 0);
  });

  it("ignores a target the agent made up and edits the visitor's latest image", async () => {
    const fox = await finished((await say('A red fox asleep in tall grass')).json.creationId);
    const r = await say('Make it night [agent-stranger]');
    assert.equal(r.json.agent.action, 'edit');
    const c = await finished(r.json.creationId);
    assert.equal(c.source.url, fox.image.url);
  });

  it('edits an attached photo on fal, in the shape of the photo', async () => {
    const r = await sayWithPhoto('Turn it into a night scene', { styleId: 'none' });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'edit');
    assert.ok(r.json.user.photo?.thumbUrl, 'the user message keeps the photo');
    assert.equal(r.json.user.note, 'Edit of your photo');
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.model.id, 'flux-3.1-fast-edit');
    assert.equal(c.aspect, '3:2');
    assert.equal(c.source.url, r.json.user.photo.url);
  });

  it('refuses a photo when fal is not set up, and a file that is not an image, before spending', async () => {
    const notImage = new FormData();
    notImage.set('image', new File([new Uint8Array(Buffer.from('plain text'))], 'x.jpg', { type: 'image/jpeg' }));
    notImage.set('text', 'Make it night');
    assert.equal((await call(request('/api/chat', { form: notImage, cookies: unlocked() }))).status, 415);
    const before = process.env.FAL_KEY;
    process.env.FAL_KEY = '';
    try {
      assert.equal((await sayWithPhoto('Make it night')).status, 501);
    } finally {
      process.env.FAL_KEY = before;
    }
    assert.equal(mock.requests.length, 0);
    assert.equal(fal.requests.length, 0);
  });

  it('turns every message away when fal is off, since nothing can be made, before the agent call', async () => {
    await finished((await say('A red fox asleep in tall grass')).json.creationId);
    mock.reset();
    const before = process.env.FAL_KEY;
    process.env.FAL_KEY = '';
    try {
      const r = await say('Make it night');
      assert.equal(r.status, 501);
      assert.match(r.json.message, /Making images is off/);
      assert.equal(mock.requests.length, 0);
    } finally {
      process.env.FAL_KEY = before;
    }
  });

  it('stops before the agent call when the image budget has no room for an edit', async () => {
    await finished((await say('A red fox asleep in tall grass')).json.creationId);
    // After the fox ($0.015), $0.035 is left. Since 2026-12-09 an edit (Auto counts Nano Banana 3, $0.045)
    // costs no more than the new image held before the agent call (GPT Image 2.6, $0.05), so the
    // message stops there, with nothing spent on the agent.
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.05';
    try {
      mock.reset();
      const r = await say('Make it night');
      assert.equal(r.status, 429, JSON.stringify(r.json));
      assert.match(r.json.message, /image budget/);
      assert.equal(mock.requests.length, 0);
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
  });
});

// From a friend's test on 2026-12-05, in Turkish on a phone: the agent couldn't see a photo she sent,
// couldn't go back to it, mixed languages, and one photo edit went ahead without the safety check.
describe('photos, language and slow starts', () => {
  const userContent = (call: { body: Record<string, unknown> }) =>
    (call.body.messages as Array<{ role: string; content: unknown }>).find((m) => m.role === 'user')!.content;

  it('shows the agent the photo, and edits a photo sent earlier when a later message means it', async () => {
    const first = await sayWithPhoto('Make this cartoon style, in space', { styleId: 'none' });
    assert.equal(first.status, 202, JSON.stringify(first.json));
    const parts = userContent(agentCalls()[0]) as Array<{ type: string; image_url?: { url: string } }>;
    assert.ok(Array.isArray(parts), 'the photo goes with the message');
    assert.match(parts.find((p) => p.type === 'image_url')!.image_url!.url, /^data:image\/jpeg;base64,/);
    await finished(first.json.creationId);
    // A new image in between, so the photo is not the latest image.
    await finished((await say('A lighthouse on a cliff')).json.creationId);
    mock.reset();
    fal.reset();

    const again = await say('Now do the photo I sent in watercolour');
    assert.equal(again.status, 202, JSON.stringify(again.json));
    assert.equal(again.json.agent.action, 'edit');
    assert.equal(again.json.user.note, 'Edit of your photo · Watercolour');
    const text = String(userContent(agentCalls()[0]));
    assert.match(text, /^Photos sent earlier: photo photo-1 the visitor sent \("blue test card"; 3:2\)$/m);
    assert.match(text, /^visitor \(with photo photo-1, "blue test card"\): Make this cartoon style, in space$/m);
    const c = await finished(again.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.source.url, first.json.user.photo.url);
    assert.equal(c.aspect, '3:2');
  });

  it('writes its own lines in Turkish for a message in Turkish', async () => {
    const r = await say('Bana gri bir kedi çiz');
    const c = await finished(r.json.creationId);
    assert.equal(c.routeReason, 'Ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli');
    const system = String((agentCalls()[0].body.messages as Array<{ content: unknown }>)[0].content);
    assert.match(system, /write "reply" and "suggestions" in the language of the visitor's message/);
    const down = await say('Bana bir çaydanlık çiz [agent-down]');
    assert.match(down.json.agent.text, /^Bunu planlayamadım/);
    // English stays English.
    const en = await finished((await say('A grey cat on a windowsill')).json.creationId);
    assert.equal(en.routeReason, 'No fiddly objects or groups of people, so the fast model is enough');
  });

  it("keeps the thread's language for a short message, and takes the agent's word for it", async () => {
    await finished((await say('Bana gri bir kedi çiz')).json.creationId);
    const short = await finished((await say('Kumsal')).json.creationId);
    assert.equal(short.routeReason, 'Ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli');
    // A thread of its own: the message shows no language, the agent says Turkish.
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    const own = await say('Sunset over Kumsal [lang-tr]');
    const named = await finished(own.json.creationId);
    assert.equal(named.routeReason, 'Ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli');
  });

  it('edits the latest image when the agent is down and the message asks for a change', async () => {
    const fox = await finished((await say('A red fox asleep in tall grass')).json.creationId);
    const r = await say('make his fur white [agent-down]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'edit');
    assert.match(r.json.agent.text, /as a change to the last image/);
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.source.url, fox.image.url);
  });

  it("doesn't edit a photo when the safety check never answers, after asking it twice", async () => {
    const r = await sayWithPhoto('Turn it into a night scene [router-down]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'failed');
    assert.match(c.error, /safety check didn't answer, so this edit wasn't made\. Nothing was charged/);
    assert.equal(c.costUsd, 0);
    assert.equal(fal.submits().length, 0);
    const routes = (await (await getDb()).select().from(llmCalls)).filter((x) => x.purpose === 'route');
    assert.equal(routes.length, 2);
  });

  it('edits once the safety check answers on its second try', async () => {
    const c = await finished((await sayWithPhoto('Turn it into a night scene [router-once]')).json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.routeSource, 'classifier');
  });

  it('says it is waiting for the model while fal keeps the render queued, and keeps the wait', async () => {
    // With no time left for a check, the message doesn't wait for its render, so the page sees it queued.
    process.env.AGENT_DEADLINE_MS = '15000';
    const r = await say('A red fox in the snow [queued:1200] [slow:100]').finally(() => delete process.env.AGENT_DEADLINE_MS);
    let waiting = false;
    for (let i = 0; i < 60 && !waiting; i++) {
      const v = (await call(request(`/api/creations/${r.json.creationId}`, { cookies: unlocked() }))).json.creation;
      waiting = v.status === 'running' && v.waiting === true;
      if (!waiting) await new Promise((done) => setTimeout(done, 20));
    }
    assert.ok(waiting, 'shown as waiting while fal has not started');
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.waiting, false);
    const [row] = (await (await getDb()).select().from(creations)).filter((x) => x.id === c.id);
    assert.ok(typeof row.meta?.queuedMs === 'number' && row.meta.queuedMs >= 1000, JSON.stringify(row.meta));
  });
});

describe('chat fallbacks and safety', () => {
  it("falls back to the visitor's own words and the chips when the agent's answer can't be read", async () => {
    const r = await say('A teapot on a windowsill [agent-garbage]', { styleId: 'anime', aspect: '4:3' });
    assert.equal(r.status, 202);
    assert.equal(r.json.agent.action, 'create');
    assert.match(r.json.agent.text, /as you wrote them/);
    const c = await finished(r.json.creationId);
    assert.equal(c.prompt, 'A teapot on a windowsill [agent-garbage]');
    assert.equal(c.style.id, 'anime');
    assert.equal(c.aspect, '4:3');
  });

  it('falls back the same way when the agent is down', async () => {
    const r = await say('A teapot on a windowsill [agent-down]');
    assert.equal(r.json.agent.action, 'create');
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done');
    const calls = await (await getDb()).select().from(llmCalls);
    assert.ok(calls.some((x) => x.purpose === 'agent' && !x.ok && x.costUsd === 0));
  });

  it('turns down a message the word rules block, without calling the agent', async () => {
    const r = await say('A nude portrait');
    assert.equal(r.status, 202);
    assert.equal(r.json.agent.action, 'answer');
    assert.match(r.json.agent.text, /can't be made here/);
    assert.equal(mock.requests.length, 0);
  });

  it("checks the agent's rewritten prompt like a typed one", async () => {
    const r = await say('A marble statue [agent-unsafe]');
    assert.equal(r.json.agent.action, 'answer');
    assert.match(r.json.agent.text, /can't be made here \(sexual content\)/);
    assert.equal(r.json.creationId, null);
    assert.equal(fal.submits().length, 0);
  });

  it('starts one image per message, whatever the agent asks for', async () => {
    const r = await say('Four versions of a robot [agent-many]');
    assert.equal(r.status, 202);
    await waitForJobs();
    assert.equal((await (await getDb()).select().from(creations)).length, 1);
    assert.equal(fal.submits().length, 1);
  });

  it('refuses a locked visitor before spending, and keeps their chat behind the code too', async () => {
    const r = await say('A red fox asleep in tall grass', {}, locked());
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'locked');
    assert.equal(mock.requests.length, 0);
    const chat = await call(request('/api/chat', { cookies: locked() }));
    assert.equal(chat.status, 403);
    const mine = await call(request('/api/chat', { cookies: unlocked() }));
    assert.deepEqual(mine.json, { messages: [], suggestions: [], chips: null, thread: 1, board: null });
  });

  it('checks the message', async () => {
    assert.equal((await say('   ')).status, 400);
    const long = await say('x'.repeat(1001));
    assert.equal(long.status, 400);
    assert.match(long.json.message, /1,000 characters/);
    assert.equal((await say('A fox', { aspect: '5:4' })).status, 400);
    assert.equal(mock.requests.length, 0);
  });
});

describe('chat limits', () => {
  it('stops at the daily image cap (fal) before the agent call', async () => {
    // Less than one image on the dearer model ($0.05).
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.04';
    try {
      const r = await say('A red fox asleep in tall grass');
      assert.equal(r.status, 429);
      assert.equal(r.json.error, 'budget');
      assert.match(r.json.message, /image budget/);
      assert.equal(mock.requests.length, 0);
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
  });

  it('stops at the daily chat cap (Singular) before the agent call', async () => {
    process.env.DAILY_SPEND_CAP_USD = '0.002';
    try {
      const r = await say('A red fox asleep in tall grass');
      assert.equal(r.status, 429);
      assert.equal(r.json.error, 'budget');
      assert.match(r.json.message, /budget for the chat model/);
      assert.equal(mock.requests.length, 0);
    } finally {
      process.env.DAILY_SPEND_CAP_USD = '2';
    }
  });

  it('stops at the hourly image limit before the agent call', async () => {
    process.env.HOURLY_IMAGE_LIMIT = '1';
    try {
      assert.equal((await say('A red fox asleep in tall grass')).status, 202);
      await waitForJobs();
      mock.reset();
      const r = await say('Why not GPT Image 2?');
      assert.equal(r.status, 429);
      assert.equal(r.json.error, 'rate_limited');
      assert.equal(mock.requests.length, 0);
    } finally {
      process.env.HOURLY_IMAGE_LIMIT = '30';
    }
  });

  it('stops at the hourly message limit before the agent call', async () => {
    process.env.HOURLY_MESSAGE_LIMIT = '2';
    try {
      assert.equal((await say('Why not GPT Image 2?')).status, 202);
      assert.equal((await say('What does Auto do?')).status, 202);
      mock.reset();
      const third = await say('How long does an image take?');
      assert.equal(third.status, 429);
      assert.match(third.json.message, /2 messages this hour/);
      assert.equal(mock.requests.length, 0);
      // Another browser still can.
      assert.equal((await say('Why not GPT Image 2?', {}, unlocked(OTHER))).status, 202);
    } finally {
      delete process.env.HOURLY_MESSAGE_LIMIT;
    }
  });
});

describe('chat conversations', () => {
  it('starts a new conversation and keeps the old images in the gallery', async () => {
    const r = await say('A red fox asleep in tall grass');
    await finished(r.json.creationId);
    assert.equal((await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }))).status, 200);
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.deepEqual(chat.json, { messages: [], suggestions: [], chips: null, thread: 2, board: null });
    // A second reset of an empty conversation writes nothing.
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    const starts = (await (await getDb()).select().from(chatMessages)).filter((m) => m.role === 'start');
    assert.equal(starts.length, 1);
    const mine = await call(request('/api/creations', { cookies: unlocked() }));
    assert.equal(mine.json.creations.length, 1);

    const next = await say('A castle on a hill at dawn');
    assert.equal(next.json.agent.action, 'create');
    assert.equal(next.json.agent.alternative, null, 'the fox belongs to the old conversation');
    const after = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(after.json.messages.length, 2);
  });

  it('lists the threads by their first message, the latest first, and opens an earlier one', async () => {
    await finished((await say('A red fox asleep in tall grass')).json.creationId);
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    const castle = await say('A castle on a hill at dawn');
    assert.equal(castle.json.thread, 2);
    await finished(castle.json.creationId);

    const list = await call(request('/api/chat/threads', { cookies: unlocked() }));
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.json.threads.map((t: { id: number; title: string }) => [t.id, t.title]),
      [
        [2, 'A castle on a hill at dawn'],
        [1, 'A red fox asleep in tall grass'],
      ],
    );
    assert.ok(!Number.isNaN(Date.parse(list.json.threads[0].updatedAt)));

    const first = await call(request('/api/chat?thread=1', { cookies: unlocked() }));
    assert.equal(first.json.thread, 1);
    assert.equal(first.json.messages[0].text, 'A red fox asleep in tall grass');
    // Opening a thread only reads it: the current one is still the castle.
    const current = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(current.json.thread, 2);
    assert.equal(current.json.messages[0].text, 'A castle on a hill at dawn');
  });

  it('sends to an earlier thread, which then comes back to the top, and starts new threads after it', async () => {
    await finished((await say('A red fox asleep in tall grass')).json.creationId);
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    await finished((await say('A castle on a hill at dawn')).json.creationId);

    const r = await say('make it 16:9', { thread: '1' });
    assert.equal(r.status, 202);
    assert.equal(r.json.thread, 1);
    assert.equal(r.json.agent.action, 'settings');
    const back = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(back.json.thread, 1);
    assert.equal(back.json.messages.length, 4);
    const list = await call(request('/api/chat/threads', { cookies: unlocked() }));
    assert.deepEqual(
      list.json.threads.map((t: { id: number }) => t.id),
      [1, 2],
    );

    // New thread: number 3, and a second press while it is empty writes nothing.
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    const fresh = await call(request('/api/chat', { cookies: unlocked() }));
    assert.deepEqual(fresh.json, { messages: [], suggestions: [], chips: null, thread: 3, board: null });
    // Leaving the empty thread for an earlier one, then pressing New thread, reuses number 3.
    await say('Why not GPT Image 2?', { thread: '2' });
    await call(request('/api/chat', { method: 'DELETE', cookies: unlocked() }));
    assert.equal((await call(request('/api/chat', { cookies: unlocked() }))).json.thread, 3);
    const starts = (await (await getDb()).select().from(chatMessages)).filter((m) => m.role === 'start');
    assert.deepEqual(starts.map((m) => m.conversation).sort(), [2, 3, 3]);
  });

  it("sends a thread number that isn't the visitor's to their current thread", async () => {
    await say('Why not GPT Image 2?');
    const r = await say('And FLUX.2?', { thread: '99' });
    assert.equal(r.json.thread, 1);
    const other = await call(request('/api/chat?thread=1', { cookies: unlocked(OTHER) }));
    assert.equal(other.json.messages.length, 0);
    const none = await call(request('/api/chat/threads', { cookies: unlocked(OTHER) }));
    assert.deepEqual(none.json.threads, []);
  });

  it("keeps each browser's conversation to itself", async () => {
    await say('Why not GPT Image 2?');
    const other = await call(request('/api/chat', { cookies: unlocked(OTHER) }));
    assert.equal(other.json.messages.length, 0);
    const mine = await call(request('/api/chat', { cookies: unlocked(VISITOR) }));
    assert.equal(mine.json.messages.length, 2);
  });
});

describe('directions', () => {
  const lastAgentCall = () => String((agentCalls().at(-1)!.body.messages as Array<{ content: unknown }>)[1].content);

  it('renders a brief as three named routes side by side, each through routing', async () => {
    const r = await say('Three directions for a poster of a tea shop', { aspect: '3:4' });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    // Pages from before directions only know four actions, so a set reads as "create" with its routes beside it.
    assert.equal(r.json.agent.action, 'create');
    assert.equal(r.json.creationId, null);
    assert.equal(r.json.agent.creation, null);
    assert.deepEqual(r.json.agent.directions.map((d: { name: string }) => d.name), ['Quiet morning', 'Bold graphic', 'Night market']);
    assert.match(r.json.agent.directions[0].idea, /calm/);
    assert.ok(r.json.agent.directions.every((d: { picked: boolean }) => !d.picked));
    assert.equal(r.json.user.note, '3 directions · Realistic · 3:4 · Auto');
    assert.deepEqual(r.json.suggestions, ['Three bolder routes', 'Try them at 16:9', 'Make them warmer']);
    // Each route has its spec, and one is the agent's pick, with why.
    assert.deepEqual(r.json.agent.directions[0].spec, { palette: ['#f4efe6', '#cfdad3', '#8fa89b', '#2f3b33'], light: 'Pale morning light, soft shadows', composition: 'Subject low, empty space above', type: 'none' });
    assert.deepEqual(r.json.agent.directions.map((d: { recommended?: boolean }) => d.recommended ?? false), [false, true, false]);
    assert.equal(r.json.agent.directions[1].why, 'Bold graphic reads fastest for this brief.');
    assert.equal(r.json.agent.directions[0].why, undefined);

    await waitForJobs();
    const made = await (await getDb()).select().from(creations);
    assert.equal(made.length, 3);
    assert.ok(made.every((c) => c.status === 'done' && c.aspect === '3:4' && c.model === 'flux-3.1-fast'));
    assert.equal(fal.submits().length, 3);
    assert.ok(fal.submits().some((s) => /flat colour blocks/.test(String(s.body.prompt))));
    // One agent call, and one routing call and one check per route.
    const calls = await (await getDb()).select().from(llmCalls);
    assert.deepEqual(calls.map((x) => x.purpose).sort(), ['agent', 'review', 'review', 'review', 'route', 'route', 'route']);

    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.messages[1].directions.length, 3);
    assert.ok(chat.json.messages[1].directions.every((d: { creation: { status: string } }) => d.creation.status === 'done'));
    // The routes are in the Gallery like any other image.
    const gallery = await call(request('/api/creations', { cookies: unlocked() }));
    assert.equal(gallery.json.creations.length, 3);
  });

  it('takes the Directions switch as the visitor\'s choice, and the number the message names', async () => {
    const r = await say('A poster of a tea shop', { action: 'directions' });
    assert.equal(r.json.agent.directions.length, 3);
    assert.match(lastAgentCall(), /^The visitor chose: a set of directions$/m);
    await waitForJobs();
    const two = await say('Two options for a jazz night flyer');
    assert.equal(two.json.agent.directions.length, 2);
    assert.equal(two.json.user.note, '2 directions · Realistic · 1:1 · Auto');
    await waitForJobs();
    // Three is the most a set can have: an answer with four routes renders its first three.
    const four = await say('Four options for a bakery label');
    assert.equal(four.json.agent.directions.length, 3);
    await waitForJobs();
    assert.equal((await (await getDb()).select().from(creations)).length, 8);
  });

  it('offers three routes for an open brief on its own, with no question first, and makes one image of the next request', async () => {
    const r = await say('A poster for a small tea brand, calm and premium', { aspect: '3:4' });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.deepEqual(r.json.agent.directions.map((d: { name: string }) => d.name), ['Quiet morning', 'Bold graphic', 'Night market']);
    assert.equal(r.json.agent.text, 'Three routes to choose from: one calm, one graphic, one busy.');
    assert.equal(r.json.user.note, '3 directions · Realistic · 3:4 · Auto');
    // The agent was told it may offer them, and nothing was asked first.
    const first = agentCalls().at(-1)!.body.messages as Array<{ content: unknown }>;
    assert.match(String(first[0].content), /\n16\. Offering directions: /);
    assert.match(String(first[1].content), /^Images per request: not asked yet$/m);
    const row = (await (await getDb()).select().from(chatMessages)).find((m) => m.role === 'agent')!;
    assert.equal(row.meta?.offered, true);
    await waitForJobs();
    assert.equal(fal.submits().length, 3);

    // The offer doesn't make the thread want three of everything: the next request is one image.
    const fox = await say('A red fox asleep in tall grass');
    assert.match(lastAgentCall(), /^Images per request: one unless the message asks for more; the visitor has not said, and the last set was one you offered$/m);
    assert.equal(fox.json.agent.directions, null);
    assert.ok(fox.json.creationId);
    await waitForJobs();

    // A set asked for in words does set the count, as before.
    await say('Three directions for a jazz night flyer');
    await waitForJobs();
    const after = await say('Why not GPT Image 2?');
    assert.equal(after.status, 202);
    assert.match(lastAgentCall(), /^Images per request: 3, as in the last request$/m);
    const rows = await (await getDb()).select().from(chatMessages);
    assert.equal(rows.filter((m) => m.meta?.offered).length, 1);
  });

  it('turns an offer it does not allow into one image: a change to a clicked image, or the pick when the limits fit one', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    fal.reset();
    const r = await say('Make it feel more premium [agent-offers]', { targetId: fox.json.creationId });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    // With a clicked image the agent isn't told it may offer routes, and a set it sends anyway is one edit.
    assert.doesNotMatch(String((agentCalls().at(-1)!.body.messages as Array<{ content: unknown }>)[0].content), /Offering directions/);
    assert.equal(r.json.agent.action, 'edit');
    assert.equal(r.json.agent.directions, null);
    assert.equal(r.json.agent.text, '');
    const edit = await finished(r.json.creationId);
    assert.match(edit.prompt, /flat colour blocks/);
    assert.equal(fal.submits().length, 1);

    // One image fits this hour, three don't: the offered set becomes the image of the route the agent would go with.
    await (await getDb()).delete(chatMessages);
    await (await getDb()).delete(creations);
    fal.reset();
    process.env.HOURLY_IMAGE_LIMIT = '1';
    try {
      const tight = await say('A poster for a small tea brand, calm and premium');
      assert.equal(tight.status, 202, JSON.stringify(tight.json));
      assert.equal(tight.json.agent.directions, null);
      assert.equal(tight.json.agent.action, 'create');
      const one = await finished(tight.json.creationId);
      assert.match(one.prompt, /flat colour blocks/);
      assert.equal(fal.submits().length, 1);
    } finally {
      process.env.HOURLY_IMAGE_LIMIT = '30';
    }
  });

  it('goes with a route without a model call or a render, and writes the next images in it', async () => {
    const set = await say('Three directions for a poster of a tea shop');
    await waitForJobs();
    const bold = set.json.agent.directions[1];
    mock.reset();
    fal.reset();
    const pick = await say('anything', { pick: bold.creation.id });
    assert.equal(pick.status, 202, JSON.stringify(pick.json));
    assert.equal(pick.json.user.text, 'Go with "Bold graphic"');
    assert.equal(pick.json.agent.action, 'answer');
    assert.match(pick.json.agent.text, /^Going with "Bold graphic"/);
    assert.deepEqual(pick.json.suggestions, ['Three more frames', 'Show a close detail', 'Try it at 16:9']);
    assert.equal(mock.requests.length, 0);
    assert.equal(fal.submits().length, 0);

    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.deepEqual(chat.json.messages[1].directions.map((d: { picked: boolean }) => d.picked), [false, true, false]);

    // A new image follows the route, and the agent was told which.
    const next = await say('A teapot on a wooden counter');
    assert.match(lastAgentCall(), /^Chosen direction: "Bold graphic", Flat colour blocks make it read from across the street\.; prompt of its image "a poster of a tea shop, flat colour blocks/m);
    const teapot = await finished(next.json.creationId);
    assert.match(teapot.prompt, /in the route Bold graphic/);

    // A change with no image named goes to the route's image, not the last of the set.
    await say('go', { pick: set.json.agent.directions[0].creation.id });
    const dark = await say('Make it night');
    assert.equal(dark.json.agent.action, 'edit');
    assert.equal(dark.json.user.note, 'Edit of the Quiet morning · Realistic');
    await finished(dark.json.creationId);
  });

  it('writes a set of frames inside the chosen route', async () => {
    const set = await say('Three directions for a poster of a tea shop');
    await waitForJobs();
    await say('go', { pick: set.json.agent.directions[0].creation.id });
    const frames = await say('Three more frames');
    assert.deepEqual(frames.json.agent.directions.map((d: { name: string }) => d.name), ['Wide scene', 'Close detail', 'In use']);
    await waitForJobs();
    assert.ok(fal.submits().slice(-3).every((s) => /in the route Quiet morning/.test(String(s.body.prompt))));
    // The pick still stands: it is of the first set, and the new frames wait for their own.
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.deepEqual(chat.json.messages[1].directions.map((d: { picked: boolean }) => d.picked), [true, false, false]);
  });

  it('asks which route when a change names none, and edits the one it names', async () => {
    const set = await say('Three directions for a poster of a tea shop');
    await waitForJobs();
    fal.reset();
    const vague = await say('Make it warmer');
    assert.equal(vague.json.agent.action, 'answer');
    assert.equal(vague.json.agent.text, 'Which one should change?');
    // The routes are the answers to tap, and they take the place of the follow-ups.
    assert.deepEqual(vague.json.agent.options, ['Quiet morning', 'Bold graphic', 'Night market']);
    assert.deepEqual(vague.json.suggestions, []);
    assert.equal(vague.json.creationId, null);
    assert.equal(fal.submits().length, 0);

    const named = await say('Make the second one warmer');
    assert.equal(named.json.agent.action, 'edit');
    assert.match(named.json.user.note, /^Edit of the Bold graphic/);
    await finished(named.json.creationId);
    // A clicked route needs no name.
    const clicked = await say('Make it night', { targetId: set.json.agent.directions[2].creation.id });
    assert.equal(clicked.json.agent.action, 'edit');
    assert.match(clicked.json.user.note, /^Edit of the Night market/);
  });

  it("refuses a pick that is not one of the thread's routes, before anything is stored", async () => {
    const mine = await say('A red fox asleep in tall grass');
    await waitForJobs();
    // A plain image is not a route.
    const plain = await say('go', { pick: mine.json.creationId });
    assert.equal(plain.status, 404);
    const set = await say('Three directions for a poster of a tea shop', {}, unlocked(OTHER));
    await waitForJobs();
    const theirs = await say('go', { pick: set.json.agent.directions[0].creation.id });
    assert.equal(theirs.status, 404);
    assert.match(theirs.json.message, /No such direction/);
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.messages.length, 2);
  });

  it('makes one image when the agent gives a single route, or is down', async () => {
    const one = await say('Directions for a tea shop poster [agent-one-route]');
    assert.equal(one.json.agent.directions, null);
    assert.ok(one.json.creationId);
    const c = await finished(one.json.creationId);
    assert.match(c.prompt, /pale morning light/);
    const down = await say('A tea shop poster [agent-down]', { action: 'directions' });
    assert.equal(down.status, 202);
    assert.equal(down.json.agent.directions, null);
    assert.ok(down.json.creationId);
    await waitForJobs();
    assert.equal((await (await getDb()).select().from(creations)).length, 2);
  });

  it('leaves out a route the word rules block and renders the rest', async () => {
    const r = await say('Three directions for a tea shop poster [agent-unsafe-route]');
    assert.equal(r.status, 202);
    assert.deepEqual(r.json.agent.directions.map((d: { name: string }) => d.name), ['Quiet morning', 'Night market']);
    // The agent's pick was the route left out: no other route takes its mark.
    assert.ok(r.json.agent.directions.every((d: { recommended?: boolean }) => !d.recommended));
    await waitForJobs();
    assert.equal(fal.submits().length, 2);
  });

  it('renders the routes that arrived whole when the agent answer is cut off at the token limit', async () => {
    const { fakeAgent: answerOf, defaultChat } = await import('./helpers/mock-singular');
    mock.onChat((body) => {
      const messages = body.messages as Array<{ role: string; content: unknown }>;
      if (!String(messages[0].content).includes('You are the image agent')) return defaultChat(body);
      const full = answerOf(String(messages[1].content)).replace(/^[^{]*/, '');
      // Cut in the third route's prompt, as a real answer was on 2026-12-06.
      const content = full.slice(0, full.indexOf('"Night market"') + 80);
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content }, finish_reason: 'length' }], usage: { prompt_tokens: 3000, completion_tokens: 4000 } } };
    });
    const r = await say('Three directions for a poster of a tea shop');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.deepEqual(r.json.agent.directions.map((d: { name: string }) => d.name), ['Quiet morning', 'Bold graphic']);
    assert.ok(r.json.agent.directions[0].spec);
    assert.equal(r.json.agent.text, 'Three routes: one calm, one graphic, one busy.');
    await waitForJobs();
    assert.equal(fal.submits().length, 2);
  });

  it('shows a set without a spec or a pick when the agent gives none', async () => {
    const r = await say('Three directions for a tea shop poster [agent-no-spec] [agent-no-pick]');
    assert.equal(r.json.agent.directions.length, 3);
    assert.ok(r.json.agent.directions.every((d: { recommended?: boolean; spec?: unknown }) => d.recommended === undefined && d.spec === undefined));
  });

  it('counts the whole set against the limits: before the agent call with the switch, and before any render otherwise', async () => {
    process.env.HOURLY_IMAGE_LIMIT = '2';
    try {
      const switched = await say('A poster of a tea shop', { action: 'directions' });
      assert.equal(switched.status, 429);
      assert.equal(switched.json.error, 'rate_limited');
      assert.equal(mock.requests.length, 0);
      // Asked for in words, the agent is called (one image would fit), and the set is turned down whole.
      const asked = await say('Three directions for a poster of a tea shop');
      assert.equal(asked.status, 202);
      assert.equal(asked.json.agent.action, 'answer');
      assert.equal(asked.json.agent.directions, null);
      assert.match(asked.json.agent.text, /2 images this hour/);
      await waitForJobs();
      assert.equal(fal.submits().length, 0);
      assert.equal((await (await getDb()).select().from(creations)).length, 0);
    } finally {
      process.env.HOURLY_IMAGE_LIMIT = '30';
    }
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.15';
    try {
      // Auto counts each route at the dearer model until routing has picked: three don't fit under 15 cents, one does.
      const r = await say('A poster of a tea shop', { action: 'directions' });
      assert.equal(r.status, 429);
      assert.equal(r.json.error, 'budget');
      assert.equal(mock.requests.length, 1, 'only the earlier agent call');
      assert.equal((await say('A poster of a tea shop')).status, 202);
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
  });

  it('keeps a set for a photo or a locked visitor from starting', async () => {
    const r = await say('Three directions for a poster of a tea shop', {}, locked());
    assert.equal(r.status, 403);
    const photo = await sayWithPhoto('Make it sunnier', { action: 'directions' }, locked());
    assert.equal(photo.status, 403);
    assert.equal(fal.submits().length, 0);
  });
});

describe('the agent asks, makes takes and looks', () => {
  it('makes takes of a photo with the switch on: three edits of it, side by side', async () => {
    const r = await sayWithPhoto('Make it sunnier', { action: 'directions' });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'create');
    assert.equal(r.json.agent.takes, true);
    assert.deepEqual(r.json.agent.directions.map((d: { name: string }) => d.name), ['Light touch', 'Clear change', 'Bold change']);
    assert.equal(r.json.user.note, '3 takes of your photo');
    await waitForJobs();
    const edits = fal.submits();
    assert.equal(edits.length, 3);
    // Each take is an edit of the photo itself, with its own instruction.
    assert.ok(edits.every((e) => /\/edit(-image)?$/.test(e.path) && Array.isArray(e.body.image_urls) && e.body.image_urls.length === 1));
    assert.deepEqual(edits.map((e) => String(e.body.prompt).match(/, (\w+), keep/)?.[1]).sort(), ['boldly', 'clearly', 'subtly']);
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    const takes = chat.json.messages[1].directions;
    assert.ok(takes.every((d: { creation: { status: string; source: unknown } }) => d.creation.status === 'done' && d.creation.source));

    // Going with a take makes it the image later changes apply to; the thread follows no route.
    fal.reset();
    const pick = await say('go', { pick: takes[1].creation.id });
    assert.equal(pick.json.agent.text, 'Going with "Clear change". Changes now apply to it.');
    assert.deepEqual(pick.json.suggestions, ['Three more takes', 'Make it brighter', 'Try it at 16:9']);
    const next = await say('Make it night');
    assert.doesNotMatch(sentToAgent(-1), /Chosen direction/);
    assert.match(next.json.user.note, /^Edit of the Clear change/);
    assert.equal(next.json.agent.action, 'edit');
  });

  it('makes takes of a change to the latest image, and counts the whole set against the limits first', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    fal.reset();
    const r = await say('Make it night, in two takes');
    assert.equal(r.json.agent.takes, true);
    assert.equal(r.json.agent.directions.length, 2);
    assert.equal(r.json.user.note, '2 takes of the fox');
    await waitForJobs();
    assert.deepEqual(fal.submits().map((x) => x.path), ['/blackforestlabs/flux-3.1/fast/edit-image', '/blackforestlabs/flux-3.1/fast/edit-image']);

    // Two takes on the fast edit model are $0.03: with $0.025 left today, none starts.
    const db = await getDb();
    await db.delete(chatMessages);
    const again = await say('A red fox asleep in tall grass');
    await finished(again.json.creationId);
    fal.reset();
    const before = process.env.FAL_DAILY_SPEND_CAP_USD;
    const spent = Number((await call(request('/api/budget', { cookies: unlocked() }))).json.spentUsd);
    process.env.FAL_DAILY_SPEND_CAP_USD = String(spent + 0.025);
    try {
      const tight = await say('Make it night, in two takes', { model: 'fast' });
      assert.equal(tight.status, 202);
      assert.equal(tight.json.agent.directions, null);
      assert.equal(fal.submits().length, 0);
    } finally {
      if (before === undefined) delete process.env.FAL_DAILY_SPEND_CAP_USD;
      else process.env.FAL_DAILY_SPEND_CAP_USD = before;
    }
  });

  it('asks how many before the first image of a thread, and carries the request out once answered', async () => {
    const asked = await say('some posters of a tea shop');
    assert.equal(asked.status, 202, JSON.stringify(asked.json));
    assert.equal(asked.json.agent.action, 'answer');
    assert.equal(asked.json.agent.text, 'One image, or three to compare?');
    assert.deepEqual(asked.json.agent.options, ['Just one', 'Three to compare']);
    assert.equal(asked.json.creationId, null);
    assert.equal(fal.submits().length, 0);
    assert.match(sentToAgent(0), /^Images per request: not asked yet$/m);

    const three = await say('Three to compare');
    assert.match(sentToAgent(1), /^Images per request: you asked already/m);
    assert.equal(three.json.agent.directions.length, 3);
    assert.equal(three.json.agent.takes, false);
    await waitForJobs();
    assert.equal(fal.submits().length, 3);
    assert.ok(fal.submits().every((x) => /posters of a tea shop/.test(String(x.body.prompt))));
    // The question is answered: its taps are gone, and the agent knows the count from now on.
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.messages[1].options, null);
    await say('go', { pick: three.json.agent.directions[0].creation.id });
    await say('A wider view of the counter');
    assert.match(sentToAgent(-1), /^Images per request: 3, as in the last request$/m);
  });

  it('makes one image when the visitor ignores the question and the agent asks again', async () => {
    const asked = await say('some posters of a tea shop');
    assert.deepEqual(asked.json.agent.options, ['Just one', 'Three to compare']);
    const r = await say('A lighthouse at night [agent-ask-again]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.match(sentToAgent(1), /^Images per request: you asked already; the new message is the answer, or one image when it does not answer$/m);
    assert.equal(r.json.agent.action, 'create');
    assert.equal(r.json.agent.options, null);
    const c = await finished(r.json.creationId);
    assert.match(c.prompt, /^A lighthouse at night/);
    assert.equal(fal.submits().length, 1);
  });

  it('asks about a photo, then edits that photo, which the agent sees again with the answer', async () => {
    const asked = await sayWithPhoto('Make it sunnier [agent-ask]');
    assert.equal(asked.status, 202, JSON.stringify(asked.json));
    assert.deepEqual(asked.json.agent.options, ['Just one', 'Three to compare']);
    assert.equal(fal.submits().length, 0);
    assert.ok(asked.json.user.photo);

    const three = await say('Three to compare');
    // The photo the question was about goes to the agent again, named in the text.
    const content = sentToAgent(1) as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    assert.match(content[0].text ?? '', /^Shown to you: photo photo-1 \("blue test card"\), attached below$/m);
    assert.match(content[0].text ?? '', /The attached image is photo photo-1, the photo your question was about\.$/);
    assert.match(content[1].image_url?.url ?? '', /^data:image\/jpeg;base64,/);
    assert.equal(three.json.agent.takes, true);
    assert.equal(three.json.user.note, '3 takes of your photo');
    await waitForJobs();
    assert.equal(fal.submits().length, 3);
    assert.ok(fal.submits().every((e) => /\/edit(-image)?$/.test(e.path) && /^Make it sunnier, \w+, keep/.test(String(e.body.prompt))));

    // "Just one" in a fresh thread is one edit of the photo.
    const db = await getDb();
    await db.delete(chatMessages);
    fal.reset();
    await sayWithPhoto('Make it sunnier [agent-ask]');
    const one = await say('Just one');
    assert.equal(one.json.agent.action, 'edit');
    assert.equal(one.json.user.note, 'Edit of your photo · Realistic');
    await finished(one.json.creationId);
    assert.deepEqual(fal.submits().map((x) => x.path), ['/blackforestlabs/flux-3.1/fast/edit-image']);
  });

  it('answers "which one?" with a tap on a route, and makes the change asked before it', async () => {
    await say('Three directions for a poster of a tea shop');
    await waitForJobs();
    fal.reset();
    await say('Make it warmer');
    const tapped = await say('Bold graphic');
    assert.equal(tapped.json.agent.action, 'edit');
    assert.match(tapped.json.user.note, /^Edit of the Bold graphic/);
    const c = await finished(tapped.json.creationId);
    assert.match(c.prompt, /^Make it warmer/);
  });

  it('looks at an image before answering about it, once, and says so', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    mock.reset();
    const r = await say('Is the tail right? [agent-look]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'answer');
    assert.equal(r.json.agent.text, 'I looked at it: the picture came out as a soft gradient.');
    assert.deepEqual(r.json.agent.steps, ['Looked at the fox image']);
    const calls = agentCalls();
    assert.equal(calls.length, 2);
    assert.match(sentToAgent(0), /^Look: available$/m);
    const second = sentToAgent(1) as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    assert.match(second[0].text ?? '', new RegExp(`^Shown to you: image ${fox.json.creationId} \\("fox"\\), attached below$`, 'm'));
    assert.doesNotMatch(second[0].text ?? '', /^Look: available$/m);
    assert.match(second[1].image_url?.url ?? '', /^data:image\/jpeg;base64,/);
    // Both calls are counted against the Singular cap, after the one that made the fox.
    const db = await getDb();
    assert.equal((await db.select().from(llmCalls)).filter((c) => c.purpose === 'agent').length, 3);
  });

  it('checks an edit against the image it was made from, and says so', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    const night = await say('Make it night');
    assert.equal(night.json.agent.action, 'edit');
    await finished(night.json.creationId);
    mock.reset();
    const r = await say('Did anything else change? [agent-look]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.text, 'I compared the two: the change is there, and nothing else differs.');
    assert.deepEqual(r.json.agent.steps, ['Compared the fox image with the one before']);
    assert.equal(agentCalls().length, 2);
    const second = sentToAgent(1) as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    assert.match(second[0].text ?? '', new RegExp(`^Shown to you: image ${night.json.creationId} \\("fox"\\), attached below$`, 'm'));
    assert.match(second[0].text ?? '', new RegExp(`^Shown to you: image ${fox.json.creationId} \\("fox"\\), the image that edit was made from, attached below$`, 'm'));
    assert.equal(second.filter((c) => c.type === 'image_url').length, 2);
    // Nothing is rendered for a check.
    assert.equal(r.json.creationId, null);
  });

  it('notes a character the classifier can name, and still makes the image', async () => {
    const r = await say('Mickey Mouse drinking tea in a garden');
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done');
    assert.deepEqual(c.named, ['Mickey Mouse']);
    assert.equal(c.model.id, 'flux-3.1-fast');
    const plain = await finished((await say('A red fox asleep in tall grass')).json.creationId);
    assert.deepEqual(plain.named, []);
  });

  it('keeps the first answer when the look fails, and never looks without an image', async () => {
    const none = await say('Is the tail right? [agent-look]');
    assert.equal(agentCalls().length, 1);
    assert.doesNotMatch(sentToAgent(0), /^Look: available$/m);
    assert.ok(!(none.json.agent.steps ?? []).some((s: string) => s.startsWith('Looked')));

    const db = await getDb();
    await db.delete(chatMessages);
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    mock.reset();
    let n = 0;
    const answerOf = (await import('./helpers/mock-singular')).fakeAgent;
    mock.onChat((body) => {
      const messages = body.messages as Array<{ role: string; content: unknown }>;
      const user = messages[1].content;
      const text = typeof user === 'string' ? user : (user as Array<{ text?: string }>).map((c) => c.text ?? '').join(' ');
      if (++n === 2) return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: answerOf(text) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } } };
    });
    const r = await say('Is the tail right? [agent-look]');
    assert.equal(r.json.agent.text, 'I can only tell from its prompt.');
    assert.equal(r.json.agent.steps, null);
  });
});

const checkCalls = () => mock.chats().filter((c) => JSON.stringify(c.body.messages).includes('You made an image for the visitor'));
/** What one check was sent (by its place): its text, then the images. */
const sentToCheck = (i: number) => (checkCalls().at(i)!.body.messages as Array<{ content: Array<{ type: string; text?: string; image_url?: { url: string } }> }>)[1].content;
const checkRules = (i: number) => String((checkCalls().at(i)!.body.messages as Array<{ content: unknown }>)[0].content);
const purposes = async () =>
  (await (await getDb()).select().from(llmCalls))
    .filter((x) => x.ok)
    .map((x) => x.purpose)
    .sort();

/** Runs `f` with these settings in the environment, then puts the old ones back. */
async function withEnv<T>(env: Record<string, string>, f: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    return await f();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

describe('the agent loop checks what it made', () => {
  it('waits for a fast render, shows it to the agent, and replies from what it saw', async () => {
    const r = await say('A cat cafe sign that says "OPEN" [check-says]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'create');
    // The image is done when the reply arrives, and the reply is the check's.
    assert.equal(r.json.agent.creation.status, 'done');
    assert.equal(r.json.agent.text, 'I checked it: it shows the cat.');
    assert.deepEqual(r.json.agent.steps, ['Checked the cat image']);
    assert.deepEqual(r.json.suggestions, ['Make it night', 'Add a cat', 'Try it at 16:9']);
    assert.equal(r.json.earlier, undefined);
    // The check gets the message, what was made and the prompt the model got, and the image itself.
    const sent = sentToCheck(0);
    assert.match(sent[0].text ?? '', /^The visitor's message:\n<<<\nA cat cafe sign that says "OPEN" \[check-says\]\n>>>$/m);
    assert.match(sent[0].text ?? '', new RegExp(`^The image you made: image ${r.json.creationId} \\("cat"\\), a new image, made with FLUX 3\\.1 Fast\\.$`, 'm'));
    assert.match(sent[0].text ?? '', /^Prompt the model got: ".*soft natural light, rich detail.*"$/m);
    assert.match(sent[0].text ?? '', /^Your first reply, from before you saw it: none$/m);
    assert.deepEqual(sent.map((c) => c.type), ['text', 'image_url']);
    assert.match(sent[1].image_url?.url ?? '', /^data:image\/jpeg;base64,/);
    // A fix could follow this check.
    assert.match(checkRules(0), /the app makes the fix right away/);
    assert.deepEqual(await purposes(), ['agent', 'agent-check', 'route']);
    // A reload shows the same reply and steps.
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.messages[1].text, 'I checked it: it shows the cat.');
    assert.deepEqual(chat.json.messages[1].steps, ['Checked the cat image']);
  });

  it('keeps the first reply when the check finds nothing to say, and checks an edit against what it was made from', async () => {
    const fox = await say('A red fox asleep in tall grass');
    assert.equal(fox.json.agent.text, '');
    assert.deepEqual(fox.json.agent.steps, ['Checked the fox image']);
    assert.deepEqual(fox.json.suggestions, ['Make it night', 'Try it at 16:9', 'Add a ship']);
    mock.reset();
    const night = await say('Make it night');
    assert.equal(night.json.agent.action, 'edit');
    const sent = sentToCheck(0);
    assert.match(sent[0].text ?? '', new RegExp(`, an edit of image ${fox.json.creationId} \\("fox"\\), made with `));
    assert.match(sent[0].text ?? '', /The attached images are, in order: 1\. the image you made; 2\. the image it was made from \(before the change\)\.$/);
    assert.deepEqual(sent.map((c) => c.type), ['text', 'image_url', 'image_url']);
  });

  it('fixes what the check finds, once, in the same message: the plan, a check, the fix and a check of it', async () => {
    const r = await say('A cat cafe sign that says "OPEN" [check-flaw]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    // The first image with what was wrong with it, then the fix as the turn's last message.
    assert.equal(r.json.earlier.length, 1);
    const first = r.json.earlier[0];
    assert.equal(first.action, 'create');
    assert.equal(first.text, "The sign reads OPNE instead of OPEN, so I'm fixing it.");
    assert.deepEqual(first.steps, ['Checked the cat image']);
    assert.equal(first.creation.status, 'done');
    const fix = r.json.agent;
    assert.equal(fix.action, 'edit');
    assert.equal(fix.text, 'Fixed: the sign now reads OPEN.');
    assert.deepEqual(fix.steps, ['Checked the fix']);
    assert.equal(fix.subject, 'cat');
    assert.equal(r.json.creationId, fix.creation.id);
    assert.deepEqual(r.json.suggestions, ['Make it night', 'Add a cat', 'Try it at 16:9']);

    // The fix is an edit of the first image with the check's instruction, and no style added on top.
    const fixed = await finished(fix.creation.id);
    assert.equal(fixed.status, 'done');
    assert.equal(fixed.source.url, first.creation.image.url);
    assert.equal(fixed.prompt, 'Correct the sign to read OPEN, keep everything else unchanged');
    assert.equal(fixed.style.id, 'none');
    assert.equal(fal.submits().length, 2);
    assert.match(fal.submits()[1].path, /\/edit(-image)?$/);
    // Three agent calls: the plan, the check, and the check of the fix, which is told no fix follows it.
    assert.deepEqual(await purposes(), ['agent', 'agent-check', 'agent-check', 'route', 'route']);
    assert.match(sentToCheck(1)[0].text ?? '', new RegExp(`^The image you made: image ${fix.creation.id} \\("cat"\\), a fix of image ${first.creation.id}, for: the sign reads OPNE instead of OPEN, made with `, 'm'));
    assert.match(checkRules(1), /makes no more fixes/);

    // A reload shows both answers; the note under the visitor's message is about the first.
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.deepEqual(chat.json.messages.map((m: { role: string }) => m.role), ['user', 'agent', 'agent']);
    assert.equal(chat.json.messages[0].note, 'Realistic · 1:1 · Auto');
    assert.equal(chat.json.messages[1].creation.id, first.creation.id);
    assert.equal(chat.json.messages[2].creation.id, fix.creation.id);
    // The next change goes to the fix, the thread's latest image, and the agent knows both images.
    mock.reset();
    await say('Make it night');
    assert.match(sentToAgent(0), new RegExp(`^Latest image: image ${fix.creation.id} `, 'm'));
    assert.match(sentToAgent(0), new RegExp(`image ${first.creation.id} `));
  });

  it('makes one fix at most: a fix that is still wrong is named, with the fix one tap away', async () => {
    const r = await say('A cat cafe sign that says "OPEN" [check-flaw-twice]');
    assert.equal(r.json.earlier.length, 1);
    assert.equal(r.json.agent.text, 'The sign still reads OPNE.');
    assert.equal(r.json.suggestions[0], 'Fix the spelling of OPEN');
    assert.equal(fal.submits().filter((x) => /\/edit(-image)?$/.test(x.path)).length, 1);
    assert.equal(checkCalls().length, 2);
  });

  it('names a flaw no edit can fix, and makes nothing more', async () => {
    const r = await say('A cat cafe sign [check-unfixable]');
    assert.equal(r.json.agent.text, 'The cafe is missing from the sign.');
    assert.equal(r.json.earlier, undefined);
    assert.equal(fal.submits().length, 1);
    assert.equal(checkCalls().length, 1);
  });

  it('keeps the first reply when the check fails or its answer cannot be read', async () => {
    const fox = await say('A red fox asleep in tall grass');
    for (const marker of ['[check-down]', '[check-garbage]']) {
      const r = await say(`A lighthouse on a cliff ${marker}`);
      assert.equal(r.status, 202, JSON.stringify(r.json));
      assert.match(r.json.agent.text, /^A new image rather than an edit/, marker);
      assert.equal(r.json.agent.steps, null, marker);
      assert.equal(r.json.agent.creation.status, 'done', marker);
      assert.deepEqual(r.json.suggestions, ['Make it night', 'Try it at 16:9', 'Add a ship']);
    }
    assert.ok(fox.json.agent.creation);
    // The failed call is recorded too.
    const failed = (await (await getDb()).select().from(llmCalls)).filter((x) => x.purpose === 'agent-check' && !x.ok);
    assert.equal(failed.length, 1);
  });

  it('checks nothing in a set: it replies first, as before', async () => {
    const r = await say('Three directions for a poster of a tea shop');
    assert.equal(r.json.agent.directions.length, 3);
    assert.equal(checkCalls().length, 0);
    assert.equal(r.json.agent.steps, null);
  });

  it('replies first and checks nothing when the message has no time left for a check', async () => {
    const r = await withEnv({ AGENT_DEADLINE_MS: '15000' }, () => say('A cat cafe sign that says "OPEN" [check-flaw]'));
    assert.equal(r.status, 202);
    assert.equal(r.json.agent.steps, null);
    assert.equal(r.json.earlier, undefined);
    assert.equal(checkCalls().length, 0);
    await waitForJobs();
    assert.equal(fal.submits().length, 1);
  });

  it('checks but makes no fix when there is no time for one, and offers the fix instead', async () => {
    // About 12 s to wait for the render (FLUX.2 [dev] takes 10 s at its quickest before six renders are timed), and too little after the check for a fix.
    const r = await withEnv({ AGENT_DEADLINE_MS: '27000' }, () => say('A cat cafe sign that says "OPEN" [check-flaw]'));
    assert.equal(r.json.agent.text, 'The sign reads OPNE instead of OPEN.');
    assert.deepEqual(r.json.agent.steps, ['Checked the cat image']);
    assert.equal(r.json.suggestions[0], 'Fix the spelling of OPEN');
    assert.match(checkRules(0), /makes no more fixes/);
    assert.equal(r.json.earlier, undefined);
    assert.equal(fal.submits().length, 1);
  });

  it('does not wait past its time for a slow render: the reply comes first and the image follows', async () => {
    const t = Date.now();
    const r = await withEnv({ AGENT_DEADLINE_MS: '19000' }, () => say('A red fox asleep in tall grass [slow:6000] [check-says]'));
    assert.ok(Date.now() - t < 5500, `answered after ${Date.now() - t} ms`);
    assert.ok(['routing', 'running'].includes(r.json.agent.creation.status));
    assert.equal(r.json.agent.steps, null);
    assert.equal(checkCalls().length, 0);
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done');
  });

  it('a fix the image budget has no room for is named, with the fix one tap away', async () => {
    // Room today for the first image (Auto counts $0.05 until routing picks) but not for an edit after it ($0.015 spent, Auto counts $0.045).
    const r = await withEnv({ FAL_DAILY_SPEND_CAP_USD: '0.055' }, () => say('A cat cafe sign that says "OPEN" [check-flaw]'));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.match(r.json.agent.text, /^The sign reads OPNE instead of OPEN\. Today's image budget is used up/);
    assert.equal(r.json.suggestions[0], 'Fix it');
    assert.equal(r.json.earlier, undefined);
    assert.equal(fal.submits().length, 1);
  });

  it('skips a check the chat budget has no room for after a long first call, and keeps the first reply', async () => {
    // The first agent call reads 185,000 tokens ($0.3515 on Sonnet 5.5): the image still fits under the
    // $0.38 cap, but a check ($0.0475 at most) no longer does, though the hold before the call ($0.37) allowed it.
    mock.onChat((body) => {
      const reply = defaultChat(body);
      const agent = JSON.stringify(body.messages).includes('You are the image agent');
      return agent ? { ...reply, body: { ...(reply.body as object), usage: { prompt_tokens: 185_000, completion_tokens: 0 } } } : reply;
    });
    const r = await withEnv({ DAILY_SPEND_CAP_USD: '0.38' }, () => say('A cat cafe sign that says "OPEN" [check-flaw]'));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.ok(r.json.creationId);
    assert.equal(checkCalls().length, 0);
    assert.equal(r.json.agent.steps, null);
    assert.equal(fal.submits().length, 1);
  });

  it('fixes a failed fix render with nothing more: the fix says it failed on its own image', async () => {
    mock.onChat((body) => {
      const reply = defaultChat(body);
      const text = JSON.stringify(reply.body);
      // The fix the check names asks fal for a render that fails.
      return { ...reply, body: JSON.parse(text.replace('keep everything else unchanged', 'keep everything else unchanged [fal-500]')) };
    });
    const r = await say('A cat cafe sign that says "OPEN" [check-flaw]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.earlier.length, 1);
    assert.equal(r.json.agent.creation.status, 'failed');
    assert.equal(r.json.agent.text, '');
    assert.equal(r.json.agent.steps, null);
    assert.equal(checkCalls().length, 1);
  });
});

describe('live turns: the send returns at once and the page polls the turn', () => {
  const turnOf = (id: string, cookies: Record<string, string> = unlocked()) => call(request(`/api/chat/turn?id=${encodeURIComponent(id)}`, { cookies }));
  /** Polls the turn, as the page does, until `ready` holds. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  async function until(id: string, ready: (turn: any) => boolean, ms = 5000) {
    const end = Date.now() + ms;
    for (;;) {
      const t = await turnOf(id);
      assert.equal(t.status, 200, JSON.stringify(t.json));
      if (ready(t.json)) return t.json;
      if (Date.now() > end) assert.fail(`the turn never got there: ${JSON.stringify(t.json.agent)}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  it('answers with the turn working, then the turn ends with the reply from the check', async () => {
    const r = await say('A cat cafe sign that says "OPEN" [check-says]', { live: true });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.working, true);
    assert.equal(r.json.agent.working, 'Thinking');
    assert.equal(r.json.agent.text, '');
    assert.equal(r.json.user.text, 'A cat cafe sign that says "OPEN" [check-says]');
    assert.equal(r.json.earlier, undefined);

    await waitForJobs();
    const t = await turnOf(r.json.user.id);
    assert.equal(t.status, 200, JSON.stringify(t.json));
    assert.equal(t.json.working, undefined);
    assert.equal(t.json.agent.id, r.json.agent.id);
    assert.equal(t.json.agent.working, null);
    assert.equal(t.json.agent.action, 'create');
    assert.equal(t.json.agent.text, 'I checked it: it shows the cat.');
    assert.deepEqual(t.json.agent.steps, ['Checked the cat image']);
    assert.equal(t.json.agent.creation.status, 'done');
    assert.equal(t.json.creationId, t.json.agent.creation.id);
    assert.equal(t.json.user.note, 'Realistic · 1:1 · Auto');
    assert.deepEqual(t.json.suggestions, ['Make it night', 'Add a cat', 'Try it at 16:9']);
    assert.deepEqual(await purposes(), ['agent', 'agent-check', 'route']);
    // The thread reads as it does after a send that waited.
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    assert.equal(chat.json.messages.length, 2);
    assert.equal(chat.json.messages[1].text, 'I checked it: it shows the cat.');
  });

  it('shows the image while it renders, before the reply', async () => {
    const r = await say('A cat cafe sign that says "OPEN" [slow:600] [check-says]', { live: true });
    const making = await until(r.json.user.id, (t) => t.agent.working === 'Making the image');
    assert.equal(making.working, true);
    assert.equal(making.agent.text, '');
    assert.equal(making.agent.subject, 'cat');
    assert.ok(making.agent.creation, 'the image shows while it renders');
    assert.equal(making.creationId, making.agent.creation.id);

    await waitForJobs();
    const t = await turnOf(r.json.user.id);
    assert.equal(t.json.working, undefined);
    assert.equal(t.json.agent.creation.id, making.agent.creation.id);
    assert.equal(t.json.agent.text, 'I checked it: it shows the cat.');
  });

  it('shows a fix as its own message while it renders, once the first message has its reply', async () => {
    mock.onChat((body) => {
      const reply = defaultChat(body);
      // The fix renders slowly enough to be seen working.
      return { ...reply, body: JSON.parse(JSON.stringify(reply.body).replace('keep everything else unchanged', 'keep everything else unchanged [slow:600]')) };
    });
    const r = await say('A cat cafe sign that says "OPEN" [check-flaw]', { live: true });
    const fixing = await until(r.json.user.id, (t) => t.agent.working === 'Making the fix');
    assert.equal(fixing.working, true);
    assert.equal(fixing.earlier.length, 1);
    assert.equal(fixing.earlier[0].id, r.json.agent.id);
    assert.equal(fixing.earlier[0].working, null);
    assert.equal(fixing.earlier[0].text, "The sign reads OPNE instead of OPEN, so I'm fixing it.");
    assert.deepEqual(fixing.earlier[0].steps, ['Checked the cat image']);
    assert.equal(fixing.agent.text, '');
    assert.equal(fixing.agent.action, 'edit');
    assert.ok(fixing.agent.creation);

    await waitForJobs();
    const t = await turnOf(r.json.user.id);
    assert.equal(t.json.working, undefined);
    assert.equal(t.json.agent.id, fixing.agent.id);
    assert.equal(t.json.agent.working, null);
    assert.equal(t.json.agent.text, 'Fixed: the sign now reads OPEN.');
    assert.deepEqual(t.json.agent.steps, ['Checked the fix']);
    assert.equal(t.json.creationId, t.json.agent.creation.id);
    assert.equal(t.json.earlier[0].text, "The sign reads OPNE instead of OPEN, so I'm fixing it.");
    assert.equal(checkCalls().length, 2);
    // The user message's settings line is about the first image, as after a send that waited.
    assert.equal(t.json.user.note, 'Realistic · 1:1 · Auto');
  });

  it('takes no other message in the thread while a turn works', async () => {
    const r = await say('A red fox asleep in tall grass [slow:600]', { live: true });
    assert.equal(r.json.working, true);
    const busy = await say('Make it night');
    assert.equal(busy.status, 409);
    assert.equal(busy.json.error, 'busy');
    // Nothing was stored for it.
    assert.equal((await (await getDb()).select().from(chatMessages)).filter((m) => m.role === 'user').length, 1);

    await waitForJobs();
    const after = await say('Make it night');
    assert.equal(after.status, 202, JSON.stringify(after.json));
  });

  it('ends a turn the server lost, and a lost turn does not hold the thread', async () => {
    const db = await getDb();
    const old = new Date(Date.now() - STALE_TURN_MS - 1000);
    await db.insert(chatMessages).values([
      { id: 'user-lost', visitorId: VISITOR, conversation: 1, role: 'user', text: 'A lighthouse', settings: chips as never, createdAt: old },
      { id: 'agent-lost', visitorId: VISITOR, conversation: 1, role: 'agent', text: '', meta: { replyTo: 'user-lost', working: 'Thinking' }, createdAt: new Date(old.getTime() + 1) },
    ]);
    const r = await say('A red fox asleep in tall grass');
    assert.equal(r.status, 202, JSON.stringify(r.json));

    await runApp(sweepStaleRenders());
    const [lost] = await db.select().from(chatMessages).where(eq(chatMessages.id, 'agent-lost'));
    assert.equal(lost.text, STOPPED_TURN);
    assert.equal(lost.action, 'answer');
    assert.equal(lost.meta?.working, undefined);
    assert.equal(lost.meta?.replyTo, 'user-lost');
    // The reply of the message after it is untouched.
    const [reply] = await db.select().from(chatMessages).where(eq(chatMessages.id, r.json.agent.id));
    assert.equal(reply.text, r.json.agent.text);
  });

  it('works live with a photo too', async () => {
    const r = await sayWithPhoto('Make it night', { live: '1' });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.working, true);
    assert.ok(r.json.user.photo);
    await waitForJobs();
    const t = await turnOf(r.json.user.id);
    assert.equal(t.json.working, undefined);
    assert.equal(t.json.agent.action, 'edit');
    assert.ok(t.json.agent.creation);
  });

  it("shows a turn only to its visitor, by the visitor's message, behind the code", async () => {
    const r = await say('A red fox asleep in tall grass', { live: true });
    await waitForJobs();
    assert.equal((await turnOf(r.json.user.id)).status, 200);
    assert.equal((await turnOf(r.json.user.id, unlocked(OTHER))).status, 404);
    assert.equal((await turnOf(r.json.agent.id)).status, 404);
    assert.equal((await turnOf('no-such-message')).status, 404);
    assert.equal((await turnOf(r.json.user.id, locked())).status, 403);
  });
});
