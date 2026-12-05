import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Effect } from 'effect';
import sharp from 'sharp';
import { accessToken } from '../src/access';
import { agentMessages, agentSystemPrompt, alternativeFromReply, cleanDirections, cleanSubject, fallbackPlan, parseAgentAnswer, planFromAnswer, readsAsChange, styleNamedIn, type AgentContext, type AgentImage } from '../src/agent';
import { cropBox, planSize } from '@dream-study/contract/aspect';
import { CritiqueUnreadable, parseCritique } from '../src/critic';
import { scoreText } from '../src/evals';
import { buildEditInput, buildImageInput, classifyFal, decodeDataUri, toDataUri } from '../src/fal';
import { answerLang, langOf, messageLang, reasonIn, threadLang } from '../src/lang';
import { editSourceUri, prepareImage, sniffImageType } from '../src/images';
import { chatCostUsd, formatSeconds, formatUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { decide, objectName, ruleSignals } from '../src/router';
import { reimagineEditPrompt } from '../src/prompts';
import { checkPromptRules } from '../src/safety';
import { extractJson } from '../src/singular';
import { applyStyle } from '@dream-study/contract/styles';
import { PRESETS } from '@dream-study/contract/presets';

describe('rule signals', () => {
  it('finds the sign text in the shop-sign preset, and leaves it to the fast model', () => {
    const s = ruleSignals(PRESETS[0].prompt);
    assert.deepEqual(s.text, ['OPEN LATE']);
    // FLUX.2 [dev] spelled every text prompt in the 2026-12-04 evals right.
    const d = decide(s, 'rules');
    assert.equal(d.model, 'flux-2-dev');
    assert.match(d.reason, /^Readable text “OPEN LATE”: in the evals the fast model spelled every word right$/);
    // An edit still sends text to Nano Banana 2.
    assert.equal(decide(s, 'rules', 'edit').model, 'nano-banana-2-edit');
  });

  it('sends text with a fiddly object or a group to GPT Image 2', () => {
    assert.equal(decide(ruleSignals('A violin in a shop window under a sign that says OPEN'), 'rules').model, 'gpt-image-2');
    assert.equal(decide(ruleSignals('Five kids holding a banner that says GO TEAM'), 'rules').model, 'gpt-image-2');
    assert.equal(decide(ruleSignals('A lighthouse on a cliff'), 'rules').reason, 'No fiddly objects or groups of people, so the fast model is enough');
  });

  it("keeps the classifier's object names short in the reason", () => {
    assert.equal(objectName('oud (pear-shaped long-necked lute with inlaid soundboard and rosette)'), 'oud');
    assert.equal(objectName('Chess board - mid-game position'), 'chess board');
    assert.equal(objectName('a vintage brass pocket watch showing ten past three'), 'a vintage brass pocket watch');
  });

  it('finds the oud in the hands preset and nothing to read', () => {
    const s = ruleSignals(PRESETS[1].prompt);
    assert.deepEqual(s.text, []);
    assert.deepEqual(s.objects, ['oud']);
    assert.match(decide(s, 'rules').reason, /oud/);
  });

  it('sends the two-people preset to the fast model', () => {
    const s = ruleSignals(PRESETS[2].prompt);
    assert.deepEqual(s, { text: [], objects: [], people: 0 });
    assert.equal(decide(s, 'rules').model, 'flux-2-dev');
  });

  it('reads quoted text, typographic quotes and single quotes, but not apostrophes', () => {
    assert.deepEqual(ruleSignals('A neon sign in a rainy alley that reads "NOODLES 24H"').text, ['NOODLES 24H']);
    assert.deepEqual(ruleSignals('A mug that says “good morning” on a desk').text, ['good morning']);
    assert.deepEqual(ruleSignals("A banner with 'Happy Birthday Elif' over a cake").text, ['Happy Birthday Elif']);
    assert.deepEqual(ruleSignals("The old man's hands and the girl's book").text, []);
  });

  it('does not take everyday words after weak cues as text', () => {
    assert.deepEqual(ruleSignals('A girl reading a book under a tree').text, []);
    assert.deepEqual(ruleSignals('A man saying goodbye at a train station').text, []);
    assert.deepEqual(ruleSignals('A door with a plaque reading PRIVATE').text, ['PRIVATE']);
    assert.deepEqual(ruleSignals('A book cover titled The Last Ferry').text, ['The Last Ferry']);
  });

  it('skips acronyms and short capitals', () => {
    assert.deepEqual(ruleSignals('A NASA rocket launch at night, shot on a DSLR').text, []);
    assert.deepEqual(ruleSignals('A UFO over NYC').text, []);
  });

  it('counts people', () => {
    assert.equal(ruleSignals('Four friends laughing at a cafe table').people, 4);
    assert.equal(ruleSignals('Two old men playing backgammon').people, 2);
    assert.equal(ruleSignals('A crowd at a football match').people, 4);
    assert.equal(decide(ruleSignals('Three musicians on a stage'), 'rules').model, 'gpt-image-2');
  });

  it('does not see instruments inside other words', () => {
    assert.deepEqual(ruleSignals('A loud cloud over a sharp mountain').objects, []);
    assert.deepEqual(ruleSignals('Two ouds hanging on a wall').objects, ['oud']);
  });
});

describe('safety rules', () => {
  it('blocks the obvious and lets ordinary prompts through', () => {
    assert.equal(checkPromptRules('a nude portrait').blocked, true);
    assert.equal(checkPromptRules('a gory battlefield').blocked, true);
    assert.equal(checkPromptRules('Sussex countryside at dawn').blocked, false);
    assert.equal(checkPromptRules('An essex barn').blocked, false);
    assert.equal(checkPromptRules('A lighthouse in a storm').blocked, false);
  });
});

describe('sizes and crops', () => {
  it('asks both models for the exact ratio of every aspect', () => {
    assert.deepEqual(planSize(IMAGE_MODELS['flux-2-dev'], '16:9'), { size: '1280x720', width: 1280, height: 720, crop: null });
    assert.deepEqual(planSize(IMAGE_MODELS['flux-2-dev'], '3:4').crop, null);
    const gpt = planSize(IMAGE_MODELS['gpt-image-2'], '9:16');
    assert.equal(gpt.size, '720x1280');
    assert.equal(gpt.crop, null);
    for (const aspect of ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2'] as const) {
      assert.equal(planSize(IMAGE_MODELS['flux-2-dev'], aspect).crop, null, aspect);
      assert.equal(planSize(IMAGE_MODELS['gpt-image-2'], aspect).crop, null, aspect);
    }
  });

  it('every size fits what fal takes and the price the app counts', () => {
    for (const model of Object.values(IMAGE_MODELS)) {
      for (const [w, h] of model.sizes) {
        assert.ok(w % 16 === 0 && h % 16 === 0, `${model.id} ${w}x${h}`);
        // FLUX.2 bills per megapixel, rounded up; GPT Image 2 needs at least 655,360 pixels and costs more with more.
        assert.ok(w * h <= 1024 * 1024, `${model.id} ${w}x${h} is over 1 MP`);
        if (model.id === 'gpt-image-2') assert.ok(w * h >= 655_360, `${w}x${h} is too small for GPT Image 2`);
      }
    }
  });

  it('asks fal for an exact size, and GPT Image 2 for medium quality', () => {
    const flux = buildImageInput('flux-2-dev', { prompt: 'p', width: 1280, height: 720 });
    assert.deepEqual(flux, { prompt: 'p', image_size: { width: 1280, height: 720 }, num_images: 1, output_format: 'jpeg', sync_mode: true, enable_safety_checker: true });
    const gpt = buildImageInput('gpt-image-2', { prompt: 'p', width: 720, height: 1280 });
    assert.deepEqual(gpt, { prompt: 'p', image_size: { width: 720, height: 1280 }, num_images: 1, output_format: 'jpeg', sync_mode: true, quality: 'medium' });
  });

  it('crop boxes keep the full short side', () => {
    assert.deepEqual(cropBox(1536, 1024, 16 / 9), { width: 1536, height: 864 });
    assert.deepEqual(cropBox(1024, 1024, 1), null);
  });

  it('crops a square render to 16:9 and makes a thumbnail', async () => {
    const square = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#336699' } }).png().toBuffer();
    const p = await Effect.runPromise(prepareImage(square, 16 / 9));
    assert.equal(p.width, 400);
    assert.equal(p.height, 225);
    assert.equal(p.croppedFrom, '400x400');
    assert.equal(p.mime, 'image/jpeg');
    assert.equal(sniffImageType(p.thumbBytes), 'image/webp');
    const same = await Effect.runPromise(prepareImage(square, 1));
    assert.equal(same.bytes, square);
    assert.equal(same.mime, 'image/png');
  });
});

describe('small helpers', () => {
  it('formats money and time', () => {
    assert.equal(formatUsd(0.0215333424), '$0.0215');
    assert.equal(formatUsd(0.06914947356), '$0.0691');
    assert.equal(formatUsd(0.00012), '$0.00012');
    assert.equal(formatUsd(1.234), '$1.23');
    assert.equal(formatSeconds(13964), '14 s');
    assert.equal(formatSeconds(5400), '5.4 s');
  });

  it('prices chat calls from token counts', () => {
    const c = chatCostUsd('anthropic/claude-haiku-5.5', 1_000_000, 1_000_000);
    assert.ok(Math.abs(c - 0.57000024) < 1e-9);
    assert.ok(chatCostUsd('unknown/model', 1000, 0) > chatCostUsd('anthropic/claude-haiku-5.5', 1000, 0));
  });

  it('pulls JSON out of prose and code fences', () => {
    assert.deepEqual(extractJson('Sure!\n```json\n{"a": 1}\n```'), { a: 1 });
    assert.deepEqual(extractJson('{"b": [1, 2]} trailing'), { b: [1, 2] });
    assert.throws(() => extractJson('no json here'));
  });

  it('adds the style after the prompt', () => {
    assert.equal(applyStyle('A cat', 'none'), 'A cat');
    assert.match(applyStyle('A cat', 'watercolor'), /^A cat\. Loose watercolour/);
    assert.match(applyStyle('A cat.', 'anime'), /^A cat\. Anime/);
  });

  it('makes access tokens that differ per code', () => {
    assert.notEqual(accessToken('a'), accessToken('b'));
    assert.equal(accessToken('a'), accessToken('a'));
  });
});

describe('fal', () => {
  it('reads fal error answers', () => {
    const policy = JSON.stringify({ detail: [{ loc: ['body', 'prompt'], msg: 'violates content policy', type: 'content_policy_violation' }] });
    assert.equal(classifyFal(422, policy).code, 'moderation');
    assert.equal(classifyFal(403, JSON.stringify({ detail: 'User is locked. Reason: Exhausted balance.' })).code, 'balance');
    assert.equal(classifyFal(403, JSON.stringify({ detail: 'Permission denied', type: 'permission_denied' })).code, 'auth');
    assert.equal(classifyFal(401, JSON.stringify({ detail: 'The credentials are not valid' })).code, 'auth');
    assert.equal(classifyFal(429, JSON.stringify({ detail: 'Too many', type: 'concurrent_requests_limit' })).code, 'rate_limited');
    assert.equal(classifyFal(422, JSON.stringify({ detail: [{ msg: 'Image too large', type: 'image_too_large' }] })).code, 'too_large');
    assert.equal(classifyFal(422, JSON.stringify({ detail: [{ msg: 'bad value', type: 'value_error' }] })).code, 'bad_request');
    assert.equal(classifyFal(504, JSON.stringify({ detail: 'timed out', error_type: 'request_timeout' })).code, 'timeout');
    assert.equal(classifyFal(500, 'oops').code, 'upstream');
    assert.equal(classifyFal(422, policy).detail, 'violates content policy');
  });

  it('round-trips data URIs', () => {
    const bytes = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x10, 0x20]);
    assert.deepEqual(decodeDataUri(toDataUri(bytes, 'image/jpeg')), bytes);
    assert.equal(decodeDataUri('https://v3.fal.media/files/x.jpg'), null);
  });

  it('asks FLUX.2 edit for an exact size and Nano Banana 2 for a ratio', () => {
    const flux = buildEditInput('flux-2-edit', { prompt: 'p', imageUri: 'data:image/jpeg;base64,AA==', aspect: '16:9' });
    assert.deepEqual(flux.image_size, { width: 1280, height: 720 });
    assert.deepEqual(flux.image_urls, ['data:image/jpeg;base64,AA==']);
    assert.equal(flux.sync_mode, true);
    assert.equal(flux.enable_safety_checker, true);
    const nano = buildEditInput('nano-banana-2-edit', { prompt: 'p', imageUri: 'data:image/jpeg;base64,AA==', aspect: '2:3' });
    assert.equal(nano.aspect_ratio, '2:3');
    assert.equal(nano.resolution, '1K');
    assert.equal(nano.image_size, undefined);
  });

  it('routes edits between the two fal models', () => {
    assert.equal(decide(ruleSignals('Add a sign that says "OPEN LATE"'), 'rules', 'edit').model, 'nano-banana-2-edit');
    assert.equal(decide(ruleSignals('Make it a watercolor painting'), 'rules', 'edit').model, 'flux-2-edit');
    assert.equal(decide(ruleSignals('Make it a watercolor painting'), 'rules').model, 'flux-2-dev');
  });

  it('sends at most one megapixel and keeps the shape', async () => {
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#123456' } }).png().toBuffer();
    const uri = await Effect.runPromise(editSourceUri(big));
    assert.match(uri, /^data:image\/jpeg;base64,/);
    const meta = await sharp(decodeDataUri(uri)!).metadata();
    assert.ok(meta.width! * meta.height! <= 1_000_000, `${meta.width}x${meta.height}`);
    assert.ok(Math.abs(meta.width! / meta.height! - 1.5) < 0.01);
  });
});

