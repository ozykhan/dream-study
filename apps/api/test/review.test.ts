// Every finished image is checked against what was asked for (src/review.ts): by the chat agent for
// the one image a message makes, by the small critic model for the rest. The verdict is on the
// image, with a fix one tap away. Over HTTP like the frontend, against the mock Singular (which
// answers the critic by markers in the prompt) and the mock fal.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { chatMessages, creations, llmCalls } from '../src/db/schema';
import { checkView, parseReview, PENDING_STALE_MS, REVIEW_MAX_TOKENS, REVIEW_TIMEOUT_MS, reviewCreation, reviewEstimateUsd, saveCheck } from '../src/review';
import { runApp, waitForJobs } from '../src/runtime';
import { call, getDb, OTHER, request, setupApp, unlocked } from './helpers/app';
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

const create = (prompt: string, cookies = unlocked()) => call(request('/api/creations', { body: { prompt, styleId: 'none' }, cookies }));

async function finished(id: string, cookies = unlocked()) {
  await waitForJobs();
  const r = await call(request(`/api/creations/${id}`, { cookies }));
  assert.equal(r.status, 200);
  return r.json.creation;
}

const SYSTEM = 'You check a picture an image model has just made';
const isReview = (body: Record<string, unknown>) => JSON.stringify(body.messages).includes(SYSTEM);
const reviews = () => mock.chats().filter((c) => isReview(c.body));
const purposes = async () => (await (await getDb()).select().from(llmCalls)).map((c) => c.purpose).sort();
const chips = { styleId: 'realistic', aspect: '1:1', model: 'auto' };
const say = (text: string) => call(request('/api/chat', { body: { text, ...chips }, cookies: unlocked() }));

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

