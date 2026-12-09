// Edits of a marked area: the marks in the contract, the mask and crop maths, and the chat path
// over HTTP against the mock Singular and the mock fal (FLUX.1 Fill [pro], FLUX Erase, GPT Image 2 edit, SAM 3).

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { Effect, Schema } from 'effect';
import sharp from 'sharp';
import { describeMarks, markShapes, Marks, marksBounds, placeWords, segmentCalls, tidyMarks, type Mark } from '@dream-study/contract/marks';
import { agentSystemPrompt, areaOnly, cleanObject, guessArea, guessErase, guessObject, parseAgentAnswer, planFromAnswer, type AgentContext, type AgentImage } from '../src/agent';
import { chatMessages, creations, llmCalls } from '../src/db/schema';
import { buildMaskInput, buildSegmentInput } from '../src/fal';
import { ERASE_NOTE, maskEditPrompt } from '../src/prompts';
import { CROP_MAX_PIXELS, CROP_MIN_PIXELS, cutRegion, FEATHER, GROW, growMask, maskBounds, paintMarks, pasteBack, planCrop, traceFrom } from '../src/regions';
import { decide, decideErase, markedWords, maskSignals } from '../src/router';
import { waitForJobs } from '../src/runtime';
import { call, getDb, request, setupApp, unlocked } from './helpers/app';
import type { MockFal } from './helpers/mock-fal';
import type { MockSingular } from './helpers/mock-singular';

const decodeMarks = Schema.decodeUnknownSync(Marks);

describe('marks', () => {
  it('takes brush strokes, boxes and points in 0 to 1, and turns down the rest', () => {
    const ok = decodeMarks([
      { tool: 'brush', size: 0.06, points: [[0.1, 0.2], [0.15, 0.25]] },
      { tool: 'box', box: [0.5, 0.5, 0.8, 0.9] },
      { tool: 'point', at: [0.3, 0.7] },
    ]);
    assert.equal(ok.length, 3);
    assert.throws(() => decodeMarks([]), /Mark the area first/);
    assert.throws(() => decodeMarks([{ tool: 'point', at: [1.2, 0.5] }]));
    assert.throws(() => decodeMarks([{ tool: 'box', box: [0.5, 0.5, 0.501, 0.9] }]), /too small/);
    assert.throws(() => decodeMarks(Array.from({ length: 4 }, () => ({ tool: 'point', at: [0.5, 0.5] }))), /at most 3 points/);
    assert.throws(() => decodeMarks([{ tool: 'lasso', points: [] }]));
  });

  it('tidies a box drawn backwards and rounds coordinates', () => {
    const [box] = tidyMarks([{ tool: 'box', box: [0.8, 0.9, 0.123456789, 0.2] }]);
    assert.deepEqual(box, { tool: 'box', box: [0.1235, 0.2, 0.8, 0.9] });
  });

  it('draws the same shapes in pixels for the page and the mask', () => {
    const shapes = markShapes([{ tool: 'brush', size: 0.1, points: [[0.5, 0.5]] }, { tool: 'point', at: [0.25, 0.5] }], 2000, 1000, 0.1);
    assert.deepEqual(shapes[0], { kind: 'stroke', points: [[1000, 500]], width: 100 });
    assert.deepEqual(shapes[1], { kind: 'dot', x: 500, y: 500, r: 100 });
  });

  it('says where the marks are and how big, for the agent', () => {
    assert.equal(placeWords(0.1, 0.1), 'the top left');
    assert.equal(placeWords(0.5, 0.5), 'the centre');
    assert.equal(placeWords(0.9, 0.5), 'the middle right');
    assert.equal(describeMarks([{ tool: 'box', box: [0.4, 0.4, 0.6, 0.6] }]), 'a box in the centre, about 4% of the image');
    assert.equal(describeMarks([{ tool: 'point', at: [0.8, 0.9] }]), 'a point in the bottom right');
    assert.match(describeMarks([{ tool: 'point', at: [0.1, 0.1] }, { tool: 'box', box: [0.4, 0.4, 0.6, 0.6] }]), /^2 marks: a point in the top left; a box/);
    const b = marksBounds([{ tool: 'brush', size: 0.1, points: [[0.5, 0.5]] }], 2);
    assert.deepEqual(b, { x0: 0.475, y0: 0.45, x1: 0.525, y1: 0.55 });
  });

  it('counts a SAM 3 call per point only when the marks are on a named thing', () => {
    const marks: Mark[] = [{ tool: 'point', at: [0.5, 0.5] }, { tool: 'point', at: [0.2, 0.2] }, { tool: 'box', box: [0, 0, 0.5, 0.5] }];
    assert.equal(segmentCalls({ marks, area: 'object', object: 'hand' }), 2);
    assert.equal(segmentCalls({ marks, area: 'object', object: null }), 0);
    assert.equal(segmentCalls({ marks, area: 'spot', object: null }), 0);
  });
});

