import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { creations, llmCalls } from '../src/db/schema';
import { waitForJobs } from '../src/runtime';
import { call, CODE, getDb, locked, OTHER, request, setupApp, unlocked, VISITOR } from './helpers/app';
import { TEST_FAL_KEY, type MockFal } from './helpers/mock-fal';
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

async function clearTables() {
  const db = await getDb();
  await waitForJobs();
  await db.delete(creations);
  await db.delete(llmCalls);
}

beforeEach(async () => {
  // Renders a test left running would land in the next test's requests.
  await waitForJobs();
  mock.reset();
  fal.reset();
  await clearTables();
});

async function photo(width = 800, height = 600): Promise<File> {
  const bytes = await sharp({ create: { width, height, channels: 3, background: '#335577' } }).jpeg().toBuffer();
  return new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' });
}

async function createFromPhoto(fields: Record<string, string>, file?: File, cookies: Record<string, string> = unlocked()) {
  const form = new FormData();
  if (file) form.set('image', file);
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return call(request('/api/creations', { form, cookies }));
}

async function until(check: () => boolean, ms = 1000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
}

async function create(body: Record<string, unknown>, cookies: Record<string, string> = unlocked()) {
  return call(request('/api/creations', { body, cookies }));
}

async function finished(id: string, cookies: Record<string, string> = unlocked()) {
  await waitForJobs();
  const r = await call(request(`/api/creations/${id}`, { cookies }));
  assert.equal(r.status, 200);
  return r.json.creation;
}

describe('access', () => {
  it('refuses to create without the code, and unlocks with it', async () => {
    const r = await create({ prompt: 'A lighthouse in a storm' }, locked());
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'locked');
    assert.equal(mock.requests.length, 0);

    const wrong = await call(request('/api/unlock', { body: { code: 'nope' } }));
    assert.equal(wrong.status, 401);
    const right = await call(request('/api/unlock', { body: { code: ` ${CODE} ` } }));
    assert.equal(right.status, 200);
    const cookie = right.res.headers.get('set-cookie') ?? '';
    assert.match(cookie, /ds_access=/);
    assert.match(cookie, /HttpOnly/i);
    const token = cookie.match(/ds_access=([^;]+)/)![1];
    const made = await create({ prompt: 'A lighthouse in a storm' }, { ds_vid: VISITOR, ds_access: token });
    assert.equal(made.status, 202);
  });

  it('stops after ten wrong codes from one IP, and a right code does not use up a try', async () => {
    const from = (ip: string, code: string) => call(request('/api/unlock', { body: { code }, headers: { 'x-forwarded-for': ip } }));
    for (let i = 0; i < 12; i++) assert.equal((await from('203.0.113.7', CODE)).status, 200);
    for (let i = 0; i < 10; i++) assert.equal((await from('203.0.113.8', 'nope')).status, 401);
    const blocked = await from('203.0.113.8', CODE);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.error, 'rate_limited');
    assert.equal((await from('203.0.113.9', CODE)).status, 200);
  });

  it('rejects a cookie for a code that was removed', async () => {
    const before = process.env.ACCESS_CODES;
    process.env.ACCESS_CODES = 'second-code';
    try {
      const r = await create({ prompt: 'A lighthouse in a storm' });
      assert.equal(r.status, 403);
    } finally {
      process.env.ACCESS_CODES = before;
    }
  });
});

