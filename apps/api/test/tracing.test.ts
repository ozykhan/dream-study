// Traces (src/tracing.ts): with an OTLP endpoint set, each request is one trace that a thread can
// read back without the database: the message, the agent's answer, the route, what went to fal,
// and how the creation ended. Photos and keys never go into one.

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import sharp from 'sharp';
import { clipForTrace, describeDataUri, routeOf, withoutPhotos } from '../src/tracing';
import { waitForJobs } from '../src/runtime';
import { call, request, setupApp, unlocked } from './helpers/app';
import { TEST_FAL_KEY } from './helpers/mock-fal';
import { startMockOtlp, type MockOtlp, type ReceivedSpan } from './helpers/mock-otlp';
import { TEST_KEY } from './helpers/mock-singular';

let app: Awaited<ReturnType<typeof setupApp>>;
let otlp: MockOtlp;

before(async () => {
  otlp = await startMockOtlp();
  app = await setupApp({
    OTEL_EXPORTER_OTLP_ENDPOINT: otlp.url,
    OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
    OTEL_EXPORTER_OTLP_HEADERS: 'x-test-auth=receiver-token',
    OTEL_BSP_SCHEDULE_DELAY: '20',
  });
});
after(async () => {
  await app.close();
  await otlp.close();
  for (const k of ['OTEL_EXPORTER_OTLP_ENDPOINT', 'OTEL_EXPORTER_OTLP_PROTOCOL', 'OTEL_EXPORTER_OTLP_HEADERS', 'OTEL_BSP_SCHEDULE_DELAY']) delete process.env[k];
});
beforeEach(async () => {
  await waitForJobs();
  otlp.spans.length = 0;
});