describe('marked edit maths', () => {
  it('crops around the marks with context, at most 1 MP in multiples of 32 and at least what GPT Image 2 takes', () => {
    for (const [W, H] of [
      [1024, 1024],
      [1280, 720],
      [720, 1280],
      [256, 256],
      [2048, 1365],
    ]) {
      for (const b of [
        { x0: 10, y0: 10, x1: 40, y1: 30 },
        { x0: W / 2 - 5, y0: H / 2 - 5, x1: W / 2 + 5, y1: H / 2 + 5 },
        { x0: 0, y0: 0, x1: W, y1: H },
        { x0: W - 30, y0: 0, x1: W, y1: H },
      ]) {
        const c = planCrop(b, W, H);
        assert.ok(c.left >= 0 && c.top >= 0 && c.left + c.width <= W && c.top + c.height <= H, `inside ${W}x${H} ${JSON.stringify(c)}`);
        assert.ok(c.left <= b.x0 && c.top <= b.y0 && c.left + c.width >= b.x1 && c.top + c.height >= b.y1, `covers the marks ${JSON.stringify(c)}`);
        assert.equal(c.outW % 32, 0);
        assert.equal(c.outH % 32, 0);
        assert.ok(c.outW * c.outH <= CROP_MAX_PIXELS, `${c.outW}x${c.outH}`);
        assert.ok(c.outW * c.outH >= CROP_MIN_PIXELS, `${c.outW}x${c.outH}`);
      }
    }
    // A small mark gets context of at least 45% of the short side, and more pixels than it had.
    const small = planCrop({ x0: 500, y0: 500, x1: 520, y1: 520 }, 1024, 1024);
    assert.ok(small.width >= 460 && small.outW > small.width);
  });

  it('finds what a mask covers', () => {
    const data = Buffer.alloc(10 * 10);
    assert.equal(maskBounds({ data, width: 10, height: 10 }), null);
    data[3 * 10 + 4] = 255;
    data[6 * 10 + 7] = 255;
    assert.deepEqual(maskBounds({ data, width: 10, height: 10 }), { x0: 4, y0: 3, x1: 8, y1: 7 });
  });

  it('keeps only the part of a segmentation under the point', () => {
    // Two blobs; the point is on the right one, or just beside it.
    const grid = Buffer.alloc(20 * 10);
    for (let y = 2; y < 6; y++) for (let x = 1; x < 5; x++) grid[y * 20 + x] = 255;
    for (let y = 3; y < 8; y++) for (let x = 12; x < 18; x++) grid[y * 20 + x] = 255;
    const right = traceFrom(grid, 20, 10, 14, 5);
    assert.equal(right?.count, 30);
    assert.equal(right?.data[3 * 20 + 2], 0, 'the other blob is left out');
    assert.equal(traceFrom(grid, 20, 10, 11, 5)?.count, 30, 'a point just off the edge still finds it');
    assert.equal(traceFrom(grid, 20, 10, 8, 9), null);
  });

  it('asks each mask model in its own words', () => {
    assert.equal(maskEditPrompt('flux-fill-pro', 'a red kite.'), 'a red kite. Match the surrounding image: the same style, light, colours and perspective.');
    assert.match(maskEditPrompt('gpt-image-2-mask', 'a red kite'), /^Change only the masked area so it shows: a red kite\. /);
    const fill = buildMaskInput('flux-fill-pro', { prompt: 'p', imageUri: 'data:i', maskUri: 'data:m', width: 992, height: 992 });
    assert.equal(fill.image_url, 'data:i');
    assert.equal(fill.mask_url, 'data:m');
    assert.equal(fill.sync_mode, true);
    const gpt = buildMaskInput('gpt-image-2-mask', { prompt: 'p', imageUri: 'data:i', maskUri: 'data:m', width: 992, height: 992 });
    assert.deepEqual(gpt.image_urls, ['data:i']);
    assert.equal(gpt.mask_url, 'data:m');
    // FLUX Erase takes the crop and the mask and no prompt; the app's mask is already grown.
    const erase = buildMaskInput('flux-erase', { prompt: 'plain paper', imageUri: 'data:i', maskUri: 'data:m', width: 992, height: 992 });
    assert.deepEqual(erase, { image_url: 'data:i', mask_url: 'data:m', dilate_pixels: 0, output_format: 'jpeg', sync_mode: true });
    assert.equal(maskEditPrompt('flux-erase', 'plain paper'), ERASE_NOTE);
    assert.equal(gpt.mask_image_url, undefined);
    assert.equal(gpt.quality, 'medium');
    assert.deepEqual(buildSegmentInput({ imageUri: 'data:i', x: 10.6, y: 20.2, object: 'hand' }).point_prompts, [{ x: 11, y: 20, label: 1, object_id: 1 }]);
  });

  it('grows the mask past the marks and replaces everything inside them', async () => {
    // The brush stroke of 2026-12-06 that left a ghost: the mask came out soft and smaller than the marks,
    // and the paste let about a quarter of the old image show through.
    const W = 1024;
    const marks: Mark[] = [
      { tool: 'brush', size: 0.06, points: [[0.5017, 0.3155], [0.4885, 0.328], [0.4819, 0.3438], [0.4924, 0.3564], [0.4878, 0.3669], [0.4595, 0.3656], [0.4621, 0.3544], [0.4536, 0.3755], [0.4456, 0.4078]] },
      { tool: 'brush', size: 0.03, points: [[0.447, 0.444], [0.4476, 0.4572]] },
    ];
    const painted = await Effect.runPromise(paintMarks(marks, W, W, 0.05));
    const grown = await Effect.runPromise(growMask(painted, GROW * W));
    let paintedOn = 0;
    let grownOn = 0;
    for (let i = 0; i < W * W; i++) {
      // Black or white, nothing between, and never smaller than what was marked.
      assert.ok(grown.data[i] === 0 || grown.data[i] === 255);
      if (painted.data[i] >= 128) {
        paintedOn++;
        assert.equal(grown.data[i], 255);
      }
      if (grown.data[i] === 255) grownOn++;
    }
    assert.ok(grownOn > paintedOn * 1.4, `${grownOn} of ${paintedOn}`);
    const reach = Math.round(GROW * W);
    assert.equal(grown.data[Math.round(0.4078 * W + 0.03 * W + reach * 0.6) * W + Math.round(0.4456 * W)], 255);

    // A white answer over a black image: white everywhere inside the marks, black away from them, and the model gets the grown mask.
    const source = await sharp({ create: { width: W, height: W, channels: 3, background: '#000' } }).jpeg().toBuffer();
    const crop = planCrop(maskBounds(grown)!, W, W);
    const cut = await Effect.runPromise(cutRegion(source, grown, crop));
    const sent = await sharp(Buffer.from(cut.maskUri.split(',')[1], 'base64')).resize(crop.width, crop.height, { fit: 'fill' }).extractChannel(0).raw().toBuffer();
    assert.ok(sent.filter((v) => v >= 128).length > paintedOn * 1.4);
    const answer = await sharp({ create: { width: crop.outW, height: crop.outH, channels: 3, background: '#fff' } }).jpeg().toBuffer();
    const out = await sharp(await Effect.runPromise(pasteBack(source, answer, grown, crop, FEATHER * W))).extractChannel(0).raw().toBuffer();
    let least = 255;
    for (let i = 0; i < W * W; i++) if (painted.data[i] >= 128 && out[i] < least) least = out[i];
    assert.ok(least >= 235, `inside the marks the answer is only ${least} of 255`);
    assert.ok(out[10 * W + 10] <= 3);
    assert.ok(out[Math.round(0.36 * W) * W + Math.round(0.62 * W)] <= 3);
  });

  it('counts only what the prompt asks for when routing a marked edit', () => {
    const seen = { text: ['I brew, therefore I am.', 'OPEN'], objects: ['oud', 'grand piano'], people: 2 };
    // Words and objects the classifier saw elsewhere in the image drop out; the fast model fills the area.
    const removal = maskSignals(seen, 'blank cream paper, matching the background');
    assert.deepEqual(removal.text, []);
    assert.deepEqual(removal.objects, []);
    assert.equal(decide(removal, 'classifier', 'mask').model, 'flux-fill-pro');
    // A removal goes to the eraser whatever the classifier saw, since it gets no prompt.
    const erased = decideErase(seen, 'classifier');
    assert.equal(erased.model, 'flux-erase');
    assert.match(erased.reason, /^Only removes what is marked/);
    assert.deepEqual([erased.signals.text, erased.signals.objects], [[], []]);
    // What the prompt itself asks for still counts.
    const sign = maskSignals(seen, 'a wooden sign that reads "open" above the door');
    assert.deepEqual(sign.text, ['OPEN']);
    assert.equal(decide(sign, 'classifier', 'mask').model, 'gpt-image-2-mask');
    assert.deepEqual(maskSignals(seen, 'a polished grand piano with its lid open').objects, ['grand piano']);
  });

  it('keeps only what the marked area shows in a marked edit\'s prompt', () => {
    // The prompt the real agent wrote on 2026-12-06 for "remove the selected leaf".
    const real =
      'Replace the marked spot with plain cream paper matching the surrounding background and soft even daylight, fully erasing the faint grey translucent leaf shape. Keep the branch, the remaining leaves, the open blossom, the black ink line style, the composition and the caption "I brew, therefore I..." unchanged.';
    assert.equal(areaOnly(real), 'plain cream paper matching the surrounding background and soft even daylight');
    assert.equal(areaOnly('plain cream paper, keeping the caption "I brew, therefore I am." and everything else unchanged'), 'plain cream paper');
    assert.equal(areaOnly('Plain cream paper where the leaf was; the caption "I brew, therefore I am." and everything else unchanged.'), 'Plain cream paper where the leaf was');
    assert.equal(areaOnly('plain cream paper matching the background, with everything else unchanged'), 'plain cream paper matching the background');
    assert.equal(areaOnly('a wooden sign reading "QUIET MEADOW". Leave the fence as it is.'), 'a wooden sign reading "QUIET MEADOW".');
    // The redo's prompt of the same day named what should be missing.
    assert.equal(areaOnly('plain cream paper matching the background, smooth and even with no marks or leaves'), 'plain cream paper matching the background, smooth and even');
    // Descriptions pass as they are, and a prompt that would be cut to nothing is kept whole.
    for (const p of ['empty sand and gentle waves', 'a small leaf with fine veins, and leaves behind it', 'a castle keep on a hill', 'a small eraser removing pencil marks', 'Keep it empty']) assert.equal(areaOnly(p), p);
  });

  it('counts words for a marked area only on two signs', () => {
    const caption = 'I brew, therefore I am.';
    // The visitor asked for the words, and the prompt has them as text.
    assert.deepEqual(markedWords('a wooden sign reading "QUIET MEADOW"', 'make the sign say quiet meadow'), ['QUIET MEADOW']);
    // The agent listed them for the area, and its prompt has them.
    assert.deepEqual(markedWords(`the caption "${caption}" in serif type`, 'fix the spelling', [`“${caption}”`]), [caption]);
    // One sign is not enough: a caption the prompt only mentions, or one the agent lists without writing it.
    assert.deepEqual(markedWords(`plain paper above the caption "${caption}"`, 'remove the selected leaf'), []);
    assert.deepEqual(markedWords('plain cream paper', 'remove the selected leaf', [caption]), []);
    // With the area's words known, nothing else is text: not the classifier's view of the image, not a quote in the prompt.
    const seen = { text: [caption, 'OPEN'], objects: [], people: 0 };
    assert.deepEqual(maskSignals(seen, `plain paper above the caption "${caption}"`, []).text, []);
    assert.equal(decide(maskSignals(seen, `plain paper above the caption "${caption}"`, []), 'classifier', 'mask').model, 'flux-fill-pro');
    assert.deepEqual(maskSignals(seen, 'a sign', ['OPEN LATE']).text, ['OPEN LATE']);
  });

  it('plans a marked edit from the area alone, and tells the agent to', () => {
    const fox: AgentImage = { id: 'poster', subject: 'tea branch', prompt: 'A tea branch', styleId: 'none', aspect: '1:1', model: 'FLUX.2 [dev]', status: 'done', ready: true };
    const ctx: AgentContext = {
      text: 'remove the selected leaf',
      chips: { styleId: 'none', aspect: '1:1', model: 'auto' },
      photo: false,
      clicked: fox,
      images: [fox],
      history: [],
      edits: 'open',
      forced: null,
      leftUsd: 0.4,
      search: 'off',
      research: null,
      marks: { described: 'a brush stroke in the top left', points: 0 },
    };
    const plan = planFromAnswer(
      parseAgentAnswer(JSON.stringify({ action: 'edit', prompt: 'Plain cream paper. Keep the caption "I brew, therefore I..." and everything else unchanged.', area: 'object', object: 'leaf', words: ['I brew, therefore I...'] })),
      ctx,
    );
    assert.equal(plan.prompt, 'Plain cream paper.');
    // The message only takes the leaf away, so it is a removal even though the agent did not say so.
    assert.deepEqual(plan.region, { area: 'object', object: 'leaf', words: [], erase: true });
    const sign = planFromAnswer(parseAgentAnswer(JSON.stringify({ action: 'edit', prompt: 'a small sign reading "OPEN LATE"', area: 'spot', words: ['OPEN LATE'] })), { ...ctx, text: 'add a sign here' });
    assert.deepEqual(sign.region, { area: 'spot', object: null, words: ['OPEN LATE'], erase: false });
    // The agent's word counts in any language, and makes the edit about the thing at the marks.
    const said = planFromAnswer(parseAgentAnswer(JSON.stringify({ action: 'edit', prompt: 'calm sea', area: 'spot', erase: true })), { ...ctx, text: 'quita este barco' });
    assert.deepEqual(said.region, { area: 'object', object: null, words: [], erase: true });
    // Never when the message puts something in its place, or the area must show words.
    const swap = planFromAnswer(parseAgentAnswer(JSON.stringify({ action: 'edit', prompt: 'a small red flower', area: 'object', object: 'leaf', erase: true })), { ...ctx, text: 'remove the leaf and put a flower instead' });
    assert.equal(swap.region?.erase, false);
    const worded = planFromAnswer(parseAgentAnswer(JSON.stringify({ action: 'edit', prompt: 'a sign reading "OPEN"', words: ['OPEN'], erase: true })), { ...ctx, text: 'erase the sign text and write "OPEN"' });
    assert.equal(worded.region?.erase, false);

    const marked = agentSystemPrompt(0.4, 'off', true);
    assert.match(marked, /name nothing outside the area, add no list of what to keep or leave unchanged, never repeat a caption/);
    assert.match(marked, /name nothing in order to say it is missing/);
    assert.match(marked, /This message is a marked edit: rule 9 says how to write its prompt/);
    assert.match(marked, /"area": "object", "object": null, "words": \[\], "erase": false/);
    assert.match(marked, /Set "erase": true when the message only asks to take away what is marked/);
    assert.match(marked, /FLUX Erase \(\$0\.03\) when the edit only removes what is marked/);
    assert.doesNotMatch(marked, /what to change, then what must stay as it is/);
    assert.match(agentSystemPrompt(0.4), /For an edit, write one short instruction: what to change, then what must stay as it is/);
    assert.doesNotMatch(agentSystemPrompt(0.4), /"words"/);
  });

  it('guesses what a message means when the agent does not say', () => {
    assert.equal(guessArea('add a kite here'), 'spot');
    assert.equal(guessArea('fix this hand'), 'object');
    assert.equal(guessArea('remove this and add grass'), 'object');
    assert.equal(guessObject('fix this hand please'), 'hand');
    assert.equal(guessObject('make the left shoe red'), 'left shoe');
    assert.equal(guessObject('make this part brighter'), null);
    assert.equal(cleanObject('The Shirt.'), 'shirt');
    assert.equal(cleanObject('area'), null);
  });

  it('tells a removal from a change by the message', () => {
    for (const t of ['Remove this leaf', 'erase the stain', 'get rid of the sign', 'take this out', 'delete that lamp please', 'bu yaprağı sil', 'şunu kaldırır mısın', 'yok et']) assert.equal(guessErase(t), true, t);
    for (const t of ['fix this hand', 'remove the leaf and add a flower', 'replace the leaf with a bird', 'remove it and put grass there', 'make the shirt red', 'add a kite here', 'a silent street', 'bunu sil, yerine çiçek koy']) assert.equal(guessErase(t), false, t);
  });
});