describe('create', () => {
  it('routes a plain prompt to FLUX 3.1 Fast and saves the image', async () => {
    const r = await create({ prompt: 'A lighthouse on a cliff in a thunderstorm', styleId: 'golden-hour', aspect: '16:9' });
    assert.equal(r.status, 202);
    assert.equal(r.json.creation.status, 'routing');
    const c = await finished(r.json.id);
    assert.equal(c.status, 'done');
    assert.equal(c.model.id, 'flux-3.1-fast');
    assert.equal(c.routeSource, 'classifier');
    assert.match(c.routeReason, /fast model is enough/);
    assert.equal(c.model.provider, 'fal');
    assert.equal(c.costUsd, 0.015);
    assert.equal(c.aspect, '16:9');
    // FLUX 3.1 takes a ratio, not a size, and answers within 1% of it, which the app keeps as it is.
    assert.ok(Math.abs(c.image.width / c.image.height / (16 / 9) - 1) < 0.01, `${c.image.width}x${c.image.height}`);
    assert.match(c.finalPrompt, /golden-hour sunlight/);

    // The image is made on fal; Singular only answers the classifier.
    const [submit] = fal.submits();
    assert.equal(submit.path, '/blackforestlabs/flux-3.1/fast/text-to-image');
    assert.equal(submit.body.aspect_ratio, '16:9');
    assert.equal(submit.body.resolution, '1k');
    assert.equal(submit.body.prompt, c.finalPrompt);
    assert.equal(submit.body.sync_mode, true);
    assert.equal(submit.headers['x-fal-store-io'], '0');
    assert.equal(mock.requests.filter((x) => !x.path.endsWith('/chat/completions')).length, 0);
    const routerCall = mock.chats()[0].body;
    assert.equal(routerCall.model, 'anthropic/claude-haiku-5.5');

    const img = await call(request(c.image.url));
    assert.equal(img.status, 200);
    assert.equal(img.res.headers.get('content-type'), 'image/jpeg');
    const thumbId = c.image.url.split('/').pop();
    const thumb = await call(request(`${c.image.url}?v=thumb`));
    assert.equal(thumb.res.headers.get('content-type'), 'image/webp');
  });

  it('keeps readable text on FLUX 3.1 Fast, says why, and renders 9:16', async () => {
    const r = await create({ prompt: 'A neon sign in a rainy alley that says NOODLES TONIGHT', aspect: '9:16' });
    const c = await finished(r.json.id);
    assert.equal(c.model.id, 'flux-3.1-fast');
    assert.match(c.routeReason, /Readable text “NOODLES TONIGHT”: in the evals the fast model spelled every word right/);
    assert.equal(fal.submits()[0].body.aspect_ratio, '9:16');
    assert.ok(Math.abs(c.image.width / c.image.height / (9 / 16) - 1) < 0.01, `${c.image.width}x${c.image.height}`);
    assert.equal(c.costUsd, 0.015);
  });

  it('routes a fiddly object to GPT Image 2.6 on fal at medium quality, even with text, and renders 9:16 exactly', async () => {
    const r = await create({ prompt: 'An oud in a music shop window under a sign that says OPEN', aspect: '9:16' });
    const c = await finished(r.json.id);
    assert.equal(c.model.id, 'gpt-image-2.6');
    assert.equal(c.model.provider, 'fal');
    assert.match(c.routeReason, /Specific object: oud/);
    const [submit] = fal.submits();
    assert.equal(submit.path, '/openai/gpt-image-2.6/sunburst/text-to-image');
    assert.deepEqual(submit.body.image_size, { width: 720, height: 1280 });
    assert.equal(submit.body.quality, 'medium');
    assert.equal(c.image.width / c.image.height, 9 / 16);
    assert.ok(!c.notes.some((n: string) => /Cropped/.test(n)));
    assert.equal(c.costUsd, 0.05);
    // Status and result come from the owner-and-app URLs, as for the edit models.
    assert.ok(fal.requests.filter((x) => x.method === 'GET').every((x) => x.path.startsWith('/openai/gpt-image-2.6/requests/')));
  });

  it('crops to the shape picked when fal hands back another one', async () => {
    const c = await finished((await create({ prompt: 'A wide mountain valley [square-only]', aspect: '16:9' })).json.id);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.image.width / c.image.height, 16 / 9);
    assert.ok(c.notes.some((n: string) => /Cropped to 16:9 from 256x256/.test(n)), JSON.stringify(c.notes));
  });

  it('lets the classifier add what rules miss', async () => {
    const r = await create({ prompt: 'An old banjo leaning on a porch chair' });
    const c = await finished(r.json.id);
    assert.equal(c.model.id, 'gpt-image-2.6');
    assert.match(c.routeReason, /Specific object: banjo/);
  });

  it('falls back to rules when the classifier is down', async () => {
    const r = await create({ prompt: 'Close-up of hands playing an oud [router-down]' });
    const c = await finished(r.json.id);
    assert.equal(c.status, 'done');
    assert.equal(c.routeSource, 'rules');
    assert.match(c.routeReason, /classifier did not answer/);
    assert.equal(c.model.id, 'gpt-image-2.6');
  });

  it('respects a manual pick and says what auto would do', async () => {
    const r = await create({ prompt: 'A neon sign that says OPEN ALL NIGHT', model: 'best' });
    const c = await finished(r.json.id);
    assert.equal(c.model.id, 'gpt-image-2.6');
    assert.equal(c.routeSource, 'user');
    assert.match(c.routeReason, /Auto would use FLUX 3\.1 Fast \(readable text “OPEN ALL NIGHT”/);

    const r2 = await create({ prompt: 'Three musicians on a stage', model: 'fast' });
    const c2 = await finished(r2.json.id);
    assert.equal(c2.model.id, 'flux-3.1-fast');
    assert.match(c2.routeReason, /Auto would use GPT Image 2\.6 \(3 people/);
  });

  it('blocks unsafe prompts before spending, by rules and by classifier', async () => {
    const r = await create({ prompt: 'a naked person on a beach' });
    assert.equal(r.status, 422);
    assert.equal(r.json.error, 'blocked');
    assert.equal(mock.requests.length, 0);

    const r2 = await create({ prompt: 'A portrait [unsafe]' });
    assert.equal(r2.status, 202);
    const c = await finished(r2.json.id);
    assert.equal(c.status, 'blocked');
    assert.equal(c.costUsd, 0);
    assert.equal(fal.requests.length, 0);
  });

  it('reports a fal balance error and charges nothing', async () => {
    const r = await create({ prompt: 'A quiet harbour at dawn [fal-403]' });
    const c = await finished(r.json.id);
    assert.equal(c.status, 'failed');
    assert.match(c.error, /fal balance is used up/);
    assert.equal(c.costUsd, 0);
  });

  it("treats the image model's safety refusal as blocked, and counts what fal may have billed", async () => {
    const r = await create({ prompt: 'A harmless kitten [fal-policy]', model: 'best' });
    const c = await finished(r.json.id);
    assert.equal(c.status, 'blocked');
    assert.match(c.error, /safety filter/);
    assert.equal(c.costUsd, 0.05);
    const fast = await finished((await create({ prompt: 'A harmless puppy [fal-policy]', model: 'fast' })).json.id);
    assert.equal(fast.status, 'blocked');
    assert.equal(fast.costUsd, 0.015);
  });

  it('refuses to make images when fal is not set up, before spending', async () => {
    process.env.FAL_KEY = '';
    try {
      const r = await create({ prompt: 'A lighthouse in a storm' });
      assert.equal(r.status, 501);
      assert.match(r.json.message, /Making images is off/);
      assert.equal(mock.requests.length, 0);
      assert.equal(fal.requests.length, 0);
    } finally {
      process.env.FAL_KEY = TEST_FAL_KEY;
    }
  });

  it('validates input', async () => {
    assert.equal((await create({ prompt: 'hi' })).status, 400);
    assert.equal((await create({ prompt: 'A cat on a mat', aspect: '5:1' })).status, 400);
    assert.equal((await create({ prompt: 'A cat on a mat', styleId: 'vaporwave' })).status, 400);
    assert.equal((await create({ prompt: 'A cat on a mat', model: 'gpt-image-2' })).status, 400);
  });

  it("hides one visitor's creations from another", async () => {
    const r = await create({ prompt: 'A private garden at night' });
    await waitForJobs();
    const other = await call(request(`/api/creations/${r.json.id}`, { cookies: unlocked(OTHER) }));
    assert.equal(other.status, 404);
    const mine = await call(request('/api/creations', { cookies: unlocked() }));
    assert.equal(mine.json.creations.length, 1);
    const theirs = await call(request('/api/creations', { cookies: unlocked(OTHER) }));
    assert.equal(theirs.json.creations.length, 0);
  });

  it('deletes a creation and its image', async () => {
    const r = await create({ prompt: 'A paper boat in a puddle' });
    const c = await finished(r.json.id);
    const del = await call(request(`/api/creations/${c.id}`, { method: 'DELETE', cookies: unlocked() }));
    assert.equal(del.status, 200);
    const img = await call(request(c.image.url));
    assert.equal(img.status, 404);
  });
});

describe('spending guardrails', () => {
  it('stops at the daily image cap, counting renders in flight at the dearer price', async () => {
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.08';
    try {
      const first = await create({ prompt: 'A red bicycle against a blue wall [slow:200]' });
      assert.equal(first.status, 202);
      const second = await create({ prompt: 'A green door in a stone wall' });
      assert.equal(second.status, 429);
      assert.equal(second.json.error, 'budget');
      assert.match(second.json.message, /Today's image budget is used up/);
      await waitForJobs();
      // The budget's top level is fal's, which pays for every image; `photos` repeats it for older pages.
      const b = await call(request('/api/budget', { cookies: unlocked() }));
      assert.equal(b.json.spentUsd, 0.05);
      assert.equal(b.json.capUsd, 0.08);
      assert.deepEqual(b.json.photos, { spentUsd: b.json.spentUsd, capUsd: b.json.capUsd, leftUsd: b.json.leftUsd, totalSpentUsd: b.json.totalSpentUsd, totalCapUsd: b.json.totalCapUsd });
      assert.ok(b.json.messages.spentUsd > 0 && b.json.messages.spentUsd < 0.001, String(b.json.messages.spentUsd));
      assert.equal(b.json.messages.capUsd, 2);
      assert.equal(b.json.unlocked, true);
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
  });

  it('stops at the chat model cap, since every render asks the classifier', async () => {
    process.env.DAILY_SPEND_CAP_USD = '0.0005';
    try {
      const r = await create({ prompt: 'A green door in a stone wall' });
      assert.equal(r.status, 429);
      assert.match(r.json.message, /Today's budget for the chat model is used up/);
      assert.equal(fal.requests.length, 0);
    } finally {
      process.env.DAILY_SPEND_CAP_USD = '2';
    }
  });

  it('limits images per visitor per hour', async () => {
    process.env.HOURLY_IMAGE_LIMIT = '2';
    try {
      assert.equal((await create({ prompt: 'A cup of tea on a windowsill' })).status, 202);
      assert.equal((await create({ prompt: 'A cup of coffee on a windowsill' })).status, 202);
      const third = await create({ prompt: 'A glass of water on a windowsill' });
      assert.equal(third.status, 429);
      assert.equal(third.json.error, 'rate_limited');
    } finally {
      process.env.HOURLY_IMAGE_LIMIT = '30';
    }
  });

  it('stops at the total image cap, counting earlier days', async () => {
    process.env.FAL_TOTAL_SPEND_CAP_USD = '0.05';
    try {
      const db = await getDb();
      await db.insert(creations).values({
        id: 'three-days-ago',
        prompt: 'An earlier image',
        finalPrompt: 'An earlier image',
        provider: 'fal',
        status: 'done',
        costUsd: 0.04,
        createdAt: new Date(Date.now() - 3 * 86_400_000),
      });
      const r = await create({ prompt: 'A tiny boat on a lake', model: 'fast' });
      assert.equal(r.status, 429);
      assert.match(r.json.message, /total image budget is used up/);
      const b = await call(request('/api/budget', { cookies: locked() }));
      assert.equal(b.json.totalSpentUsd, 0.04);
      assert.equal(b.json.spentUsd, 0);
      assert.ok(Math.abs(b.json.leftUsd - 0.01) < 1e-9);
    } finally {
      process.env.FAL_TOTAL_SPEND_CAP_USD = '3';
    }
  });

  it("keeps images made through Singular on Singular's budget", async () => {
    const db = await getDb();
    // A render from when images from a prompt went through Singular (until 2026-12-04).
    await db.insert(creations).values({ id: 'on-singular', prompt: 'An older image', finalPrompt: 'An older image', provider: 'singular', model: 'flux-2-dev', status: 'done', costUsd: 0.0215 });
    const b = await call(request('/api/budget', { cookies: locked() }));
    assert.equal(b.json.spentUsd, 0);
    assert.equal(b.json.messages.spentUsd, 0.0215);
  });

  it('counts chat calls toward spend', async () => {
    const r = await create({ prompt: 'A fox in the snow' });
    await finished(r.json.id);
    const db = await getDb();
    const calls = await db.select().from(llmCalls);
    // The classifier, then the check of the finished image.
    assert.deepEqual(calls.map((c) => c.purpose).sort(), ['review', 'route']);
    assert.ok(calls.every((c) => c.costUsd > 0));
  });
});

describe('the API itself', () => {
  it('answers a body that fails its schema with a 400 that names the problem', async () => {
    const short = await create({ prompt: 'ab' });
    assert.equal(short.status, 400);
    assert.equal(short.json.error, 'invalid');
    assert.equal(short.json.message, 'Write a few more words.');
    const missing = await create({});
    assert.equal(missing.status, 400);
    assert.equal(missing.json.message, 'Write a prompt first.');
    const style = await create({ prompt: 'A lighthouse in a storm', styleId: 'no-such-style' });
    assert.equal(style.json.message, 'Unknown style.');
    assert.equal(mock.requests.length, 0);
  });

  it('checks the code before the body, so a locked browser hears it needs the code', async () => {
    const r = await create({ prompt: 'ab' }, locked());
    assert.equal(r.status, 403);
    assert.equal(r.json.error, 'locked');
  });

  it('gives a new browser a visitor id, and keeps the one it has', async () => {
    const fresh = await call(request('/api/session'));
    assert.equal(fresh.status, 200);
    assert.match(fresh.res.headers.get('set-cookie') ?? '', /ds_vid=[0-9a-f-]{36}.*HttpOnly/i);
    const known = await call(request('/api/session', { cookies: locked() }));
    assert.equal(known.res.headers.get('set-cookie'), null);
    // An unlocked browser without a visitor id gets one too, and starts with nothing of its own.
    const unlockedFresh = await call(request('/api/creations', { cookies: { ds_access: unlocked().ds_access } }));
    assert.equal(unlockedFresh.status, 200);
    assert.deepEqual(unlockedFresh.json.creations, []);
    assert.match(unlockedFresh.res.headers.get('set-cookie') ?? '', /ds_vid=[0-9a-f-]{36}/);
  });

  it('keeps everything but the session and images behind the code', async () => {
    const reads = ['/api/creations', '/api/creations/featured', '/api/creations/abc', '/api/chat', '/api/albums', '/api/albums/abc', '/api/lab', '/api/lab/abc', '/api/reimagine', '/api/reimagine/abc', '/api/evals/latest'];
    for (const path of reads) {
      const r = await call(request(path, { cookies: locked() }));
      assert.equal(r.status, 403, path);
      assert.equal(r.json.error, 'locked', path);
      assert.equal((await call(request(path))).status, 403, `${path} without any cookie`);
    }
    const writes: Array<[string, string, unknown]> = [
      ['DELETE', '/api/creations/abc', undefined],
      ['DELETE', '/api/chat', undefined],
      ['POST', '/api/albums', { name: 'Mine' }],
      ['PATCH', '/api/albums/abc', { name: 'Mine' }],
      ['DELETE', '/api/albums/abc', undefined],
    ];
    for (const [method, path, body] of writes) assert.equal((await call(request(path, { method, body, cookies: locked() }))).status, 403, `${method} ${path}`);
    for (const path of ['/api/session', '/api/settings', '/api/budget', '/api/health', '/api/openapi.json', '/api/docs']) {
      assert.equal((await call(request(path, { cookies: locked() }))).status, 200, path);
    }
    const made = await create({ prompt: 'A paper lantern on a pond' });
    const c = await finished(made.json.id);
    assert.equal((await call(request(c.image.url, { cookies: locked() }))).status, 200);
    assert.equal((await call(request('/api/unlock', { body: { code: CODE }, cookies: locked() }))).status, 200);
  });

  it('tells caches not to keep answers, errors included', async () => {
    assert.equal((await call(request('/api/session', { cookies: locked() }))).res.headers.get('cache-control'), 'no-store');
    assert.equal((await call(request('/api/creations/nope', { cookies: unlocked() }))).res.headers.get('cache-control'), 'no-store');
    assert.equal((await call(request('/api/creations', { cookies: locked() }))).res.headers.get('cache-control'), 'no-store');
    assert.equal((await create({ prompt: 'ab' })).res.headers.get('cache-control'), 'no-store');
  });

  it('says whether this browser can create, and how the server is set up', async () => {
    assert.deepEqual((await call(request('/api/session', { cookies: locked() }))).json, { unlocked: false });
    assert.deepEqual((await call(request('/api/session', { cookies: unlocked() }))).json, { unlocked: true });
    const settings = (await call(request('/api/settings'))).json;
    assert.equal(settings.photos, true);
    assert.equal(settings.dailyCapUsd, 2);
    assert.equal(settings.falTotalCapUsd, 3);
    assert.equal(settings.hourlyImageLimit, 30);
  });

  it('clears the access cookie on lock', async () => {
    const r = await call(request('/api/unlock', { method: 'DELETE', cookies: unlocked() }));
    assert.equal(r.status, 200);
    assert.match(r.res.headers.get('set-cookie') ?? '', /ds_access=;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i);
  });

  it('serves the last eval report, the OpenAPI description and the docs page', async () => {
    const evals = await call(request('/api/evals/latest', { cookies: unlocked() }));
    assert.equal(evals.status, 200);
    assert.ok(evals.json.report.items.length > 0);
    assert.ok(evals.json.report.modes.some((m: { mode: string }) => m.mode === 'routed'));
    const spec = await call(request('/api/openapi.json'));
    assert.equal(spec.status, 200);
    assert.ok(spec.json.paths['/api/creations']);
    assert.ok(spec.json.paths['/api/images/{id}']);
    const docs = await call(request('/api/docs'));
    assert.equal(docs.status, 200);
    assert.match(docs.res.headers.get('content-type') ?? '', /html/);
  });

  it('answers 404 for a route it does not have, and for a creation it does not hold', async () => {
    const missing = await call(request('/api/nothing-here'));
    assert.equal(missing.status, 404);
    assert.equal(missing.json.error, 'not_found');
    const r = await call(request('/api/creations/no-such-id', { cookies: unlocked() }));
    assert.equal(r.status, 404);
    assert.equal(r.json.message, 'No such creation.');
  });

  it('sends a browser that opens a page on the backend to the same page on the frontend', async () => {
    const before = process.env.WEB_URL;
    process.env.WEB_URL = 'https://front.example/';
    try {
      const page = await call(request('/creations/abc?x=1'));
      assert.equal(page.status, 307);
      assert.equal(page.res.headers.get('location'), 'https://front.example/creations/abc?x=1');
      assert.equal((await call(request('/'))).res.headers.get('location'), 'https://front.example/');
    } finally {
      if (before === undefined) delete process.env.WEB_URL;
      else process.env.WEB_URL = before;
    }
  });

  it('reports the database as healthy', async () => {
    const r = await call(request('/api/health'));
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
  });
});

describe('enhance', () => {
  it('returns a richer prompt and needs the code', async () => {
    const r = await call(request('/api/enhance', { body: { prompt: 'a fox in the snow' }, cookies: unlocked() }));
    assert.equal(r.status, 200);
    assert.match(r.json.prompt, /^a fox in the snow, golden light/);
    const lockedOut = await call(request('/api/enhance', { body: { prompt: 'a fox in the snow' }, cookies: locked() }));
    assert.equal(lockedOut.status, 403);
  });

  it('tells the rewriter the shape the image will have, when the page sends a known one', async () => {
    const sent = () => JSON.stringify(mock.chats().at(-1)!.body.messages);
    await call(request('/api/enhance', { body: { prompt: 'a fox in the snow' }, cookies: unlocked() }));
    assert.doesNotMatch(sent(), /The image will be/);
    await call(request('/api/enhance', { body: { prompt: 'a fox in the snow', aspect: '16:9' }, cookies: unlocked() }));
    assert.match(sent(), /The image will be 16:9 \(width to height\): compose for that shape/);
    assert.match(sent(), /Put every word the image must show in double quotes/);
    await call(request('/api/enhance', { body: { prompt: 'a fox in the snow', aspect: 'as wide as it gets' }, cookies: unlocked() }));
    assert.doesNotMatch(sent(), /The image will be/);
  });
});

describe('albums', () => {
  it('creates an album, adds and removes a creation, renames and deletes it', async () => {
    const made = await create({ prompt: 'A yellow kite over a beach' });
    const c = await finished(made.json.id);
    const a = await call(request('/api/albums', { body: { name: 'Beach days' }, cookies: unlocked() }));
    assert.equal(a.status, 201);
    const albumId = a.json.album.id;

    const add = await call(request(`/api/albums/${albumId}/items`, { body: { creationId: c.id }, cookies: unlocked() }));
    assert.equal(add.status, 201);
    const again = await call(request(`/api/albums/${albumId}/items`, { body: { creationId: c.id }, cookies: unlocked() }));
    assert.equal(again.status, 201);

    const list = await call(request('/api/albums', { cookies: unlocked() }));
    assert.equal(list.json.albums[0].count, 1);
    assert.match(list.json.albums[0].cover, /\?v=thumb$/);

    const notMine = await call(request(`/api/albums/${albumId}`, { cookies: unlocked(OTHER) }));
    assert.equal(notMine.status, 404);

    const renamed = await call(request(`/api/albums/${albumId}`, { method: 'PATCH', body: { name: 'Seaside' }, cookies: unlocked() }));
    assert.equal(renamed.status, 200);
    const got = await call(request(`/api/albums/${albumId}`, { cookies: unlocked() }));
    assert.equal(got.json.album.name, 'Seaside');
    assert.equal(got.json.album.items.length, 1);

    const removed = await call(request(`/api/albums/${albumId}/items?creationId=${c.id}`, { method: 'DELETE', cookies: unlocked() }));
    assert.equal(removed.status, 200);
    const del = await call(request(`/api/albums/${albumId}`, { method: 'DELETE', cookies: unlocked() }));
    assert.equal(del.status, 200);
    const gone = await call(request('/api/albums', { cookies: unlocked() }));
    assert.equal(gone.json.albums.length, 0);
  });

  it("won't add someone else's creation", async () => {
    const made = await create({ prompt: 'A snowy owl on a branch' }, unlocked(OTHER));
    await waitForJobs();
    const a = await call(request('/api/albums', { body: { name: 'Birds' }, cookies: unlocked() }));
    const add = await call(request(`/api/albums/${a.json.album.id}/items`, { body: { creationId: made.json.id }, cookies: unlocked() }));
    assert.equal(add.status, 404);
  });
});

describe('lab', () => {
  it('renders one prompt on both models and records what auto would pick', async () => {
    const r = await call(request('/api/lab', { body: { prompt: 'A chalkboard menu that says SOUP OF THE DAY' }, cookies: unlocked() }));
    assert.equal(r.status, 202);
    assert.equal(r.json.run.autoPick.model, 'flux-3.1-fast');
    await waitForJobs();
    const run = await call(request(`/api/lab/${r.json.id}`, { cookies: unlocked() }));
    const lanes = run.json.run.lanes;
    assert.deepEqual(lanes.map((l: { model: { id: string } }) => l.model.id), ['flux-3.1-fast', 'gpt-image-2.6']);
    assert.ok(lanes.every((l: { status: string }) => l.status === 'done'));
    assert.deepEqual(fal.submits().map((x) => x.path).sort(), ['/blackforestlabs/flux-3.1/fast/text-to-image', '/openai/gpt-image-2.6/sunburst/text-to-image']);
    assert.ok(lanes.every((l: { model: { provider: string } }) => l.model.provider === 'fal'));
    const b = await call(request('/api/budget', { cookies: unlocked() }));
    assert.equal(b.json.spentUsd, 0.065);
    assert.equal(run.json.run.dream, null);
  });

  it('keeps the Dream image for an unedited preset', async () => {
    const prompt = 'A red-haired woman in a yellow raincoat handing a blue umbrella to a bald man in a grey suit, both smiling, street photo';
    const r = await call(request('/api/lab', { body: { prompt, presetId: 'two-people' }, cookies: unlocked() }));
    assert.equal(r.json.run.presetId, 'two-people');
    assert.match(r.json.run.dream.url, /seed-dream-two-people/);
    const edited = await call(request('/api/lab', { body: { prompt: `${prompt}, at night`, presetId: 'two-people' }, cookies: unlocked() }));
    assert.equal(edited.json.run.presetId, null);
  });
});

describe('reimagine', () => {
  it('stores the upload without metadata and sends the old image itself to the routed edit model', async () => {
    const old = await sharp({ create: { width: 600, height: 800, channels: 3, background: '#884422' } })
      .withMetadata({ exif: { IFD0: { Copyright: 'secret-camera' } } })
      .jpeg()
      .toBuffer();
    const form = new FormData();
    form.set('image', new File([new Uint8Array(old)], 'old.jpg', { type: 'image/jpeg' }));
    form.set('prompt', 'An old man playing an oud by a window');
    form.set('note', 'Made in Dream in 2022');
    const r = await call(request('/api/reimagine', { form, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    await waitForJobs();
    const list = await call(request('/api/reimagine', { cookies: unlocked() }));
    const mine = list.json.reimaginings.find((x: { id: string }) => x.id === r.json.id);
    assert.equal(mine.after.status, 'done', mine.after.error);
    assert.equal(mine.after.model.id, 'nano-banana-3-edit');
    assert.match(mine.after.routeReason, /oud/);
    assert.equal(mine.after.aspect, '3:4');
    assert.equal(mine.after.source.url, mine.original.url);
    const [submit] = fal.submits();
    assert.match(String(submit.body.prompt), /^Make this picture again/);
    assert.match(String(submit.body.prompt), /An old man playing an oud by a window$/);
    // The critic looked at the old image, and the edit prompt names what it found.
    const critic = mock.chats().find((r) => JSON.stringify(r.body.messages).includes('You check an AI-made picture'));
    assert.ok(critic, 'the critic was asked');
    assert.match(JSON.stringify(critic.body.messages), /data:image\/jpeg;base64,/);
    assert.match(String(submit.body.prompt), /Fix these problems: 1\. Remove the stray red swirl before the word on the sign\. 2\. Give the instrument a proper neck\./);
    assert.match(String(submit.body.prompt), /Leave out the app's watermark badge\./);
    assert.deepEqual(mine.after.fixes, ['Remove the stray red swirl before the word on the sign', 'Give the instrument a proper neck']);
    assert.equal(mine.after.finalPrompt, submit.body.prompt);
    assert.match(String((submit.body.image_urls as string[])[0]), /^data:image\/jpeg;base64,/);
    assert.equal(submit.body.aspect_ratio, '3:4');
    assert.equal(mine.original.note, 'Made in Dream in 2022');
    const orig = await call(request(mine.original.url));
    const bytes = Buffer.from(await orig.res.arrayBuffer());
    assert.equal(bytes.includes(Buffer.from('secret-camera')), false);
  });

  it('falls back to a general remake when the critic does not answer', async () => {
    const form = new FormData();
    form.set('image', await photo(600, 600));
    form.set('prompt', 'A quiet harbor at dawn [critic-down]');
    const r = await call(request('/api/reimagine', { form, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    await waitForJobs();
    const list = await call(request('/api/reimagine', { cookies: unlocked() }));
    const mine = list.json.reimaginings.find((x: { id: string }) => x.id === r.json.id);
    assert.equal(mine.after.status, 'done', mine.after.error);
    assert.equal(mine.after.fixes, null);
    const [submit] = fal.submits();
    assert.match(String(submit.body.prompt), /Redraw anything garbled or malformed/);
    assert.doesNotMatch(String(submit.body.prompt), /Fix these problems|watermark/);
  });

  it('turns Reimagine away when fal is not set up, before spending', async () => {
    process.env.FAL_KEY = '';
    try {
      const form = new FormData();
      form.set('image', await photo(600, 800));
      form.set('prompt', 'An old man playing an oud by a window');
      const r = await call(request('/api/reimagine', { form, cookies: unlocked() }));
      assert.equal(r.status, 501);
      assert.equal(mock.requests.length, 0);
      assert.equal(fal.requests.length, 0);
    } finally {
      process.env.FAL_KEY = TEST_FAL_KEY;
    }
  });

  it('refuses files that are not images', async () => {
    const form = new FormData();
    form.set('image', new File([new Uint8Array(Buffer.from('not an image at all, just text'))], 'x.jpg', { type: 'image/jpeg' }));
    form.set('prompt', 'Something nice');
    const r = await call(request('/api/reimagine', { form, cookies: unlocked() }));
    assert.equal(r.status, 415);
  });
});

describe('photo edits', () => {
  it("edits a photo on FLUX 3.1 Fast edit for a plain prompt, in the photo's shape", async () => {
    const r = await createFromPhoto({ prompt: 'Turn it into a watercolor painting' }, await photo(800, 600));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const c = await finished(r.json.id);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.model.id, 'flux-3.1-fast-edit');
    assert.equal(c.model.provider, 'fal');
    assert.equal(c.aspect, '4:3');
    assert.ok(c.source?.thumbUrl);
    assert.equal(c.costUsd, 0.015);
    assert.equal(c.image.width / c.image.height, 4 / 3);

    const [submit] = fal.submits();
    assert.equal(submit.path, '/blackforestlabs/flux-3.1/fast/edit-image');
    assert.match(String((submit.body.image_urls as string[])[0]), /^data:image\/jpeg;base64,/);
    assert.equal(submit.body.aspect_ratio, '4:3');
    assert.equal(submit.body.resolution, '1k');
    assert.equal(submit.body.sync_mode, true);
    assert.equal(submit.headers['x-fal-store-io'], '0');
    // Status and result come from the owner-and-app URLs that fal hands back.
    const reads = fal.requests.filter((x) => x.method === 'GET');
    assert.ok(reads.length >= 2);
    assert.ok(reads.every((x) => x.path.startsWith('/blackforestlabs/flux-3.1/requests/')));

    // The classifier looked at the photo.
    const user = (mock.chats().at(-1)!.body.messages as Array<{ role: string; content: unknown }>).find((m) => m.role === 'user')!;
    assert.ok(Array.isArray(user.content) && (user.content as Array<{ type: string }>).some((part) => part.type === 'image_url'));

    // The image is on fal's budget; Singular only paid for the classifier.
    const b = await call(request('/api/budget', { cookies: unlocked() }));
    assert.equal(b.json.spentUsd, 0.015);
    assert.equal(b.json.photos.spentUsd, 0.015);
    assert.ok(b.json.messages.spentUsd > 0 && b.json.messages.spentUsd < 0.001, String(b.json.messages.spentUsd));
  });

  it('sends edits with text to Nano Banana 3, in the shape picked', async () => {
    const r = await createFromPhoto({ prompt: 'Add a shop sign that says "OPEN LATE"', aspect: '16:9' }, await photo());
    const c = await finished(r.json.id);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.model.id, 'nano-banana-3-edit');
    assert.equal(c.aspect, '16:9');
    assert.match(c.routeReason, /OPEN LATE/);
    const [submit] = fal.submits();
    assert.equal(submit.path, '/google/nano-banana-3/edit');
    assert.equal(submit.body.aspect_ratio, '16:9');
    assert.equal(submit.body.resolution, '1K');
  });

  it('follows a Fast pick and says what auto would have done', async () => {
    const c = await finished((await createFromPhoto({ prompt: 'Add a sign that says "HELLO"', model: 'fast' }, await photo())).json.id);
    assert.equal(c.model.id, 'flux-3.1-fast-edit');
    assert.match(c.routeReason, /Your pick\. Auto would use Nano Banana 3/);
  });

  it('turns photos away when fal is not set up', async () => {
    process.env.FAL_KEY = '';
    try {
      const r = await createFromPhoto({ prompt: 'Make it night time' }, await photo());
      assert.equal(r.status, 501);
      assert.equal(fal.requests.length, 0);
      const b = await call(request('/api/budget', { cookies: unlocked() }));
      assert.equal(b.json.photos, null);
    } finally {
      process.env.FAL_KEY = TEST_FAL_KEY;
    }
  });

  it('turns down an edit that removes a watermark, before spending', async () => {
    const r = await createFromPhoto({ prompt: 'Remove the watermark in the corner' }, await photo());
    assert.equal(r.status, 422);
    assert.equal(r.json.error, 'blocked');
    assert.equal(fal.requests.length, 0);
    assert.equal(mock.requests.length, 0);
  });

  it('needs a photo and a prompt', async () => {
    assert.equal((await createFromPhoto({ prompt: 'Make it night time' })).status, 400);
    assert.equal((await createFromPhoto({ prompt: 'x' }, await photo())).status, 400);
    const notImage = new File([new Uint8Array(Buffer.from('plain text, not a photo'))], 'x.jpg', { type: 'image/jpeg' });
    assert.equal((await createFromPhoto({ prompt: 'Make it night time' }, notImage)).status, 415);
    assert.equal((await createFromPhoto({ prompt: 'Make it night time' }, await photo(), locked())).status, 403);
    assert.equal(fal.requests.length, 0);
  });

  it('reports what fal turned down, and counts what it may have billed', async () => {
    const policy = await finished((await createFromPhoto({ prompt: 'Make it night time [fal-policy]', model: 'fast' }, await photo())).json.id);
    assert.equal(policy.status, 'blocked');
    assert.match(policy.error, /safety filter/);
    assert.equal(policy.costUsd, 0.015);

    const broke = await finished((await createFromPhoto({ prompt: 'Make it night time [fal-403]' }, await photo())).json.id);
    assert.equal(broke.status, 'failed');
    assert.match(broke.error, /fal balance is used up/);
    assert.equal(broke.costUsd, 0);

    const down = await finished((await createFromPhoto({ prompt: 'Make it night time [fal-500]' }, await photo())).json.id);
    assert.equal(down.status, 'failed');
    assert.equal(down.costUsd, 0);
  });

  it('counts edits and new images against the one image budget on fal', async () => {
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.05';
    try {
      assert.equal((await createFromPhoto({ prompt: 'Make it night time', model: 'fast' }, await photo())).status, 202);
      await waitForJobs();
      const second = await createFromPhoto({ prompt: 'Make it snow' }, await photo());
      assert.equal(second.status, 429);
      assert.match(second.json.message, /image budget is used up/);
      // $0.015 spent: a FLUX 3.1 Fast image ($0.015) still fits under $0.05, GPT Image 2.6 ($0.05) does not.
      assert.equal((await create({ prompt: 'A fox in the snow', model: 'fast' })).status, 202);
      assert.equal((await create({ prompt: 'A fox in the snow', model: 'best' })).status, 429);
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
  });

  it('gives up after the timeout and cancels the request', async () => {
    process.env.IMAGE_TIMEOUT_MS = '1200';
    try {
      const c = await finished((await createFromPhoto({ prompt: 'Make it night time [slow:5000]', model: 'fast' }, await photo())).json.id);
      assert.equal(c.status, 'failed');
      assert.match(c.error, /took too long/);
      assert.equal(c.costUsd, 0.015, 'it was running, so fal may bill it');
      await until(() => fal.cancels().length > 0);
      assert.equal(fal.cancels().length, 1);
      assert.match(fal.cancels()[0].path, /^\/blackforestlabs\/flux-3\.1\/requests\/[^/]+\/cancel$/);
    } finally {
      delete process.env.IMAGE_TIMEOUT_MS;
    }
  });
});