describe('checking images made outside the chat', () => {
  it('checks an image from POST /api/creations once it renders, and says nothing more when it is clean', async () => {
    const r = await create('A fox asleep in the snow');
    assert.equal(r.status, 202);
    // Until it is made, there is nothing to show.
    assert.equal(r.json.creation.check, null);
    const c = await finished(r.json.id);
    assert.equal(c.status, 'done');
    assert.deepEqual(c.check, { state: 'clean', by: 'critic', flaw: null, canFix: false, fixedBy: null, why: null });
    // One check on the small model, after the classifier, with the image and the prompt.
    assert.deepEqual(await purposes(), ['review', 'route']);
    const [sent] = reviews();
    assert.equal(sent.body.model, 'anthropic/claude-haiku-5.5');
    const content = (sent.body.messages as Array<{ content: unknown }>)[1].content as Array<{ type: string; text?: string }>;
    assert.match(content[0].text!, /a new picture/);
    assert.match(content[0].text!, /A fox asleep in the snow/);
    assert.deepEqual(
      content.map((p) => p.type),
      ['text', 'image_url'],
    );
    const call0 = (await (await getDb()).select().from(llmCalls)).find((x) => x.purpose === 'review')!;
    assert.equal(call0.creationId, r.json.id);
  });

  it('shows a misspelled sign on the image, with a fix one tap away', async () => {
    const r = await create('A cafe shop sign that says "OPEN" [review-flaw]');
    const c = await finished(r.json.id);
    assert.deepEqual(c.check, { state: 'flawed', by: 'critic', flaw: 'the sign reads OPNE instead of OPEN', canFix: true, fixedBy: null, why: null });
    // Someone else can't see the image at all; the fix is only the visitor's to ask for.
    const other = await call(request(`/api/creations/${r.json.id}`, { cookies: unlocked(OTHER) }));
    assert.equal(other.status, 404);
  });

  it("makes the fix as an edit of the image, once, and checks it too", async () => {
    const r = await create('A cafe shop sign that says "OPEN" [review-flaw]');
    const first = await finished(r.json.id);
    const fix = await call(request(`/api/creations/${r.json.id}/fix`, { method: 'POST', cookies: unlocked() }));
    assert.equal(fix.status, 202, JSON.stringify(fix.json));
    assert.notEqual(fix.json.id, r.json.id);
    const made = await finished(fix.json.id);
    assert.equal(made.status, 'done');
    assert.equal(made.prompt, 'Correct the sign to read OPEN, and everything else unchanged');
    assert.equal(made.source.url, first.image.url);
    assert.equal(made.aspect, first.aspect);
    // The fix is checked like any image, against the change it asked for, with the image it changed.
    assert.equal(made.check.state, 'clean');
    const sent = reviews().at(-1)!;
    const content = (sent.body.messages as Array<{ content: unknown }>)[1].content as Array<{ type: string; text?: string }>;
    assert.match(content[0].text!, /an edit of the picture shown second/);
    assert.equal(content.filter((p) => p.type === 'image_url').length, 2);

    // The image now links to its fix, and asking again returns that fix instead of a second one.
    const before = await finished(r.json.id);
    assert.equal(before.check.fixedBy, fix.json.id);
    assert.equal(before.check.canFix, false);
    const again = await call(request(`/api/creations/${r.json.id}/fix`, { method: 'POST', cookies: unlocked() }));
    assert.equal(again.json.id, fix.json.id);
    await waitForJobs();
    assert.equal(fal.submits().length, 2);
  });

  it('turns a fix down for an image with nothing to fix, someone else’s image, or behind the lock', async () => {
    const clean = await create('A fox asleep in the snow');
    await finished(clean.json.id);
    const r = await call(request(`/api/creations/${clean.json.id}/fix`, { method: 'POST', cookies: unlocked() }));
    assert.equal(r.status, 409);
    const unfixable = await create('A cat cafe sign [review-unfixable]');
    const u = await finished(unfixable.json.id);
    assert.deepEqual([u.check.state, u.check.flaw, u.check.canFix], ['flawed', 'the cafe is missing', false]);
    assert.equal((await call(request(`/api/creations/${unfixable.json.id}/fix`, { method: 'POST', cookies: unlocked() }))).status, 409);

    const flawed = await create('A cafe shop sign that says "OPEN" [review-flaw]');
    await finished(flawed.json.id);
    assert.equal((await call(request(`/api/creations/${flawed.json.id}/fix`, { method: 'POST', cookies: unlocked(OTHER) }))).status, 404);
    const lockedOut = await call(request(`/api/creations/${flawed.json.id}/fix`, { method: 'POST', cookies: { ds_vid: unlocked().ds_vid } }));
    assert.ok(lockedOut.status === 401 || lockedOut.status === 403, String(lockedOut.status));
    await waitForJobs();
    assert.equal(fal.submits().length, 3);
  });

  it('holds a fix to the usual limits', async () => {
    const r = await create('A cafe shop sign that says "OPEN" [review-flaw]');
    await finished(r.json.id);
    const fix = await withEnv({ FAL_DAILY_SPEND_CAP_USD: '0.02' }, () => call(request(`/api/creations/${r.json.id}/fix`, { method: 'POST', cookies: unlocked() })));
    assert.equal(fix.status, 429);
    const after = await finished(r.json.id);
    assert.equal(after.check.canFix, true);
    assert.equal(after.check.fixedBy, null);
  });

  it('shows the image as not checked when the check fails or its answer cannot be read', async () => {
    for (const marker of ['[review-down]', '[review-garbage]']) {
      const r = await create(`A lighthouse on a cliff ${marker}`);
      const c = await finished(r.json.id);
      assert.equal(c.status, 'done', marker);
      assert.ok(c.image, marker);
      assert.deepEqual(c.check, { state: 'unchecked', by: 'critic', flaw: null, canFix: false, fixedBy: null, why: 'failed' }, marker);
    }
    // The call that failed is recorded, at no cost.
    const failed = (await (await getDb()).select().from(llmCalls)).filter((x) => x.purpose === 'review' && !x.ok);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].costUsd, 0);
  });

  it('skips the check when the chat budget has no room for it, and says so', async () => {
    const r = await create('A fox asleep in the snow');
    await finished(r.json.id);
    // The same image, waiting for its check when the day's Singular budget is gone.
    await runApp(saveCheck(r.json.id, { state: 'pending', by: 'critic' }));
    mock.reset();
    await withEnv({ DAILY_SPEND_CAP_USD: '0.0001' }, () => runApp(reviewCreation(r.json.id)));
    assert.equal(reviews().length, 0);
    const c = await finished(r.json.id);
    assert.deepEqual([c.check.state, c.check.why], ['unchecked', 'budget']);
  });

  it('checks both lanes of a Lab run', async () => {
    const r = await call(request('/api/lab', { body: { prompt: 'A chalkboard menu that says SOUP OF THE DAY' }, cookies: unlocked() }));
    assert.equal(r.status, 202);
    await waitForJobs();
    const run = await call(request(`/api/lab/${r.json.id}`, { cookies: unlocked() }));
    assert.deepEqual(
      run.json.run.lanes.map((l: { check: { state: string; by: string } }) => [l.check.state, l.check.by]),
      [
        ['clean', 'critic'],
        ['clean', 'critic'],
      ],
    );
    assert.equal(reviews().length, 2);
  });
});