// ---------- over HTTP ----------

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
const say = (text: string, extra: Record<string, unknown> = {}) => call(request('/api/chat', { body: { text, ...chips, ...extra }, cookies: unlocked() }));

async function finished(id: string) {
  await waitForJobs();
  const r = await call(request(`/api/creations/${id}`, { cookies: unlocked() }));
  assert.equal(r.status, 200);
  return r.json.creation;
}

/** The raw pixels of an image the API serves. */
async function pixels(url: string) {
  const r = await call(request(url.replace(/^\/api/, '/api'), { cookies: unlocked() }));
  assert.equal(r.status, 200);
  const bytes = Buffer.from(await r.res.arrayBuffer());
  return sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
}

/** The mean difference per channel between two images over a box in 0-1 coordinates. */
type Raw = { data: Buffer; info: { width: number; height: number; channels: number } };
function diff(a: Raw, b: Raw, box: [number, number, number, number]) {
  const { width, height, channels } = a.info;
  let sum = 0;
  let n = 0;
  for (let y = Math.floor(box[1] * height); y < Math.floor(box[3] * height); y++)
    for (let x = Math.floor(box[0] * width); x < Math.floor(box[2] * width); x++)
      for (let c = 0; c < 3; c++) {
        const i = (y * width + x) * channels + c;
        sum += Math.abs(a.data[i] - b.data[i]);
        n++;
      }
  return sum / n;
}