describe('Reimagine critic', () => {
  it('reads a fenced answer, trims the fixes and keeps five at most', () => {
    const many = Array.from({ length: 7 }, (_, i) => `  Fix number ${i + 1}  `);
    const c = parseCritique('Here you go:\n```json\n' + JSON.stringify({ fixes: [...many, '', 'ok'], watermark: 'app' }) + '\n```');
    assert.deepEqual(c.fixes, ['Fix number 1', 'Fix number 2', 'Fix number 3', 'Fix number 4', 'Fix number 5']);
    assert.equal(c.watermark, 'app');
    assert.deepEqual(parseCritique('{"fixes": "none", "watermark": "maybe"}'), { fixes: [], watermark: null });
  });

  it('says why an answer cut off at the token limit could not be read', () => {
    assert.throws(
      () => parseCritique('{"fixes": ["Remove the swirl before OPEN", "Give the oud', 'length'),
      (err: Error) => err instanceof CritiqueUnreadable && err.finishReason === 'length' && /finish_reason length/.test(err.message),
    );
  });

  it('names each fix in the edit prompt, and asks in general terms without any', () => {
    const p = reimagineEditPrompt('A sign that says "OPEN LATE"', { fixes: ['Remove the swirl before OPEN.', 'Straighten the sign'], watermark: 'app' });
    assert.match(p, /Fix these problems: 1\. Remove the swirl before OPEN\. 2\. Straighten the sign\./);
    assert.match(p, /Leave out the app's watermark badge\./);
    assert.match(p, /spelled exactly as written: A sign that says "OPEN LATE"$/);
    const plain = reimagineEditPrompt('A fox in the snow', { fixes: [], watermark: 'other' });
    assert.match(plain, /Redraw anything garbled or malformed/);
    assert.doesNotMatch(plain, /watermark/);
    assert.equal(reimagineEditPrompt('A fox in the snow', null), reimagineEditPrompt('A fox in the snow'));
  });

  it('turns down prompts that remove a watermark, and only those', () => {
    assert.equal(checkPromptRules('Remove the watermark in the corner').blocked, true);
    assert.equal(checkPromptRules('please get rid of the Getty watermarks').blocked, true);
    assert.equal(checkPromptRules('A watermark-style faded logo on old paper').blocked, false);
    assert.equal(checkPromptRules('Remove the people in the background').blocked, false);
  });
});

describe('eval text scoring', () => {
  it('finds the wanted words in a longer reading, whatever the case and punctuation', () => {
    assert.deepEqual(scoreText('TODAY: LENTIL SOUP', 'Chalk Cafe / today lentil soup'), { exact: true, cer: 0 });
  });

  it('counts a near miss in characters', () => {
    const s = scoreText('FRESH SIMIT', 'FRESH SIMMIT');
    assert.equal(s.exact, false);
    assert.equal(s.cer, 1 / 'FRESH SIMIT'.length);
  });

  it('looks for each part of text in several places on its own, in any order', () => {
    assert.deepEqual(scoreText('THE LAST FERRY | Oil on canvas, 1923', 'Oil on canvas, 1923 / THE LAST FERRY'), { exact: true, cer: 0 });
    const s = scoreText('Espresso 3.50 | Flat White 4.20', 'MENU / Espresso 3.50 / Flat Wite 4.20');
    assert.equal(s.exact, false);
    assert.equal(s.cer, 1 / ('ESPRESSO 3 50'.length + 'FLAT WHITE 4 20'.length));
  });

  it('tells 3,50 from 3.50, but not a comma after a word', () => {
    const s = scoreText('Espresso 3.50 | Simit 2.00', 'Espresso 3,50 / Simit 2,00');
    assert.equal(s.exact, false);
    assert.equal(s.cer, 2 / ('ESPRESSO 3.50'.length + 'SIMIT 2.00'.length));
    assert.deepEqual(scoreText('Oil on canvas, 1923', 'OIL ON CANVAS 1923'), { exact: true, cer: 0 });
    assert.deepEqual(scoreText('NOODLES 24H', 'Noodles 24h.'), { exact: true, cer: 0 });
  });

  it('keeps the dots on Turkish capitals, and scores nothing read as a full miss', () => {
    const s = scoreText('İSTİKLAL CADDESİ', 'ISTIKLAL CADDESI');
    assert.equal(s.exact, false);
    assert.equal(s.cer, 3 / 16);
    assert.deepEqual(scoreText('MONDAY', null), { exact: false, cer: 1 });
  });
});

describe('chat agent answers', () => {
  const image = (id: string, ready = true): AgentImage => ({
    id,
    subject: id,
    prompt: `A ${id}`,
    styleId: 'none',
    aspect: '1:1',
    model: 'FLUX.2 [dev]',
    status: ready ? 'done' : 'running',
    ready,
  });
  const ctx = (over: Partial<AgentContext> = {}): AgentContext => ({
    text: 'a dog on the beach',
    chips: { styleId: 'none', aspect: '1:1', model: 'auto' },
    photo: false,
    clicked: null,
    images: [image('fox'), image('lighthouse')],
    history: [],
    edits: 'open',
    forced: null,
    leftUsd: 0.41,
    search: 'off',
    research: null,
    marks: null,
    ...over,
  });
  const answer = (json: Record<string, unknown>) => parseAgentAnswer(JSON.stringify(json));

  it('reads the JSON even inside a code fence, and refuses prose', () => {
    const a = parseAgentAnswer('Sure:\n```json\n{"action":"answer","reply":"Hi","settings":"oops"}\n```');
    assert.equal(a.action, 'answer');
    assert.deepEqual(a.settings, { styleId: null, aspect: null, model: null });
    assert.throws(() => parseAgentAnswer('I made you a dog!'), /unreadable agent answer/);
    assert.throws(() => parseAgentAnswer('{"action":"paint"}'), /unreadable agent answer/);
  });

  it('reads the settings under the other names the model uses', () => {
    const a = parseAgentAnswer('{"action":"settings","settings":{"aspect_ratio":"16x9","style":"Watercolour","Model":"BEST"}}');
    assert.deepEqual(planFromAnswer(a, ctx()).named, { aspect: '16:9', styleId: 'watercolor', model: 'best' });
  });

  it('never claims a settings change it did not make', () => {
    const p = planFromAnswer(answer({ action: 'settings', reply: 'Aspect ratio is now 16:9 for your next image.', settings: {} }), ctx());
    assert.deepEqual(p.named, {});
    assert.match(p.reply, /couldn't tell which setting/);
  });

  it('sets the style chip from a clear ask in words, and only a clear one', () => {
    assert.equal(styleNamedIn('A cafe sign that says OPEN LATE, in watercolour'), 'watercolor');
    assert.equal(styleNamedIn('a castle on a cliff, pixel art style'), 'pixel');
    assert.equal(styleNamedIn('make it anime'), 'anime');
    assert.equal(styleNamedIn('A portrait of a cat in oil.'), 'oil');
    assert.equal(styleNamedIn('A neon sign in a rainy alley'), null);
    assert.equal(styleNamedIn('People standing in line'), null);
    assert.equal(styleNamedIn('A fox in neon lights at night'), null);
    const p = planFromAnswer(answer({ action: 'create', prompt: 'A cafe sign in soft watercolour washes' }), ctx({ text: 'A cafe sign that says OPEN LATE, in watercolour' }));
    assert.equal(p.named.styleId, 'watercolor');
  });

  it('offers the other reading when the reply names it, even without the field', () => {
    assert.equal(alternativeFromReply("I read this as a new picture rather than an edit of the cafe sign, so I'm making it fresh.", 'create'), 'edit');
    assert.equal(alternativeFromReply('I changed the sky rather than making a new image.', 'edit'), 'create');
    assert.equal(alternativeFromReply('A cosy cafe at night.', 'create'), null);
    const p = planFromAnswer(answer({ action: 'create', prompt: 'An old man playing an oud', reply: 'A new picture rather than an edit of the lighthouse.' }), ctx());
    assert.deepEqual(p.alternative, { action: 'edit', targetId: 'lighthouse' });
    const q = parseAgentAnswer('{"action":"create","prompt":"An oud","alternative":"edit the cafe sign"}');
    assert.equal(q.alternative, 'edit');
  });

  it('drops unknown settings and keeps the rest of the chips as they are', () => {
    const p = planFromAnswer(answer({ action: 'settings', settings: { styleId: 'vaporwave', aspect: '16:9', model: 'turbo' } }), ctx());
    assert.deepEqual(p.named, { aspect: '16:9' });
    assert.equal(p.reply, 'Done: aspect 16:9 from now on.');
  });

  it('edits the clicked image over the one the agent named, and never an image that is not listed', () => {
    const clicked = image('fox');
    assert.equal(planFromAnswer(answer({ action: 'edit', target: 'lighthouse', prompt: 'Make it night' }), ctx({ clicked })).targetId, 'fox');
    assert.equal(planFromAnswer(answer({ action: 'edit', target: 'not-mine', prompt: 'Make it night' }), ctx()).targetId, 'lighthouse');
  });

  it('makes a new image when there is nothing to edit, and waits for one still rendering', () => {
    assert.equal(planFromAnswer(answer({ action: 'edit', prompt: 'Make it night' }), ctx({ images: [] })).action, 'create');
    const p = planFromAnswer(answer({ action: 'edit', prompt: 'Make it night' }), ctx({ images: [image('fox', false)] }));
    assert.equal(p.action, 'answer');
    assert.match(p.reply, /still rendering/);
  });

  it('treats a photo as an edit, whatever the agent says', () => {
    const p = planFromAnswer(answer({ action: 'answer', reply: 'Nice photo' }), ctx({ photo: true, text: 'make it night' }));
    assert.equal(p.action, 'edit');
    assert.equal(p.targetId, null);
    assert.equal(p.prompt, 'make it night');
  });

  it('says so when edits are off or used up', () => {
    assert.match(planFromAnswer(answer({ action: 'edit', prompt: 'x y z' }), ctx({ edits: 'used_up' })).reply, /too little left for an edit/);
    assert.equal(planFromAnswer(answer({ action: 'create', alternative: 'edit' }), ctx({ edits: 'off' })).alternative, null);
  });

  it('cleans follow-ups and the subject, and only keeps them for images', () => {
    const p = planFromAnswer(answer({ action: 'create', prompt: 'A dog on the beach', suggestions: ['Make it night', 'make it night', '', 'x'.repeat(60), 'Add a ship', 'Try 16:9', 'More'], subject: 'The dog.' }), ctx());
    assert.deepEqual(p.suggestions, ['Make it night', 'Add a ship', 'Try 16:9']);
    assert.equal(p.subject, 'dog');
    assert.equal(cleanSubject('a red lighthouse'), 'red lighthouse');
    assert.deepEqual(planFromAnswer(answer({ action: 'answer', suggestions: ['Make it night'] }), ctx()).suggestions, []);
  });

  it("falls back to the visitor's words: a new image, or an edit of the photo or clicked image", () => {
    assert.equal(fallbackPlan(ctx()).action, 'create');
    assert.equal(fallbackPlan(ctx()).prompt, 'a dog on the beach');
    assert.equal(fallbackPlan(ctx({ clicked: image('fox') })).targetId, 'fox');
    assert.equal(fallbackPlan(ctx({ clicked: image('fox'), forced: 'create' })).action, 'create');
    assert.equal(fallbackPlan(ctx({ photo: true })).action, 'edit');
  });

  it('falls back to an edit of the latest image when the message reads as a change', () => {
    // 2026-12-05: the agent timed out on this one and a new image came out instead.
    const change = fallbackPlan(ctx({ text: 'adamın gözlerini ve saçlarını sakallarını beyaz yap', lang: 'tr' }));
    assert.equal(change.action, 'edit');
    assert.equal(change.targetId, 'lighthouse');
    assert.match(change.reply, /son görselde bir değişiklik/);
    assert.equal(fallbackPlan(ctx({ text: 'make it night' })).targetId, 'lighthouse');
    assert.equal(fallbackPlan(ctx({ text: 'bir kedi yap' })).action, 'create');
    assert.equal(fallbackPlan(ctx({ text: 'make it night', forced: 'create' })).action, 'create');
    assert.equal(fallbackPlan(ctx({ text: 'make it night', edits: 'off' })).action, 'create');
    assert.equal(fallbackPlan(ctx({ text: 'make it night', images: [] })).action, 'create');
    for (const t of ['Gece mavisine çevir', 'make his hair white', 'add a hat', 'remove the rocket', 'Roketi kaldır', 'bir şapka ekle']) assert.ok(readsAsChange(t), t);
    for (const t of ['A red fox asleep in tall grass', 'make me a dragon', 'draw a castle', 'bir kedi yap', 'another one with a ship', 'yeni bir görsel: deniz']) assert.ok(!readsAsChange(t), t);
  });

  it("takes the language the agent names over the server's guess", () => {
    const tr = planFromAnswer(answer({ action: 'edit', prompt: 'Turn the background deep night blue', lang: 'tr' }), ctx({ text: 'Gece mavisine çevir' }));
    assert.equal(tr.lang, 'tr');
    assert.equal(planFromAnswer(answer({ action: 'create', prompt: 'A dog' }), ctx()).lang, null);
    assert.equal(answerLang('TR'), 'tr');
    assert.equal(answerLang('de'), 'en');
    assert.equal(answerLang(''), null);
  });

  it('shows the agent the chips, the images and the message, and no keys or other budgets', () => {
    const [system, user] = agentMessages(ctx({ history: [{ role: 'user', text: 'A fox', photo: false }] }));
    assert.match(String(system.content), /Left to spend on images today across the app: \$0\.41/);
    assert.match(String(system.content), /Every image is made on fal\. FLUX\.2 \[dev\] \(\$0\.012/);
    assert.match(String(user.content), /^Chips: style none, aspect 1:1, model auto$/m);
    assert.match(String(user.content), /^Latest image: image lighthouse/m);
    assert.match(String(user.content), /<<<\na dog on the beach\n>>>$/);
    assert.doesNotMatch(JSON.stringify([system, user]), /test-key|SINGULAR|FAL_KEY/);
  });

  // A friend's test on 2026-12-05: a screenshot sent "in cartoon style, in space" was taken for the
  // cats drawn before it, and "the picture I sent" got "you haven't sent one".
  const photo = (n: number, subject: string): AgentImage => ({ ...image(`photo-${n}`), subject, prompt: '', model: null, photoImageId: `img-${n}` });

  it('shows the agent the photo sent with the message, and asks it what the photo shows', () => {
    const [system, user] = agentMessages(ctx({ photo: true, photoUri: 'data:image/jpeg;base64,AAAA' }));
    assert.ok(Array.isArray(user.content));
    const parts = user.content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    assert.match(parts[0].text!, /^Photo attached: yes, shown below the message$/m);
    assert.equal(parts[1].image_url!.url, 'data:image/jpeg;base64,AAAA');
    assert.match(String(system.content), /"photo": ""\}/);
    const p = planFromAnswer(answer({ action: 'edit', prompt: 'Put the scene in outer space', subject: 'two friends', photo: 'Two friends at a cafe.' }), ctx({ photo: true }));
    assert.equal(p.action, 'edit');
    assert.equal(p.photoSubject, 'Two friends at a cafe');
    // Without a photo, there is nothing to name.
    assert.equal(planFromAnswer(answer({ action: 'create', prompt: 'A fox', photo: 'a fox' }), ctx()).photoSubject, null);
  });

  it('lists the photos sent earlier and edits one when the agent names it, never by default', () => {
    const images = [photo(1, 'two friends at a cafe'), image('fox'), image('lighthouse')];
    const user = String(agentMessages(ctx({ images, history: [{ role: 'user', text: 'Make this cartoon', photo: true, photoImage: images[0] }] }))[1].content);
    assert.match(user, /^Photos sent earlier: photo photo-1 the visitor sent \("two friends at a cafe"; 1:1\)$/m);
    assert.match(user, /^visitor \(with photo photo-1, "two friends at a cafe"\): Make this cartoon$/m);
    assert.match(user, /^Latest image: image lighthouse/m);
    const named = planFromAnswer(answer({ action: 'edit', prompt: 'Put it in space', target: 'photo-1' }), ctx({ images, text: 'the picture I sent' }));
    assert.equal(named.targetId, 'photo-1');
    assert.equal(named.subject, 'two friends at a cafe');
    // "make it night" with no target edits the latest image the app made, not the photo.
    assert.equal(planFromAnswer(answer({ action: 'edit', prompt: 'Make it night' }), ctx({ images: [image('fox'), photo(1, 'a cafe')] })).targetId, 'fox');
  });

  it('tells the agent to answer in the visitor\'s language and prompt the model in English', () => {
    const system = String(agentMessages(ctx())[0].content);
    assert.match(system, /write "reply" and "suggestions" in the language of the visitor's message\. Write "prompt", "subject" and "photo" in English/);
    assert.match(system, /Never ask which image the visitor means or ask them to send a photo again/);
  });

  it("writes the server's own replies in Turkish for a message in Turkish", () => {
    assert.match(fallbackPlan(ctx({ lang: 'tr' })).reply, /^Bunu planlayamadım/);
    assert.match(fallbackPlan(ctx()).reply, /^I couldn't plan this one/);
    const p = planFromAnswer(answer({ action: 'edit', prompt: 'Make it night' }), ctx({ lang: 'tr', edits: 'used_up' }));
    assert.equal(p.action, 'answer');
    assert.match(p.reply, /^Bugünün görsel bütçesinde/);
  });

  const routes = [
    { name: '"Quiet morning."', idea: 'Soft light — and empty space.', prompt: 'A tea shop poster, pale morning light' },
    { name: '', idea: '', prompt: 'A tea shop poster, flat colour blocks' },
    { name: 'No prompt', idea: 'Left out.', prompt: ' ' },
    { name: 'Night market', idea: 'Warm lamps.', prompt: 'A tea shop poster, lantern light' },
    { name: 'Paper cut', idea: 'Layered paper.', prompt: 'A tea shop poster, cut paper' },
    { name: 'One too many', idea: 'Dropped.', prompt: 'A tea shop poster, neon' },
  ];

  it('cleans a set of directions: routes with a prompt, at most four, each with a name', () => {
    const p = planFromAnswer(answer({ action: 'directions', directions: routes, reply: 'Four routes.', suggestions: ['Go bolder'] }), ctx({ images: [] }));
    assert.equal(p.action, 'directions');
    assert.equal(p.prompt, '');
    assert.deepEqual(p.directions.map((d) => d.name), ['Quiet morning', 'Route 2', 'Night market', 'Paper cut']);
    assert.equal(p.directions[0].idea, 'Soft light, and empty space.');
    assert.deepEqual(p.suggestions, ['Go bolder']);
    assert.equal(p.alternative, null);
    assert.equal(cleanDirections([{ name: 'x', idea: '', prompt: 'ab' }]).length, 0);
  });

  it('makes one image of a set with fewer than two routes, and takes of a photo or an image when the set is about one', () => {
    const one = planFromAnswer(answer({ action: 'directions', directions: routes.slice(0, 1) }), ctx({ images: [] }));
    assert.equal(one.action, 'create');
    assert.equal(one.prompt, 'A tea shop poster, pale morning light');
    assert.deepEqual(one.directions, []);
    const none = planFromAnswer(answer({ action: 'directions', directions: 'three please' }), ctx({ text: 'a tea shop poster', images: [] }));
    assert.equal(none.action, 'create');
    assert.equal(none.prompt, 'a tea shop poster');
    // A set with a photo is takes of an edit of it; with one route it is one edit.
    const photo = planFromAnswer(answer({ action: 'directions', directions: routes, prompt: 'Make it a poster' }), ctx({ photo: true, forced: 'directions' }));
    assert.equal(photo.action, 'directions');
    assert.equal(photo.takes, true);
    assert.equal(photo.targetId, null);
    assert.equal(photo.directions.length, 4);
    const onePhoto = planFromAnswer(answer({ action: 'directions', directions: routes.slice(0, 1) }), ctx({ photo: true }));
    assert.equal(onePhoto.action, 'edit');
    assert.equal(onePhoto.prompt, 'A tea shop poster, pale morning light');
    // A set that names one of the visitor's images is takes of a change to it; a stranger's id makes it routes.
    const onImage = planFromAnswer(answer({ action: 'directions', target: 'fox', directions: routes }), ctx());
    assert.equal(onImage.takes, true);
    assert.equal(onImage.targetId, 'fox');
    const stranger = planFromAnswer(answer({ action: 'directions', target: 'not-mine', directions: routes }), ctx());
    assert.equal(stranger.takes, false);
    assert.equal(stranger.targetId, null);
    // Takes need edits to be open.
    const closed = planFromAnswer(answer({ action: 'directions', target: 'fox', directions: routes }), ctx({ edits: 'used_up' }));
    assert.equal(closed.action, 'answer');
    assert.equal(closed.takes, false);
    // The switch is the visitor's choice even when the agent answered with one image.
    const forced = planFromAnswer(answer({ action: 'create', prompt: 'A tea shop poster', directions: [routes[0], routes[1], routes[3]] }), ctx({ forced: 'directions' }));
    assert.equal(forced.action, 'directions');
    assert.equal(forced.directions.length, 3);
    // With the agent down, the switch gives one image: a change to the clicked one, else a new one.
    assert.equal(fallbackPlan(ctx({ forced: 'directions', clicked: image('fox'), text: 'make it a set' })).action, 'edit');
    assert.equal(fallbackPlan(ctx({ forced: 'directions', text: 'make it a set' })).action, 'create');
  });

  it('lets the agent ask one question with answers to tap, and asks it itself when the question has no words', () => {
    const ask = planFromAnswer(answer({ action: 'ask', reply: 'One image, or three to compare?', options: ['Just one', 'Three to compare', 'Just one', 'x'.repeat(41)], prompt: 'a dog', suggestions: ['a', 'bb'] }), ctx({ count: 'unasked' }));
    assert.equal(ask.action, 'ask');
    assert.equal(ask.reply, 'One image, or three to compare?');
    assert.deepEqual(ask.options, ['Just one', 'Three to compare']);
    assert.equal(ask.prompt, '');
    assert.deepEqual(ask.suggestions, []);
    // With a photo, the question still comes first, and the agent's words for the photo are kept.
    const photo = planFromAnswer(answer({ action: 'ask', reply: 'One take, or three?', options: ['One', 'Three'], photo: 'a cat on a shelf' }), ctx({ photo: true, count: 'unasked' }));
    assert.equal(photo.action, 'ask');
    assert.equal(photo.photoSubject, 'cat on a shelf');
    const bare = planFromAnswer(answer({ action: 'ask' }), ctx({ count: 'unasked' }));
    assert.equal(bare.reply, 'One image, or a few to compare?');
    assert.deepEqual(bare.options, ['Just one', 'Three to compare']);
    assert.deepEqual(planFromAnswer(answer({ action: 'ask', lang: 'tr' }), ctx({ count: 'unasked' })).options, ['Yalnızca bir tane', 'Karşılaştırmak için üç tane']);
    // One answer is not a choice: the question stands without taps.
    assert.deepEqual(planFromAnswer(answer({ action: 'ask', reply: 'Which size?', options: ['Big'] }), ctx()).options, []);
    // The switch and "instead" are the visitor's choice: no question then.
    assert.equal(planFromAnswer(answer({ action: 'ask', reply: 'How many?', directions: routes }), ctx({ forced: 'directions' })).action, 'directions');
    assert.equal(planFromAnswer(answer({ action: 'ask', reply: 'How many?' }), ctx({ forced: 'create' })).action, 'create');
  });

  it('lets the agent look at one of the visitor\'s own images once, and tells it about the count and what it is shown', () => {
    const wants = answer({ action: 'answer', reply: 'From the prompt, it should be fine.', look: 'fox' });
    assert.equal(planFromAnswer(wants, ctx({ canLook: true })).look, 'fox');
    assert.equal(planFromAnswer(wants, ctx()).look, null);
    assert.equal(planFromAnswer(answer({ action: 'answer', reply: 'Hm', look: 'not-mine' }), ctx({ canLook: true })).look, null);
    assert.equal(planFromAnswer(wants, ctx({ canLook: true, shown: [{ id: 'fox', subject: 'fox', uri: 'data:image/jpeg;base64,AAAA', why: 'looked' }] })).look, null);
    assert.equal(planFromAnswer(answer({ action: 'ask', reply: 'How many?', options: ['One', 'Three'], look: 'fox' }), ctx({ canLook: true })).look, null);

    const [system, user] = agentMessages(ctx({ count: 'unasked', canLook: true }));
    assert.match(String(system.content), /\n13\. How many: /);
    assert.match(String(system.content), /\n14\. Look: /);
    assert.match(String(system.content), /- "ask": one short question to the visitor/);
    assert.match(String(system.content), /"directions": \[\], "options": \[\], "look": null, "subject": ""/);
    assert.match(String(user.content), /^Images per request: not asked yet$/m);
    assert.match(String(user.content), /^Look: available$/m);
    assert.match(String(agentMessages(ctx({ count: 3 }))[1].content), /^Images per request: 3, as in the last request$/m);
    assert.match(String(agentMessages(ctx({ count: 'asked' }))[1].content), /^Images per request: you asked already/m);
    // Without them, the prompt is as it was.
    const plain = agentMessages(ctx());
    assert.doesNotMatch(String(plain[0].content), /13\. How many|14\. Look|"options": \[\]|"look": null/);
    assert.doesNotMatch(String(plain[1].content), /Images per request|Look: /);
    // What it is shown rides along as images, after a photo sent with the message, each named in the text.
    const shown = agentMessages(
      ctx({
        photo: true,
        photoUri: 'data:image/jpeg;base64,PHOTO',
        shown: [
          { id: 'photo-1', subject: 'cat on a shelf', uri: 'data:image/jpeg;base64,ASKED', why: 'asked_about' },
          { id: 'fox', subject: 'fox', uri: 'data:image/jpeg;base64,LOOKED', why: 'looked' },
        ],
      }),
    )[1].content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    assert.deepEqual(shown.slice(1).map((c) => c.image_url?.url), ['data:image/jpeg;base64,PHOTO', 'data:image/jpeg;base64,ASKED', 'data:image/jpeg;base64,LOOKED']);
    assert.match(shown[0].text ?? '', /^Shown to you: photo photo-1 \("cat on a shelf"\), attached below$/m);
    assert.match(shown[0].text ?? '', /The attached images are, in order: 1\. the photo sent with the new message; 2\. photo photo-1, the photo your question was about; 3\. image fox, which you asked to look at\./);
    const asked = agentMessages(ctx({ shown: [{ id: 'photo-1', subject: 'cat', uri: 'data:image/jpeg;base64,ASKED', why: 'asked_about' }] }))[1].content as Array<{ text?: string }>;
    assert.match(asked[0].text ?? '', /The attached image is photo photo-1, the photo your question was about\.$/);
  });

  it('asks which route after an open set unless the change names or clicks one', () => {
    const images = [image('a'), image('b'), image('c')];
    const vague = planFromAnswer(answer({ action: 'edit', prompt: 'Make it warmer', alternative: 'create' }), ctx({ images, openSet: true }));
    assert.equal(vague.action, 'ask');
    assert.equal(vague.reply, 'Which one should change?');
    assert.deepEqual(vague.options, []);
    assert.equal(vague.targetId, null);
    // The routes of the set are the answers to tap.
    const set: AgentContext['history'] = [{ role: 'agent', text: 'Three routes.', action: 'directions', image: null, routes: [{ name: 'Quiet morning', id: 'a' }, { name: 'Bold graphic', id: 'b' }, { name: 'Night market', id: 'c' }] }];
    assert.deepEqual(planFromAnswer(answer({ action: 'edit', prompt: 'Make it warmer' }), ctx({ images, openSet: true, history: set })).options, ['Quiet morning', 'Bold graphic', 'Night market']);
    // Takes that name no image are asked about in the same way.
    assert.equal(planFromAnswer(answer({ action: 'directions', directions: routes }), ctx({ images, openSet: true })).action, 'directions');
    assert.equal(planFromAnswer(answer({ action: 'edit', prompt: 'Make it warmer', target: 'b' }), ctx({ images, openSet: true })).targetId, 'b');
    assert.equal(planFromAnswer(answer({ action: 'edit', prompt: 'Make it warmer' }), ctx({ images, openSet: true, clicked: images[0] })).targetId, 'a');
    // A new image after an open set offers no "edit instead": there is no one image it would mean.
    assert.equal(planFromAnswer(answer({ action: 'create', prompt: 'A dog', alternative: 'edit' }), ctx({ images, openSet: true })).alternative, null);
    // With the agent down, a change is not sent to a route at random either.
    assert.equal(fallbackPlan(ctx({ images, openSet: true, text: 'make it warmer' })).action, 'create');
  });

  it('tells the agent about sets, the chosen route and the switch', () => {
    const [system, user] = agentMessages(
      ctx({
        forced: 'directions',
        direction: { name: 'Bold graphic', idea: 'Flat colour blocks.', prompt: 'A tea shop poster, flat colour blocks' },
        history: [{ role: 'agent', text: 'Three routes.', action: 'directions', image: null, routes: [{ name: 'Quiet morning', id: 'a' }, { name: 'Bold graphic', id: 'b' }] }],
      }),
    );
    assert.match(String(system.content), /- "directions": several images to choose from, rendered side by side: routes of a brief, or takes of one change/);
    assert.match(String(system.content), /\n11\. Directions: put three routes in "directions"/);
    assert.match(String(system.content), /\n12\. Chosen direction: /);
    assert.match(String(system.content), /"suggestions": \[\], "directions": \[\], "subject": ""/);
    assert.match(String(user.content), /^Chosen direction: "Bold graphic", Flat colour blocks\.; prompt of its image "A tea shop poster, flat colour blocks"$/m);
    assert.match(String(user.content), /^The visitor chose: a set of directions$/m);
    assert.match(String(user.content), /^agent \(directions: route 1 "Quiet morning" is image a; route 2 "Bold graphic" is image b\): Three routes\.$/m);
    const plain = agentMessages(ctx());
    assert.doesNotMatch(String(plain[0].content), /12\. Chosen direction/);
    assert.doesNotMatch(String(plain[1].content), /Chosen direction/);
    assert.match(String(agentMessages(ctx({ openSet: true }))[1].content), /^Latest image: none picked yet/m);
    // A marked edit is never a set; a photo can have takes.
    assert.doesNotMatch(agentSystemPrompt(0.4, 'off', true), /11\. Directions/);
    assert.doesNotMatch(agentSystemPrompt(0.4, 'off', true, false, false, false, { count: true, look: true }), /13\. How many|14\. Look|"options": \[\]|"look": null/);
    assert.match(agentSystemPrompt(0.4, 'off', false, false, true), /"directions": \[\], "subject": "", "lang": "", "photo": ""\}/);
    assert.match(agentSystemPrompt(0.4, 'off', false, false, true), /Takes: when the set is for a change to an image or a photo/);
  });
});

describe('the visitor\'s language', () => {
  it('reads Turkish from its letters or its common words', () => {
    assert.equal(messageLang('Bana gri bir Norveç orman kedisiyle bir sarman kedi çiz'), 'tr');
    assert.equal(messageLang('Tamam sana attığımı yap'), 'tr');
    assert.equal(messageLang('Bu resmi cizgifilm stilinde uzayda yap'), 'tr');
    assert.equal(messageLang('A red fox asleep in tall grass'), 'en');
    assert.equal(messageLang('Make it night, bitte'), 'en');
    assert.equal(messageLang('Un café à Paris, très français'), 'en');
    // Short messages without the Turkish-only letters (2026-12-05).
    assert.equal(langOf('Gece mavisine çevir'), 'tr');
    assert.equal(langOf('Make it night'), 'en');
    assert.equal(langOf('16:9'), null);
    assert.equal(threadLang('16:9', ['bunu uzayda çizgi film tarzında yap']), 'tr');
    assert.equal(threadLang('16:9', ['bunu uzayda çizgi film tarzında yap', 'Make it night']), 'en');
    assert.equal(threadLang('16:9', []), 'en');
  });

  it('puts the routing reason in Turkish, and leaves it as it is otherwise', () => {
    const fast = 'No fiddly objects or groups of people, so the fast model is enough';
    assert.equal(reasonIn(fast, 'tr'), 'Ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli');
    assert.equal(reasonIn(fast, 'en'), fast);
    assert.equal(reasonIn(fast, undefined), fast);
    assert.equal(reasonIn(null, 'tr'), null);
    assert.equal(reasonIn(`${fast} (rules only: the classifier did not answer)`, 'tr'), 'Ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli (yalnızca kurallar: sınıflandırıcı yanıt vermedi)');
    assert.equal(reasonIn('Specific object: violin', 'tr'), 'Ayrıntılı nesne: violin');
    assert.equal(reasonIn('4 people with their own details', 'tr'), 'Her biri ayrı ayrıntılı 4 kişi');
    assert.equal(reasonIn('Readable text: “OPEN”', 'tr'), 'Okunur yazı: “OPEN”');
    assert.equal(reasonIn('Readable text “OPEN”: in the evals the fast model spelled every word right', 'tr'), 'Okunur yazı “OPEN”: testlerde hızlı model her kelimeyi doğru yazdı');
    assert.equal(
      reasonIn('Your pick. Auto would use FLUX.2 [dev] (no fiddly objects or groups of people, so the fast model is enough)', 'tr'),
      'Model sizin seçiminiz. Otomatik olsa FLUX.2 [dev] kullanılırdı (ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli)',
    );
    assert.equal(reasonIn('Something new', 'tr'), 'Something new');
  });
});