describe('checking images in the chat', () => {
  it('checks each route of a set and marks which came out clean', async () => {
    // The critic finds the words wrong on the route with flat colour blocks.
    mock.onChat((body) => {
      if (isReview(body) && JSON.stringify(body.messages).includes('flat colour blocks')) {
        return { status: 200, body: { choices: [{ message: { content: JSON.stringify({ ok: false, flaw: 'the poster reads TAE instead of TEA', fix: 'Correct the word to read TEA, and everything else unchanged' }) }, finish_reason: 'stop' }], usage: { prompt_tokens: 2000, completion_tokens: 40 } } };
      }
      return defaultChat(body);
    });
    const r = await say('Three directions for a poster of a tea shop');
    assert.equal(r.json.agent.directions.length, 3);
    await waitForJobs();
    const chat = await call(request('/api/chat', { cookies: unlocked() }));
    const routes = chat.json.messages[1].directions as Array<{ name: string; creation: { check: { state: string; by: string; flaw: string | null; canFix: boolean } } }>;
    assert.deepEqual(
      routes.map((d) => [d.name, d.creation.check.state]),
      [
        ['Quiet morning', 'clean'],
        ['Bold graphic', 'flawed'],
        ['Night market', 'clean'],
      ],
    );
    const bold = routes[1].creation.check;
    assert.deepEqual([bold.by, bold.flaw, bold.canFix], ['critic', 'the poster reads TAE instead of TEA', true]);
    // The agent's own check of one image is not run on a set.
    assert.ok(!(await purposes()).includes('agent-check'));
  });

  it("keeps what the agent saw on the image it checked, and doesn't check it twice", async () => {
    const r = await say('A cat cafe sign that says "OPEN" [check-flaw]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    await waitForJobs();
    const first = await finished(r.json.earlier[0].creation.id);
    const fixed = await finished(r.json.creationId);
    // The first image had the flaw and links to the agent's fix of it; the fix came out right.
    assert.deepEqual([first.check.state, first.check.by, first.check.flaw, first.check.fixedBy], ['flawed', 'agent', 'the sign reads OPNE instead of OPEN', fixed.id]);
    assert.deepEqual([fixed.check.state, fixed.check.by], ['clean', 'agent']);
    assert.equal(reviews().length, 0);
  });

  it('hands an image the agent could not look at to the critic', async () => {
    const r = await say('A lighthouse on a cliff [check-down]');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const c = await finished(r.json.creationId);
    assert.deepEqual([c.check.state, c.check.by], ['clean', 'critic']);
    assert.equal(reviews().length, 1);
  });

  it('checks an image made when the agent was down', async () => {
    const r = await say('A teapot on a windowsill [agent-down]');
    const c = await finished(r.json.creationId);
    assert.deepEqual([c.check.state, c.check.by], ['clean', 'critic']);
  });
});

describe('the check as pages see it', () => {
  const done = { status: 'done' as const, imageId: 'img', finishedAt: new Date(1_000_000) };

  it('says checking while the check runs, and not checked once it never answered', () => {
    const meta = { check: { state: 'pending' as const, by: 'critic' as const } };
    assert.equal(checkView({ ...done, meta }, true, 1_000_000 + 2_000)?.state, 'checking');
    assert.deepEqual(checkView({ ...done, meta }, true, 1_000_000 + PENDING_STALE_MS + 1), { state: 'unchecked', by: 'critic', flaw: null, canFix: false, fixedBy: null, why: 'stale' });
    // Nothing before the image is made, and nothing for an image made before checks.
    assert.equal(checkView({ ...done, status: 'running', imageId: null, meta }, true), null);
    assert.equal(checkView({ ...done, meta: null }, true), null);
  });

  it('offers the fix only to the visitor whose image it is', () => {
    const meta = { check: { state: 'flawed' as const, by: 'critic' as const, flaw: 'the sign reads OPNE', fix: 'Correct the sign', fixedBy: 'f1' } };
    assert.deepEqual(checkView({ ...done, meta: { check: { ...meta.check, fixedBy: undefined } } }, false), { state: 'flawed', by: 'critic', flaw: 'the sign reads OPNE', canFix: false, fixedBy: null, why: null });
    assert.deepEqual(checkView({ ...done, meta }, true), { state: 'flawed', by: 'critic', flaw: 'the sign reads OPNE', canFix: false, fixedBy: 'f1', why: null });
  });

  it("reads the critic's answer leniently", () => {
    assert.deepEqual(parseReview('```json\n{"ok": true, "flaw": "", "fix": ""}\n```'), { ok: true, flaw: null, fix: null });
    assert.deepEqual(parseReview('{"flaw": "the clock has two hour hands.", "fix": "Remove the second hour hand"}'), { ok: false, flaw: 'the clock has two hour hands', fix: 'Remove the second hour hand' });
    assert.deepEqual(parseReview('{"ok": false}'), { ok: false, flaw: 'something does not match what was asked for', fix: null });
    assert.deepEqual(parseReview('{"ok": true, "flaw": "x", "fix": "y"}'), { ok: true, flaw: null, fix: null });
    assert.throws(() => parseReview('Looks lovely!'));
  });

  it('leaves Haiku room to think before it answers, and time to write all of it', () => {
    // A hard picture used all of 1,000 tokens and wrote no answer (2026-12-09); Haiku 5.5 wrote
    // about 40 tokens a second at its slowest.
    assert.ok(REVIEW_MAX_TOKENS >= 3000);
    assert.ok(REVIEW_TIMEOUT_MS >= (REVIEW_MAX_TOKENS / 40) * 1000);
    // Still a fifth of a cent at most.
    assert.ok(reviewEstimateUsd('anthropic/claude-haiku-5.5') < 0.002);
  });

  it('is stored without touching the rest of the meta', async () => {
    const r = await create('A fox asleep in the snow');
    await finished(r.json.id);
    await runApp(saveCheck(r.json.id, { state: 'clean', by: 'agent' }));
    const [row] = await (await getDb()).select().from(creations).where(eq(creations.id, r.json.id));
    assert.deepEqual(row.meta?.check, { state: 'clean', by: 'agent' });
    assert.ok(row.meta?.size, 'the size the render was asked for is still there');
  });
});