const agentCalls = () => mock.chats().filter((c) => JSON.stringify(c.body.messages).includes('You are the image agent'));
const boxMark = [{ tool: 'box', box: [0.55, 0.55, 0.9, 0.9] }];

describe('marked edits in the chat', () => {
  it('redoes only the marked area of a clicked image on FLUX.1 Fill [pro], and keeps the rest', async () => {
    const fox = await say('A red fox asleep in tall grass');
    const before = await finished(fox.json.creationId);
    const r = await say('Fix the tail', { targetId: fox.json.creationId, marks: boxMark });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.agent.action, 'edit');
    assert.equal(r.json.user.note, 'Edit of the fox · marked area');
    assert.deepEqual(r.json.user.marked.marks, boxMark);
    assert.equal(r.json.user.marked.image.url, before.image.url);
    assert.equal(r.json.user.marked.width, before.image.width);

    // The agent heard where the marks are, and the rule for them.
    const sent = JSON.stringify(agentCalls().at(-1)!.body.messages);
    assert.match(sent, /Marked area: a box in the bottom right, about 12% of the image, on the clicked image/);
    assert.match(sent, /9\. Marked area/);

    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.model.id, 'flux-fill-pro');
    assert.match(c.routeReason, /Only the marked area changes/);
    assert.equal(c.costUsd, 0.05);
    assert.equal(c.style.id, 'none', 'a marked edit adds no style');
    assert.deepEqual(c.marks, boxMark);
    assert.ok(c.notes.some((n: string) => /Only the marked area was redone/.test(n)));
    assert.match(c.finalPrompt, /^a natural, well-formed tail\. Match the surrounding image/);
    assert.equal(c.image.width, before.image.width, 'same size as the source');
    assert.equal(c.image.height, before.image.height);

    // The model got a crop and a mask of the same size, sent at about 1 MP.
    const submit = fal.submits().find((s) => s.path === '/fal-ai/flux-pro/v1/fill')!;
    const img = await sharp(Buffer.from(String(submit.body.image_url).split(',')[1], 'base64')).metadata();
    const mask = await sharp(Buffer.from(String(submit.body.mask_url).split(',')[1], 'base64')).metadata();
    assert.deepEqual([mask.width, mask.height], [img.width, img.height]);
    assert.ok(img.width! * img.height! >= 655_360 && img.width! * img.height! <= 1_000_000);

    // Inside the box the image changed; far from it, it did not.
    const a = await pixels(before.image.url);
    const b = await pixels(c.image.url);
    assert.ok(diff(a, b, [0.62, 0.62, 0.85, 0.85]) > 30, 'the marked area changed');
    assert.ok(diff(a, b, [0, 0, 0.35, 0.35]) < 3, 'the far corner kept its pixels');
  });

  it('picks out the thing under a point with SAM 3 before the edit, and counts it', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    const r = await say('Fix this paw', { targetId: fox.json.creationId, marks: [{ tool: 'point', at: [0.3, 0.6] }] });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    const sam = fal.submits().find((s) => s.path === '/fal-ai/sam-3/image')!;
    assert.equal(sam.body.prompt, 'paw');
    const sentSize = await sharp(Buffer.from(String(sam.body.image_url).split(',')[1], 'base64')).metadata();
    assert.deepEqual(sam.body.point_prompts, [{ x: Math.round(0.3 * sentSize.width!), y: Math.round(0.6 * sentSize.height!), label: 1, object_id: 1 }]);
    assert.equal(c.costUsd, 0.055);
    assert.ok(c.notes.some((n: string) => /SAM 3 picked out the paw under the point/.test(n)), JSON.stringify(c.notes));
    assert.deepEqual(
      fal.submits().map((s) => s.path),
      ['/blackforestlabs/flux-3.1/fast/text-to-image', '/fal-ai/sam-3/image', '/fal-ai/flux-pro/v1/fill'],
    );
  });

  it('falls back to a circle around the point when SAM 3 fails or finds nothing', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    for (const marker of ['sam-fail', 'sam-empty']) {
      const r = await say(`Fix this paw ${marker}`, { targetId: fox.json.creationId, marks: [{ tool: 'point', at: [0.5, 0.5] }] });
      const c = await finished(r.json.creationId);
      assert.equal(c.status, 'done', c.error);
      assert.ok(c.notes.some((n: string) => /Could not pick out the paw/.test(n)), JSON.stringify(c.notes));
      // A 500 is never billed; an empty mask was.
      assert.equal(c.costUsd, marker === 'sam-fail' ? 0.05 : 0.055);
    }
  });

  it('adds something at a point without SAM 3, and sends text to GPT Image 2 with a mask', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    const kite = await finished((await say('Add a kite here', { targetId: fox.json.creationId, marks: [{ tool: 'point', at: [0.7, 0.2] }] })).json.creationId);
    assert.equal(kite.model.id, 'flux-fill-pro');
    assert.equal(kite.costUsd, 0.05);
    assert.ok(!fal.submits().some((s) => s.path === '/fal-ai/sam-3/image'));

    const sign = await finished((await say('Add a sign that says "OPEN" here', { targetId: fox.json.creationId, marks: boxMark })).json.creationId);
    assert.equal(sign.status, 'done', sign.error);
    assert.equal(sign.model.id, 'gpt-image-2-mask');
    assert.match(sign.routeReason, /Readable text: “OPEN”/);
    assert.equal(sign.costUsd, 0.08);
    const submit = fal.submits().find((s) => s.path === '/openai/gpt-image-2/edit')!;
    assert.ok(submit.body.mask_url);
    const size = submit.body.image_size as { width: number; height: number };
    assert.equal(size.width % 16, 0);
    assert.ok(size.width * size.height >= 655_360);
  });

  it('does not count words elsewhere in the image: fixing a leaf above a caption stays on FLUX.1 Fill [pro]', async () => {
    const { defaultChat } = await import('./helpers/mock-singular');
    const poster = await say('A branch of tea leaves drawn in ink, with the caption "I brew, therefore I am."');
    await finished(poster.json.creationId);
    // The classifier sees the whole image and reports its caption, as the real one did on 2026-12-06.
    mock.onChat((body) => {
      const messages = body.messages as Array<{ role: string; content: unknown }>;
      if (!String(messages[0].content).includes('You check prompts for an image generator')) return defaultChat(body);
      const answer = { safe: true, unsafe_reason: null, text_to_render: ['I brew, therefore I am.'], specific_objects: ['oud'], people: 0, named: [], note: 'mock' };
      return { status: 200, body: { choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10 } } };
    });
    const r = await say('Fix this leaf', { targetId: poster.json.creationId, marks: boxMark });
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.model.id, 'flux-fill-pro');
    assert.match(c.routeReason, /Only the marked area changes/);
    // The classifier was told that only the marked part is redrawn.
    const asked = mock.chats().filter((x) => JSON.stringify(x.body.messages).includes('You check prompts for an image generator')).at(-1)!;
    assert.match(JSON.stringify(asked.body.messages), /Only a marked part of it is redrawn/);
  });

  it('cuts a list of what to keep from a marked edit: the caption it names is neither drawn nor counted', async () => {
    const poster = await say('A branch of tea leaves drawn in ink, with the caption "I brew, therefore I am."');
    await finished(poster.json.creationId);
    // The agent's prompt of 2026-12-06, and its caption listed as words for the area too.
    const r = await say('remove the selected leaf [agent-keeps] [agent-lists-caption]', { targetId: poster.json.creationId, marks: boxMark });
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.prompt, 'plain cream paper matching the surrounding background and soft even daylight');
    // It only removes the leaf, so it goes to FLUX Erase, which gets no prompt at all.
    assert.equal(c.model.id, 'flux-erase');
    assert.match(c.routeReason, /^Only removes what is marked/);
    assert.equal(c.costUsd, 0.03);
    assert.equal(c.finalPrompt, ERASE_NOTE);
    const submit = fal.submits().filter((s) => s.path === '/fal-ai/flux-pro/v1/erase').at(-1)!;
    assert.equal(submit.body.prompt, undefined);
    assert.equal(submit.body.dilate_pixels, 0);
    assert.ok(!fal.submits().some((s) => /I brew|unchanged|leaf shape/.test(String(s.body.prompt)) && s.path !== '/blackforestlabs/flux-3.1/fast/text-to-image'));
  });

  it('sends a marked removal to FLUX Erase and leaves the rest of the image alone, whoever says it is one', async () => {
    const fox = await say('A red fox asleep in tall grass');
    const original = await finished(fox.json.creationId);
    // The agent says so, the agent leaves it out, and the agent is down: the message itself reads as a removal.
    for (const text of ['Remove this tail', 'Remove this tail [agent-no-erase]', 'Remove this tail [agent-down]']) {
      const r = await say(text, { targetId: fox.json.creationId, marks: boxMark });
      const c = await finished(r.json.creationId);
      assert.equal(c.status, 'done', `${text}: ${c.error}`);
      assert.equal(c.model.id, 'flux-erase', text);
      assert.equal(c.model.label, 'FLUX Erase');
      assert.equal(c.costUsd, 0.03, text);
      assert.deepEqual(c.marks, boxMark);
      const [a, b] = [await pixels(original.image.url), await pixels(c.image.url)];
      assert.ok(diff(a, b, [0, 0, 0.45, 0.45]) < 2, 'outside the marks nothing changes');
    }
    assert.equal(fal.submits().filter((x) => x.path === '/fal-ai/flux-pro/v1/erase').length, 3);
    assert.equal(fal.submits().filter((x) => x.path === '/fal-ai/flux-pro/v1/fill').length, 0);
    // The visitor's pick on the chips: fast stays on the eraser, best is GPT Image 2 with the mask.
    const fast = await finished((await say('Remove this tail', { targetId: fox.json.creationId, marks: boxMark, model: 'fast' })).json.creationId);
    assert.equal(fast.model.id, 'flux-erase');
    assert.match(fast.routeReason, /^Your pick\. Auto agrees/);
    const best = await finished((await say('Remove this tail', { targetId: fox.json.creationId, marks: boxMark, model: 'best' })).json.creationId);
    assert.equal(best.model.id, 'gpt-image-2-mask');
    assert.match(best.routeReason, /^Your pick\. Auto would use FLUX Erase/);
    // A removal that puts something there is a fill.
    const swap = await finished((await say('Remove this tail and add a bush', { targetId: fox.json.creationId, marks: boxMark })).json.creationId);
    assert.equal(swap.model.id, 'flux-fill-pro');
  });

  it('redoes the same marked area when the visitor says the change did not work, instead of redrawing the image', async () => {
    const fox = await say('A red fox asleep in tall grass');
    const original = await finished(fox.json.creationId);
    const first = await say('Remove the tail', { targetId: fox.json.creationId, marks: boxMark });
    const removed = await finished(first.json.creationId);
    assert.equal(removed.status, 'done', removed.error);

    // The agent is told the latest image is an edit of a marked area, and gets the rule for it.
    const r = await say('I can still see its outline');
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const sent = JSON.stringify(agentCalls().at(-1)!.body.messages);
    assert.match(sent, /Latest image: image \S+ \([^)]*; an edit of a marked area \(the tail\), a removal; done\)/);
    assert.match(sent, /15\. Redo/);
    assert.match(sent, /\\"redo\\": false, \\"erase\\": false/);

    // The same marks, on the edit's own image, and only that area is redone.
    assert.equal(r.json.agent.action, 'edit');
    assert.equal(r.json.user.note, 'Edit of the fox · marked area');
    assert.deepEqual(r.json.user.marked.marks, boxMark);
    assert.equal(r.json.user.marked.image.url, removed.image.url);
    const again = await finished(r.json.creationId);
    assert.equal(again.status, 'done', again.error);
    // The first edit was a removal, so the redo is one too.
    assert.equal(again.model.id, 'flux-erase');
    assert.deepEqual(again.marks, boxMark);
    assert.equal(again.finalPrompt, ERASE_NOTE);
    assert.ok(again.notes.some((n: string) => /Only the marked area was redone/.test(n)));
    const [a, b] = [await pixels(removed.image.url), await pixels(again.image.url)];
    assert.ok(diff(a, b, [0, 0, 0.45, 0.45]) < 2, 'outside the marks nothing changes');
    assert.equal(fal.submits().filter((x) => x.path === '/fal-ai/flux-pro/v1/erase').length, 2);
    assert.ok(!fal.submits().some((x) => /nano-banana|flux-2\/edit|edit-image/.test(x.path)), 'no whole-image edit ran');
    assert.notEqual(original.image.url, again.image.url);

    // The agent leaves the word out: a redo of a removal is still one. Asked for something there, it is a fill.
    const quiet = await finished((await say('It is still there [agent-no-erase]')).json.creationId);
    assert.equal(quiet.model.id, 'flux-erase');
    const grass = await finished((await say('Still there, add grass [agent-no-erase]')).json.creationId);
    assert.equal(grass.model.id, 'flux-fill-pro');
    assert.match(grass.finalPrompt, /^plain background matching the rest of the image\. /);
    assert.deepEqual(grass.marks, boxMark);

    // Without the word from the agent it stays an ordinary edit of the whole image.
    const plain = await say('It is still there [agent-redo-plain]');
    const whole = await finished(plain.json.creationId);
    assert.equal(plain.json.user.marked, null);
    assert.ok(!['flux-fill-pro', 'flux-erase'].includes(whole.model.id));
  });

  it('fixes a removal that left an outline in the same message, by doing the same marked area again', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    fal.reset();
    mock.reset();
    const r = await say('Remove this tail [check-ghost]', { targetId: fox.json.creationId, marks: boxMark });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    const [first] = r.json.earlier;
    assert.equal(first.text, "A faint outline of the tail is still there, so I'm clearing it.");
    assert.equal(r.json.agent.text, 'The tail is gone now.');
    const removed = await finished(first.creation.id);
    const again = await finished(r.json.agent.creation.id);
    // Both are FLUX Erase on the same marks: the fix redoes only that area of the first removal.
    assert.equal(removed.model.id, 'flux-erase');
    assert.equal(again.model.id, 'flux-erase');
    assert.deepEqual(again.marks, boxMark);
    assert.equal(again.source.url, removed.image.url);
    const [a, b] = [await pixels(removed.image.url), await pixels(again.image.url)];
    assert.ok(diff(a, b, [0, 0, 0.45, 0.45]) < 2, 'outside the marks nothing changes');
    assert.deepEqual(fal.submits().map((x) => x.path), ['/fal-ai/flux-pro/v1/erase', '/fal-ai/flux-pro/v1/erase']);
    // The check of a marked edit is told a fix draws only that area again.
    const check = mock.chats().find((c) => JSON.stringify(c.body.messages).includes('You made an image for the visitor'))!;
    assert.match(JSON.stringify(check.body.messages), /The app draws only that area again/);
  });

  it('marks an attached photo too, sent as JSON in the form', async () => {
    const bytes = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#335577' } }).jpeg().toBuffer();
    const form = new FormData();
    form.set('image', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
    form.set('text', 'Remove this lamp');
    form.set('marks', JSON.stringify([{ tool: 'brush', size: 0.06, points: [[0.2, 0.3], [0.25, 0.4], [0.3, 0.5]] }]));
    for (const [k, v] of Object.entries(chips)) form.set(k, v);
    const r = await call(request('/api/chat', { form, cookies: unlocked() }));
    assert.equal(r.status, 202, JSON.stringify(r.json));
    assert.equal(r.json.user.marked.width, 900);
    assert.match(JSON.stringify(agentCalls().at(-1)!.body.messages), /Marked area: a brushed area in the middle left, about \d+% of the image, on the attached photo/);
    const c = await finished(r.json.creationId);
    assert.equal(c.status, 'done', c.error);
    assert.equal(c.model.id, 'flux-erase');
    assert.deepEqual([c.image.width, c.image.height], [900, 600]);
  });

  it('keeps it a marked edit when the agent is down, with the visitor\'s words', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    const r = await say('Fix the tail [agent-down]', { targetId: fox.json.creationId, marks: boxMark });
    assert.equal(r.json.agent.action, 'edit');
    assert.match(r.json.agent.text, /marked area only/);
    const c = await finished(r.json.creationId);
    assert.equal(c.model.id, 'flux-fill-pro');
    assert.deepEqual(c.marks, boxMark);
  });

  it('turns down marks with nothing to mark or that do not read, before spending', async () => {
    assert.equal((await say('Fix the tail', { marks: boxMark })).status, 400);
    assert.equal((await say('Fix the tail', { targetId: 'x', marks: [{ tool: 'point', at: [2, 2] }] })).status, 400);
    const form = new FormData();
    form.set('image', new File([new Uint8Array(await sharp({ create: { width: 64, height: 64, channels: 3, background: '#fff' } }).jpeg().toBuffer())], 'p.jpg', { type: 'image/jpeg' }));
    form.set('text', 'Fix it');
    form.set('marks', '{not json');
    const bad = await call(request('/api/chat', { form, cookies: unlocked() }));
    assert.equal(bad.status, 400);
    assert.match(bad.json.message, /marks could not be read/);
    assert.equal(mock.requests.length, 0);
    assert.equal(fal.requests.length, 0);
  });

  it('says so instead of a marked edit when the budget has no room for one', async () => {
    const fox = await say('A red fox asleep in tall grass');
    await finished(fox.json.creationId);
    // After the fox ($0.012): room for the message's own check, but not for the edit plus three SAM 3 calls.
    process.env.FAL_DAILY_SPEND_CAP_USD = '0.08';
    try {
      const r = await say('Fix this paw', { targetId: fox.json.creationId, marks: [{ tool: 'point', at: [0.3, 0.6] }] });
      assert.equal(r.status, 429, JSON.stringify(r.json));
    } finally {
      process.env.FAL_DAILY_SPEND_CAP_USD = '1';
    }
  });
});