/** Waits until a span with this name (and, if given, this attribute value) has arrived. */
async function arrived(name: string, attr?: [string, unknown], ms = 3000): Promise<ReceivedSpan> {
  const end = Date.now() + ms;
  for (;;) {
    const found = otlp.spans.find((s) => s.name === name && (!attr || s.attributes[attr[0]] === attr[1]));
    if (found) return found;
    if (Date.now() > end) assert.fail(`no ${name} span arrived; got ${[...new Set(otlp.spans.map((s) => s.name))].join(', ')}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const inTrace = (traceId: string) => otlp.spans.filter((s) => s.traceId === traceId);
const allValues = () => otlp.spans.flatMap((s) => Object.values(s.attributes).map(String));

describe('traces', () => {
  it("puts the check of a finished image in its render's trace", async () => {
    const r = await call(request('/api/creations', { body: { prompt: 'A cafe shop sign that says "OPEN" [review-flaw]', styleId: 'none' }, cookies: unlocked() }));
    assert.equal(r.status, 202);
    await waitForJobs();
    const run = await arrived('runCreation', ['creation.id', r.json.id]);
    const check = await arrived('reviewCreation', ['creation.id', r.json.id]);
    assert.equal(check.traceId, run.traceId);
    assert.equal(check.parentSpanId, run.spanId);
    assert.equal(check.attributes['review.state'], 'flawed');
    assert.equal(check.attributes['review.flaw'], 'the sign reads OPNE instead of OPEN');
    assert.match(String(check.attributes['review.fix']), /^Correct the sign to read OPEN/);
    // Its call to the small model is in there too, with the image described by its size, never its bytes.
    const llm = inTrace(run.traceId).find((s) => s.name === 'recordedChat' && s.attributes['llm.purpose'] === 'review');
    assert.ok(llm, 'the critic call is in the trace');
    assert.ok(!allValues().some((v) => v.includes('base64,')));
  });

  it('puts a render in one trace: the request, the route, the classifier call, fal and the outcome', async () => {
    const r = await call(request('/api/creations', { body: { prompt: 'A lighthouse on a cliff in a thunderstorm', styleId: 'golden-hour' }, cookies: unlocked() }));
    assert.equal(r.status, 202);
    await waitForJobs();
    const run = await arrived('runCreation', ['creation.status', 'done']);
    assert.equal(run.attributes['creation.id'], r.json.id);
    assert.equal(run.attributes['creation.model'], 'flux-3.1-fast');
    assert.equal(run.attributes['creation.route_source'], 'classifier');
    assert.match(String(run.attributes['creation.route_reason']), /fast model is enough/);
    assert.match(String(run.attributes['creation.final_prompt']), /golden-hour sunlight/);
    assert.equal(run.attributes['creation.cost_usd'], 0.015);

    await arrived('POST /api/creations');
    const spans = inTrace(run.traceId);
    const named = (n: string) => spans.find((s) => s.name === n);
    // The request that started the render is in the same trace, as its root.
    const roots = spans.filter((s) => !spans.some((p) => p.spanId === s.parentSpanId));
    assert.deepEqual(
      roots.map((s) => s.name),
      ['POST /api/creations'],
    );
    assert.equal(roots[0].attributes['http.response.status_code'], 202);

    const route = named('routePrompt')!;
    assert.equal(route.attributes['route.model'], 'flux-3.1-fast');
    assert.equal(route.attributes['route.blocked'], false);

    const chat = named('Singular.chat')!;
    assert.equal(chat.attributes['gen_ai.request.model'], 'anthropic/claude-haiku-5.5');
    assert.equal(chat.attributes['gen_ai.prompt.0.role'], 'system');
    assert.match(String(chat.attributes['gen_ai.prompt.1.content']), /lighthouse/);
    assert.match(String(chat.attributes['gen_ai.completion']), /"model"|"safe"/);
    assert.ok(Number(chat.attributes['gen_ai.usage.input_tokens']) > 0);
    assert.equal(named('recordedChat')!.attributes['llm.purpose'], 'route');

    const falRun = named('Fal.run')!;
    assert.equal(falRun.attributes['fal.endpoint'], 'blackforestlabs/flux-3.1/fast/text-to-image');
    const input = JSON.parse(String(falRun.attributes['fal.input']));
    assert.equal(input.prompt, run.attributes['creation.final_prompt']);
    assert.ok(String(falRun.attributes['fal.request_id']).length > 0);
    // Status polls make no spans of their own; the count is on the run.
    assert.ok(Number(falRun.attributes['fal.polls']) >= 1);
    assert.deepEqual(
      spans.filter((s) => s.name.startsWith('GET 127.0.0.1')).length,
      1,
      'of the GETs to fal, only the result fetch is a span',
    );

    // The exporter sent the receiver's header.
    assert.ok(otlp.headers.includes('receiver-token'));
  });

  it('keeps photos and keys out: a photo edit shows the image as its size', async () => {
    const bytes = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
    const form = new FormData();
    form.set('image', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
    form.set('prompt', 'Turn it into a watercolor painting');
    const r = await call(request('/api/creations', { form, cookies: unlocked() }));
    assert.equal(r.status, 202);
    await waitForJobs();
    const run = await arrived('runCreation', ['creation.status', 'done']);
    const falRun = inTrace(run.traceId).find((s) => s.name === 'Fal.run')!;
    const input = JSON.parse(String(falRun.attributes['fal.input']));
    assert.match(String(input.image_urls?.[0] ?? input.image_url), /^\[image\/jpeg, \d+ KB\]$/);
    // The classifier saw a small copy of the photo; the trace only says it was there.
    const chat = inTrace(run.traceId).find((s) => s.name === 'Singular.chat')!;
    assert.match(String(chat.attributes['gen_ai.prompt.1.content']), /\[image\/(jpeg|webp|png), \d+ KB\]/);

    const values = allValues();
    assert.ok(!values.some((v) => v.includes('base64')), 'no data URI in any span');
    assert.ok(!values.some((v) => v.includes(TEST_KEY) || v.includes(TEST_FAL_KEY)), 'no key in any span');
  });

  it("puts a chat turn's message, the agent's answer and the image it started in the trace", async () => {
    const r = await call(request('/api/chat', { body: { text: 'a red fox in fresh snow', styleId: 'realistic', aspect: '1:1', model: 'auto' }, cookies: unlocked() }));
    assert.equal(r.status, 202);
    await waitForJobs();
    const run = await arrived('runCreation', ['creation.status', 'done']);
    // The render ends inside the message now (the loop waits for it), so the request's own span comes after it.
    await arrived('POST /api/chat');
    const spans = inTrace(run.traceId);
    const turn = spans.find((s) => s.attributes['chat.action'] !== undefined)!;
    assert.equal(turn.name, 'chatTurn');
    assert.equal(turn.attributes['chat.text'], 'a red fox in fresh snow');
    assert.equal(turn.attributes['chat.action'], 'create');
    assert.equal(turn.attributes['chat.creation_ids'], r.json.creationId);
    assert.equal(turn.attributes['chat.thread'], r.json.thread);
    const agent = spans.find((s) => s.name === 'runAgent')!;
    assert.equal(agent.attributes['agent.action'], 'create');
    assert.match(String(agent.attributes['agent.plan']), /fox/);
    assert.ok(spans.some((s) => s.name === 'recordedChat' && s.attributes['llm.purpose'] === 'agent'));
    // Each step of the loop after the answer is a span of the same trace: the wait for the render and the check of it.
    const wait = spans.find((s) => s.name === 'waitForRender')!;
    assert.equal(wait.attributes['wait.status'], 'done');
    // A send that waits for its turn waits 30 s at most for a render, to answer before Vercel's 120 s.
    assert.equal(Number(wait.attributes['wait.max_ms']), 30_000);
    assert.ok(spans.some((s) => s.name === 'runCheck' && s.attributes['check.ok'] === true));
    assert.ok(spans.some((s) => s.name === 'recordedChat' && s.attributes['llm.purpose'] === 'agent-check'));
    assert.equal(turn.attributes['chat.agent_calls'], 2);
    assert.match(String(turn.attributes['chat.check']), /"ok":true/);
  });

  it("runs a live turn after its request, in the request's trace", async () => {
    const r = await call(request('/api/chat', { body: { text: 'a red fox in deep snow', styleId: 'realistic', aspect: '1:1', model: 'auto', live: true }, cookies: unlocked() }));
    assert.equal(r.status, 202);
    assert.equal(r.json.working, true);
    await waitForJobs();
    const turn = await arrived('chatTurn', ['chat.text', 'a red fox in deep snow']);
    assert.equal(turn.attributes['chat.live'], true);
    assert.equal(turn.attributes['chat.action'], 'create');
    const sent = inTrace(turn.traceId).find((s) => s.name === 'POST /api/chat');
    assert.ok(sent, 'the request that started the turn is in the same trace');
    assert.ok(inTrace(turn.traceId).some((s) => s.name === 'runCheck'));
    // A live turn answers no request, so it can wait out a render held in fal's queue.
    const wait = inTrace(turn.traceId).find((s) => s.name === 'waitForRender')!;
    assert.ok(Number(wait.attributes['wait.max_ms']) > 100_000, String(wait.attributes['wait.max_ms']));
  });

  it('makes no span for image files', async () => {
    const r = await call(request('/api/creations', { body: { prompt: 'A teapot on a wooden table' }, cookies: unlocked() }));
    await waitForJobs();
    const run = await arrived('runCreation', ['creation.id', r.json.id]);
    otlp.spans.length = 0;
    const img = await call(request(`/api/images/${run.attributes['creation.image_id']}`));
    assert.equal(img.status, 200);
    await call(request(`/api/creations/${r.json.id}`, { cookies: unlocked() }));
    await arrived('GET /api/creations/:id');
    assert.ok(!otlp.spans.some((s) => String(s.attributes['url.path'] ?? '').startsWith('/api/images/')));
  });
});

describe('trace values', () => {
  it('names a request by its path, with ids as :id', () => {
    assert.equal(routeOf('/api/creations/4f2c1a3b-1111-4111-8111-111111111111?v=thumb'), '/api/creations/:id');
    assert.equal(routeOf('/api/chat'), '/api/chat');
  });

  it('describes a data URI by its type and size', () => {
    const uri = `data:image/png;base64,${Buffer.alloc(30_000).toString('base64')}`;
    assert.equal(describeDataUri(uri), '[image/png, 29 KB]');
    assert.equal(describeDataUri('https://example.com/a.png'), 'https://example.com/a.png');
    assert.deepEqual(withoutPhotos({ a: [uri, 'x'], b: 2 }), { a: ['[image/png, 29 KB]', 'x'], b: 2 });
  });

  it('cuts long text under the limit, keeping its start and its end', () => {
    const text = `START ${'ğ'.repeat(20_000)} END`;
    const cut = clipForTrace(text, 15_000);
    assert.ok(Buffer.byteLength(cut) <= 15_000);
    assert.ok(cut.startsWith('START'));
    assert.ok(cut.endsWith('END'));
    assert.match(cut, /characters left out/);
    assert.equal(clipForTrace('short'), 'short');
  });
});
