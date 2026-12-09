import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Effect } from 'effect';
import sharp from 'sharp';
import { accessToken } from '../src/access';
import { AGENT_DEADLINE_MS, AGENT_MAX_TOKENS, referenceAsk, AGENT_TIMEOUT_MS, agentEstimateUsd, agentMessages, agentSystemPrompt, alternativeFromReply, answersQuestion, briefOfSet, cleanDirections, cleanHex, cleanSpec, cleanSubject, fallbackPlan, LIVE_RENDER_WAIT_MS, MAX_DIRECTIONS, MAX_STEPS, oneOfOffered, parseAgentAnswer, planFromAnswer, readsAsChange, RENDER_WAIT_MS, renderWaitMs, setAskedFor, stepTimeoutMs, styleNamedIn, type AgentContext, type AgentImage } from '../src/agent';
import { CHECK_MAX_TOKENS, checkEstimateUsd, checkSystemPrompt, parseCheck } from '../src/check';
import { DEFAULT_LIVE_DEADLINE_MS } from '../src/config';
import { STALE_TURN_MS } from '../src/startup';
import { cropBox, planSize } from '@dream-study/contract/aspect';
import { CritiqueUnreadable, parseCritique } from '../src/critic';
import { scoreText } from '../src/evals';
import { buildEditInput, buildImageInput, classifyFal, decodeDataUri, toDataUri } from '../src/fal';
import { answerLang, langOf, messageLang, reasonIn, threadLang } from '../src/lang';
import { editSourceUri, prepareImage, sniffImageType } from '../src/images';
import { chatCostUsd, EDIT_MODELS, formatSeconds, formatUsd, IMAGE_MODELS, MAX_REFERENCES, referencedPriceUsd } from '@dream-study/contract/models';
import { pinRole } from '@dream-study/contract/boards';
import { estimateFor } from '../src/actions';
import { differenceHash, hashDistance, NEAR_BITS, referenceNote } from '../src/references';
import { decide, mergeSignals, namedThings, objectName, parseClassifierAnswer, ROUTER_SYSTEM_PROMPT, ruleSignals } from '../src/router';
import { promptForModel, referencedPrompt, reimagineEditPrompt, roleLines, withHexCodes } from '../src/prompts';
import { REWRITE_RULES, shapeLine } from '../src/enhance';
import { namedNote } from '@dream-study/contract/format';
import { checkPromptRules } from '../src/safety';
import { extractCutJson, extractJson } from '../src/singular';
import { applyStyle } from '@dream-study/contract/styles';
import { PRESETS } from '@dream-study/contract/presets';

describe('rule signals', () => {
  it('finds the sign text in the shop-sign preset, and leaves it to the fast model', () => {
    const s = ruleSignals(PRESETS[0].prompt);
    assert.deepEqual(s.text, ['OPEN LATE']);
    // FLUX.2 [dev] spelled every text prompt in the 2026-12-04 evals right, and FLUX 3.1 Fast in those of 2026-12-09.
    const d = decide(s, 'rules');
    assert.equal(d.model, 'flux-3.1-fast');
    assert.match(d.reason, /^Readable text “OPEN LATE”: in the evals the fast model spelled every word right$/);
    // An edit still sends text to the best edit model, Nano Banana 3.
    assert.equal(decide(s, 'rules', 'edit').model, 'nano-banana-3-edit');
  });

  it('sends text with a fiddly object or a group to GPT Image 2.6', () => {
    assert.equal(decide(ruleSignals('A violin in a shop window under a sign that says OPEN'), 'rules').model, 'gpt-image-2.6');
    assert.equal(decide(ruleSignals('Five kids holding a banner that says GO TEAM'), 'rules').model, 'gpt-image-2.6');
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
    assert.equal(decide(s, 'rules').model, 'flux-3.1-fast');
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
    assert.equal(decide(ruleSignals('Three musicians on a stage'), 'rules').model, 'gpt-image-2.6');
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

  it('asks FLUX 3.1 Fast for a ratio at 1K, and GPT Image 2.6 for an exact size at medium quality', () => {
    const flux = buildImageInput('flux-3.1-fast', { prompt: 'p', width: 1280, height: 720 });
    assert.deepEqual(flux, { prompt: 'p', aspect_ratio: '16:9', resolution: '1k', output_format: 'jpeg', sync_mode: true });
    assert.equal(buildImageInput('flux-3.1-fast', { prompt: 'p', width: 832, height: 1248 }).aspect_ratio, '2:3');
    const gpt = buildImageInput('gpt-image-2.6', { prompt: 'p', width: 720, height: 1280 });
    assert.deepEqual(gpt, { prompt: 'p', image_size: { width: 720, height: 1280 }, num_images: 1, output_format: 'jpeg', sync_mode: true, quality: 'medium' });
    assert.equal(IMAGE_MODELS['gpt-image-2.6'].endpoint, 'openai/gpt-image-2.6/sunburst/text-to-image');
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
    // Sonnet 5.5 is twenty times Haiku 5.5.
    assert.ok(Math.abs(chatCostUsd('anthropic/claude-sonnet-5.5', 1_000_000, 1_000_000) - 20 * c) < 1e-6);
    // A model the table doesn't know is counted above every model it does.
    for (const known of ['anthropic/claude-haiku-5.5', 'anthropic/claude-haiku-4.5', 'anthropic/claude-sonnet-5.5']) {
      assert.ok(chatCostUsd('unknown/model', 1000, 1000) > chatCostUsd(known, 1000, 1000), known);
    }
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

  it('asks FLUX 3.1 Fast edit and Nano Banana 3 for a ratio, with every image in image_urls', () => {
    const flux = buildEditInput('flux-3.1-fast-edit', { prompt: 'p', imageUri: 'data:image/jpeg;base64,AA==', moreUris: ['data:image/jpeg;base64,BB=='], aspect: '4:3' });
    assert.deepEqual(flux, { prompt: 'p', image_urls: ['data:image/jpeg;base64,AA==', 'data:image/jpeg;base64,BB=='], aspect_ratio: '4:3', resolution: '1k', output_format: 'jpeg', sync_mode: true });
    const nano = buildEditInput('nano-banana-3-edit', { prompt: 'p', imageUri: 'data:image/jpeg;base64,AA==', aspect: '9:16' });
    assert.equal(nano.aspect_ratio, '9:16');
    assert.equal(nano.resolution, '1K');
    assert.equal(EDIT_MODELS['nano-banana-3-edit'].endpoint, 'google/nano-banana-3/edit');
  });

  it('routes edits between the two fal models', () => {
    assert.equal(decide(ruleSignals('Add a sign that says "OPEN LATE"'), 'rules', 'edit').model, 'nano-banana-3-edit');
    assert.equal(decide(ruleSignals('Make it a watercolor painting'), 'rules', 'edit').model, 'flux-3.1-fast-edit');
    assert.equal(decide(ruleSignals('Make it a watercolor painting'), 'rules').model, 'flux-3.1-fast');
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

  it('redoes a marked area only on an image that is an edit of a marked area', () => {
    const leaf: AgentImage = { ...image('poster'), marked: { object: 'leaf' } };
    const images = [image('fox'), leaf];
    const p = planFromAnswer(answer({ action: 'edit', target: 'poster', redo: true, prompt: 'plain cream paper matching the background', subject: 'erased leaf' }), ctx({ images }));
    assert.equal(p.action, 'edit');
    assert.equal(p.targetId, 'poster');
    assert.equal(p.redo, true);
    // A redone image keeps its name, as a marked edit does.
    assert.equal(p.subject, 'poster');
    // Not on an image that had no marks, not with a photo, and not for a new image.
    assert.equal(planFromAnswer(answer({ action: 'edit', target: 'fox', redo: true, prompt: 'Make it night' }), ctx({ images })).redo, undefined);
    assert.equal(planFromAnswer(answer({ action: 'edit', target: 'poster', redo: true, prompt: 'x' }), ctx({ images, photo: true })).redo, undefined);
    assert.equal(planFromAnswer(answer({ action: 'create', redo: true, prompt: 'A poster with one leaf' }), ctx({ images })).redo, undefined);
    assert.equal(planFromAnswer(answer({ action: 'edit', target: 'poster', prompt: 'Make the paper blue' }), ctx({ images })).redo, undefined);
    assert.equal(parseAgentAnswer('{"action":"edit","redo":"yes"}').redo, false);
    // A redo is a removal when the agent says so, when the message does, or when the edit it redoes was one
    // and the message asks for nothing new there. Never without a redo.
    const redo = (text: string, extra: Record<string, unknown> = {}, erased = false) =>
      planFromAnswer(answer({ action: 'edit', target: 'poster', redo: true, prompt: 'plain cream paper', ...extra }), ctx({ text, images: [image('fox'), { ...leaf, marked: { object: 'leaf', erase: erased } }] })).erase;
    assert.equal(p.erase, undefined);
    assert.equal(redo('it is still there', { erase: true }), true);
    assert.equal(redo('remove it properly'), true);
    assert.equal(redo('it is still there', {}, true), true);
    assert.equal(redo('still there, put grass there', {}, true), undefined);
    assert.equal(redo('replace it with a flower instead', { erase: true }, true), undefined);
    assert.equal(planFromAnswer(answer({ action: 'edit', target: 'poster', erase: true, prompt: 'Make the paper blue' }), ctx({ images })).erase, undefined);
  });

  it('tells the agent about redoing only when an image is an edit of a marked area', () => {
    const leaf: AgentImage = { ...image('poster'), marked: { object: 'leaf' } };
    const system = (c: AgentContext) => String(agentMessages(c)[0].content);
    const state = (c: AgentContext) => String(agentMessages(c)[1].content);
    assert.match(system(ctx({ images: [leaf] })), /15\. Redo: an image described as "an edit of a marked area"/);
    assert.match(system(ctx({ images: [leaf] })), /"redo": false, "erase": false, "tool": null, "keep": null, "subject": ""/);
    assert.match(system(ctx({ images: [leaf] })), /Set "erase": true when the change is still only a removal/);
    assert.match(state(ctx({ images: [leaf] })), /image poster \("poster"; .*; an edit of a marked area \(the leaf\); done\)/);
    assert.match(state(ctx({ images: [{ ...leaf, marked: { object: 'leaf', erase: true } }] })), /; an edit of a marked area \(the leaf\), a removal; done\)/);
    assert.match(state(ctx({ images: [{ ...leaf, marked: { object: null } }] })), /; an edit of a marked area; done\)/);
    assert.doesNotMatch(system(ctx()), /15\. Redo|"redo"/);
    assert.doesNotMatch(state(ctx()), /an edit of a marked area/);
    // Not while the visitor is marking something new, and not with a photo attached.
    assert.doesNotMatch(agentSystemPrompt(0.4, 'off', true, false, false, false, { redo: true }), /15\. Redo|"redo"/);
    assert.doesNotMatch(system(ctx({ images: [leaf], photo: true })), /15\. Redo|"redo"/);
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
    assert.match(String(system.content), /Every image is made on fal\. FLUX 3\.1 Fast \(\$0\.015/);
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

  it('cleans a set of directions: routes with a prompt, at most three, each with a name', () => {
    const p = planFromAnswer(answer({ action: 'directions', directions: routes, reply: 'Four routes.', suggestions: ['Go bolder'] }), ctx({ images: [] }));
    assert.equal(p.action, 'directions');
    assert.equal(p.prompt, '');
    assert.equal(MAX_DIRECTIONS, 3);
    assert.match(agentSystemPrompt(0.4), /from two to three\. A set has at most three: when the message asks for more, make three and say so in the reply\./);
    assert.deepEqual(p.directions.map((d) => d.name), ['Quiet morning', 'Route 2', 'Night market']);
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
    assert.equal(photo.directions.length, 3);
    const onePhoto = planFromAnswer(answer({ action: 'directions', directions: routes.slice(0, 1) }), ctx({ photo: true }));
    assert.equal(onePhoto.action, 'edit');
    assert.equal(onePhoto.prompt, 'A tea shop poster, pale morning light');
    // A set asked for that names one of the visitor's images is takes of a change to it; a stranger's id makes it routes.
    const onImage = planFromAnswer(answer({ action: 'directions', target: 'fox', directions: routes }), ctx({ text: 'make it night, three takes' }));
    assert.equal(onImage.takes, true);
    assert.equal(onImage.targetId, 'fox');
    const stranger = planFromAnswer(answer({ action: 'directions', target: 'not-mine', directions: routes }), ctx());
    assert.equal(stranger.takes, false);
    assert.equal(stranger.targetId, null);
    // Takes need edits to be open.
    const closed = planFromAnswer(answer({ action: 'directions', target: 'fox', directions: routes }), ctx({ text: 'make it night, three takes', edits: 'used_up' }));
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
    assert.match(String(system.content), /"directions": \[\], "recommended": null, "why": "", "options": \[\], "look": null, "tool": null, "keep": null, "subject": ""/);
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

  it('keeps a spec per route and the route the agent would go with, by its place among the routes kept', () => {
    const spec = { palette: ['#1F3A2E', 'f4ead5', '#abc', 'navy', '#1f3a2e', '#111111', '#222222', '#333333'], light: 'Pale morning light.', composition: 'Subject low — empty space above', type: 'none' };
    const set = [
      { name: 'Quiet morning', idea: 'Calm.', prompt: 'A tea shop poster, pale morning light', spec },
      { name: 'No prompt', idea: 'Dropped.', prompt: '', spec },
      { name: 'Night market', idea: 'Alive.', prompt: 'A tea shop poster, lantern light', spec: 'oops' },
    ];
    const p = planFromAnswer(answer({ action: 'directions', directions: set, recommended: 3, why: 'Lantern light fits an evening tea brand — and reads warm.' }), ctx({ images: [] }));
    assert.deepEqual(p.directions.map((d) => d.name), ['Quiet morning', 'Night market']);
    assert.deepEqual(p.directions[0].spec, { palette: ['#1f3a2e', '#f4ead5', '#aabbcc', '#111111', '#222222'], light: 'Pale morning light', composition: 'Subject low, empty space above', type: 'none' });
    assert.equal(p.directions[1].spec, undefined);
    // The third route in the answer is the second one kept.
    assert.deepEqual(p.recommended, { index: 1, why: 'Lantern light fits an evening tea brand, and reads warm.' });
    // A pick of a dropped route, or none, is no pick; a number in words still counts.
    assert.equal(planFromAnswer(answer({ action: 'directions', directions: set, recommended: 2 }), ctx({ images: [] })).recommended, null);
    assert.equal(planFromAnswer(answer({ action: 'directions', directions: set }), ctx({ images: [] })).recommended, null);
    assert.equal(planFromAnswer(answer({ action: 'directions', directions: set, recommended: 'route 1' }), ctx({ images: [] })).recommended?.index, 0);
    assert.equal(planFromAnswer(answer({ action: 'directions', directions: set, recommended: 7 }), ctx({ images: [] })).recommended, null);
    // Takes are short edit instructions: no spec, but a pick.
    const takes = planFromAnswer(answer({ action: 'directions', target: 'fox', directions: set, recommended: 1, why: 'Smallest change.' }), ctx({ text: 'Two takes on making it night' }));
    assert.equal(takes.takes, true);
    assert.ok(takes.directions.every((d) => d.spec === undefined));
    assert.equal(takes.recommended?.index, 0);
    // One image has no pick.
    assert.equal(planFromAnswer(answer({ action: 'create', prompt: 'A dog', recommended: 1 }), ctx()).recommended, null);
    assert.equal(cleanSpec({ palette: [], light: '', composition: '', type: '' }), null);
    assert.equal(cleanHex('#ABC'), '#aabbcc');
    assert.equal(cleanHex('rgb(1,2,3)'), null);

    const system = agentSystemPrompt(0.4);
    assert.match(system, /"spec": \{"palette": \[\], "light": "", "composition": "", "type": ""\}/);
    assert.match(system, /Put in "recommended" the number of the route you would go with/);
    assert.match(system, /The spec must agree with the prompt/);
    // With a board, prompts name colours in words and the codes are for the spec.
    assert.match(agentSystemPrompt(0.4, 'off', false, true), /its hex codes are for a route's "spec" palette only/);
  });

  it('keeps the routes that arrived whole when the answer is cut off at the token limit', () => {
    const route = (name: string) => ({ name, idea: `${name} idea.`, prompt: `A tea shop poster, ${name.toLowerCase()}`, spec: { palette: ['#1f3a2e', '#f4ead5'], light: 'Soft', composition: 'Centred', type: 'none' } });
    const whole = JSON.stringify({ action: 'directions', prompt: '', target: null, settings: {}, reply: 'Three routes.', alternative: null, suggestions: ['Go bolder'], directions: [route('Ink wash'), route('Colour blocks'), route('Rainy window')], recommended: 2, why: 'Reads fastest.' });
    // Cut in the third route's prompt: the first two are kept, with their specs; the pick and the rest after the cut are gone.
    const cut = whole.slice(0, whole.indexOf('Rainy window') + 40);
    const kept = planFromAnswer(parseAgentAnswer(cut, 'length'), ctx({ images: [] }));
    assert.equal(kept.action, 'directions');
    assert.deepEqual(kept.directions.map((d) => d.name), ['Ink wash', 'Colour blocks']);
    assert.deepEqual(kept.directions[1].spec?.palette, ['#1f3a2e', '#f4ead5']);
    assert.equal(kept.reply, 'Three routes.');
    assert.equal(kept.recommended, null);
    assert.equal(kept.fallback, false);
    // Cut inside the third route's spec, after its prompt: all three are kept.
    const late = planFromAnswer(parseAgentAnswer(whole.slice(0, whole.lastIndexOf('"light"')), 'length'), ctx({ images: [] }));
    assert.deepEqual(late.directions.map((d) => d.name), ['Ink wash', 'Colour blocks', 'Rainy window']);
    assert.deepEqual(late.directions[2].spec, { palette: ['#1f3a2e', '#f4ead5'], light: '', composition: '', type: '' });
    // Inside a code fence that never closed, too.
    assert.equal(parseAgentAnswer('Here you go:\n```json\n' + cut, 'length').directions.length, 2);
    // Cut before any route arrived whole, or not cut at all: unreadable, so the visitor's own words go through.
    assert.throws(() => parseAgentAnswer(whole.slice(0, whole.indexOf('Ink wash') + 30), 'length'), /unreadable agent answer/);
    assert.throws(() => parseAgentAnswer(cut, 'stop'), /unreadable agent answer/);
    assert.throws(() => parseAgentAnswer(cut), /unreadable agent answer/);
    // One image cut after its prompt is still that image; cut inside the prompt it is not.
    const one = '{"action": "create", "prompt": "A red fox in tall grass", "target": null, "settings": {}, "reply": "On it", "sugg';
    assert.equal(parseAgentAnswer(one, 'length').prompt, 'A red fox in tall grass');
    assert.throws(() => parseAgentAnswer('{"action": "create", "prompt": "A red fox in ta', 'length'), /unreadable agent answer/);
    assert.throws(() => parseAgentAnswer('{"action": "create", "settings": {}, "prompt": "A red fox in ta', 'length'), /unreadable agent answer/);

    assert.deepEqual(extractCutJson('{"a": [1, {"b": "x } ] \\" y"}, {"c": 2'), { a: [1, { b: 'x } ] " y' }] });
    assert.deepEqual(extractCutJson('{"a": {"b": 1}} trailing'), { a: { b: 1 } });
    assert.throws(() => extractCutJson('{"a": "never closes'), /nothing complete/);
    assert.throws(() => extractCutJson('no json here'), /no JSON object/);
    // Room for a set of three with specs after Sonnet 5.5's thinking (3,545 tokens out for one on
    // 2026-12-09), and time to write all of it at about 100 tokens a second.
    assert.ok(AGENT_MAX_TOKENS >= 8000);
    assert.ok(AGENT_TIMEOUT_MS >= (AGENT_MAX_TOKENS / 100) * 1000);
    // A check of a hard picture used all of 2,000 tokens thinking and wrote no answer (2026-12-09).
    assert.ok(CHECK_MAX_TOKENS >= 4000);
  });

  it('holds back a full call per agent call, and starts a step only while the message has time', () => {
    // A live Sonnet 5.5 call (5,000 tokens in, 1,500 out) is about 2.4 cents; the hold covers a full one.
    assert.ok(agentEstimateUsd('anthropic/claude-sonnet-5.5') >= chatCostUsd('anthropic/claude-sonnet-5.5', 6000, AGENT_MAX_TOKENS));
    assert.ok(agentEstimateUsd('anthropic/claude-sonnet-5.5') < 0.1);
    assert.ok(agentEstimateUsd('anthropic/claude-haiku-5.5') < 0.006);

    assert.equal(stepTimeoutMs(0), AGENT_TIMEOUT_MS);
    assert.equal(stepTimeoutMs(10_000), AGENT_TIMEOUT_MS);
    // Later, the call gets what is left before the deadline, so the message answers before Vercel's 120 s.
    assert.equal(stepTimeoutMs(70_000), AGENT_DEADLINE_MS - 70_000);
    assert.ok(AGENT_DEADLINE_MS + 10_000 <= 120_000);
    // With too little left, no step: the answer before it stands.
    assert.equal(stepTimeoutMs(AGENT_DEADLINE_MS - 5_000), null);
    assert.equal(stepTimeoutMs(AGENT_DEADLINE_MS + 1), null);
    // A shorter deadline (AGENT_DEADLINE_MS in the environment) moves every step with it.
    assert.equal(stepTimeoutMs(1_000, 20_000), 19_000);
    assert.equal(stepTimeoutMs(6_000, 20_000), null);
  });

  it('waits for a render only while a check still fits after it, and for 30 s at most', () => {
    // Early in a message: the full wait, which FLUX.2 [dev] and the edit models finish inside.
    assert.equal(renderWaitMs(5_000), RENDER_WAIT_MS);
    assert.equal(RENDER_WAIT_MS, 30_000);
    // Later: what is left once a check's call (15 s) is set aside.
    assert.equal(renderWaitMs(70_000), AGENT_DEADLINE_MS - 70_000 - 15_000);
    // Too little left to see a render end: no wait, and the reply goes out first.
    assert.equal(renderWaitMs(AGENT_DEADLINE_MS - 16_000), null);
    // The whole loop fits Vercel's 120 s: plan, look, search, wait, check, fix, check.
    assert.ok(MAX_STEPS === 4);
  });

  it('lets a live turn wait out a slow render, and still ends it well before the sweep would', () => {
    // A live turn answers no request: it waits up to 150 s for a render, with the check still after it.
    assert.equal(renderWaitMs(5_000, DEFAULT_LIVE_DEADLINE_MS, LIVE_RENDER_WAIT_MS), LIVE_RENDER_WAIT_MS);
    // The menu of 2026-12-09: 21 s of agent and classifier, then 78 s in fal's queue, is inside the wait.
    assert.ok(renderWaitMs(21_000, DEFAULT_LIVE_DEADLINE_MS, LIVE_RENDER_WAIT_MS)! > 84_000);
    assert.equal(renderWaitMs(150_000, DEFAULT_LIVE_DEADLINE_MS, LIVE_RENDER_WAIT_MS), DEFAULT_LIVE_DEADLINE_MS - 150_000 - 15_000);
    // The first call ends inside the deadline, and every later one starts before it with what is
    // left as its timeout, so the turn ends by the deadline, well before a working turn counts as lost.
    assert.ok(AGENT_TIMEOUT_MS < DEFAULT_LIVE_DEADLINE_MS);
    assert.ok(DEFAULT_LIVE_DEADLINE_MS + 60_000 <= STALE_TURN_MS);
  });

  it('reads a check, and calls an answer that names a flaw without "ok" a miss', () => {
    const fine = parseCheck('```json\n{"ok": true, "flaw": "", "fix": "", "reply": "The sign reads OPEN — in gold.", "suggestions": ["Make it night", "Make it night", "Add a cat"], "lang": "tr"}\n```');
    assert.deepEqual(fine, { ok: true, flaw: null, fix: null, erase: false, reply: 'The sign reads OPEN, in gold.', suggestions: ['Make it night', 'Add a cat'], lang: 'tr' });
    const miss = parseCheck('{"flaw": "the sign reads OPNE.", "fix": "Correct the sign to read OPEN", "reply": "Fixing the sign."}');
    assert.equal(miss.ok, false);
    assert.equal(miss.flaw, 'the sign reads OPNE');
    assert.equal(miss.fix, 'Correct the sign to read OPEN');
    // An image that is fine has no fix, whatever else the answer says.
    assert.equal(parseCheck('{"ok": true, "fix": "Make it bluer"}').fix, null);
    // Not ok with no usable fix: the reply names it, and nothing is made.
    assert.equal(parseCheck('{"ok": false, "flaw": "the cafe is missing", "fix": "-"}').fix, null);
    assert.throws(() => parseCheck('It looks lovely!'), /unreadable check/);
  });

  it('tells a check whether a fix follows it, and how a fix of a marked area is written', () => {
    assert.match(checkSystemPrompt({ fix: true, marked: false }), /the app makes the fix right away and shows it to you/);
    assert.doesNotMatch(checkSystemPrompt({ fix: true, marked: false }), /makes no more fixes/);
    assert.match(checkSystemPrompt({ fix: false, marked: false }), /makes no more fixes for this message, so when there is a fix, make the first of "suggestions" that fix/);
    assert.match(checkSystemPrompt({ fix: true, marked: false }), /what to change, then what must stay as it is/);
    const marked = checkSystemPrompt({ fix: true, marked: true });
    assert.match(marked, /The app draws only that area again/);
    assert.match(marked, /"erase": false/);
    assert.doesNotMatch(checkSystemPrompt({ fix: true, marked: false }), /"erase"/);
    // A check holds back less than an agent call.
    assert.ok(checkEstimateUsd('anthropic/claude-sonnet-5.5') < agentEstimateUsd('anthropic/claude-sonnet-5.5'));
  });

  it('tells the agent it will see the image before the visitor reads the reply, so the plan never describes it', () => {
    const rules = agentSystemPrompt(0.4);
    assert.match(rules, /7\. Honesty: never describe an image you have not seen\. When this answer makes one image, it has not been made yet: the app shows it to you once it is done/);
    assert.doesNotMatch(rules, /the image is still rendering when your reply is shown/);
  });

  it("quotes the agent's own model's price for a message", () => {
    // Sonnet 5.5: about 1.2 cents a message, as the first live calls cost; Haiku 5.5 about $0.0006.
    assert.match(agentSystemPrompt(0.4), /Each message also costs about \$0\.0119 for you, on Singular\./);
    assert.match(agentSystemPrompt(0.4, 'off', false, false, false, false, { model: 'anthropic/claude-haiku-5.5' }), /costs about \$0\.00059 for you/);
    assert.doesNotMatch(agentSystemPrompt(0.4), /\$0\.0005 for you/);
  });

  it('makes one image of the brief, not of the words, when a set falls back', () => {
    assert.equal(briefOfSet('Three directions for a tea shop poster'), 'a tea shop poster');
    assert.equal(briefOfSet('give me 4 different options for a logo of a fox'), 'a logo of a fox');
    assert.equal(briefOfSet('Show me a few routes on a jazz night flyer'), 'a jazz night flyer');
    assert.equal(briefOfSet('directions for a hiking map'), 'a hiking map');
    // Not a request for a set: left alone.
    assert.equal(briefOfSet('A signpost with three directions'), 'A signpost with three directions');
    assert.equal(briefOfSet('three options'), 'three options');
    const p = fallbackPlan(ctx({ text: 'Three directions for a tea shop poster', images: [] }));
    assert.equal(p.action, 'create');
    assert.equal(p.prompt, 'a tea shop poster');
    assert.equal(p.fallback, true);
    // A change keeps the visitor's words.
    assert.equal(fallbackPlan(ctx({ text: 'make three versions of it warmer', clicked: image('fox') })).prompt, 'make three versions of it warmer');
  });

  it('takes one image when the question about how many is asked again or left unanswered', () => {
    const asked = { text: 'some posters of a tea shop', options: ['Just one', 'Three to compare'] };
    // Asked again after the visitor answered with a tap: one image of the request the question was about.
    const again = planFromAnswer(answer({ action: 'ask', reply: 'One, or three?', options: ['One', 'Three'] }), ctx({ text: 'just one.', count: 'asked', asked, images: [] }));
    assert.equal(again.action, 'create');
    assert.equal(again.prompt, 'some posters of a tea shop');
    assert.deepEqual(again.options, []);
    // Asked again after a new request that ignored the question: one image of the new request.
    const ignored = planFromAnswer(answer({ action: 'ask', reply: 'One, or three?' }), ctx({ text: 'a lighthouse at night', count: 'asked', asked, images: [] }));
    assert.equal(ignored.action, 'create');
    assert.equal(ignored.prompt, 'a lighthouse at night');
    // The agent's own prompt wins over both.
    assert.equal(planFromAnswer(answer({ action: 'ask', prompt: 'A lighthouse at night, long exposure' }), ctx({ count: 'asked', asked, images: [] })).prompt, 'A lighthouse at night, long exposure');
    // Once the thread has a count, the question is never put again; with an image clicked it is a change to it.
    assert.equal(planFromAnswer(answer({ action: 'ask', reply: 'How many?' }), ctx({ count: 3, text: 'make it night', clicked: image('fox') })).action, 'edit');
    // Before it was asked, it is still a question.
    assert.equal(planFromAnswer(answer({ action: 'ask', reply: 'How many?', options: ['One', 'Three'] }), ctx({ count: 'unasked' })).action, 'ask');
    assert.equal(answersQuestion('Three to compare!', asked.options), true);
    assert.equal(answersQuestion('three posters', asked.options), false);
    const [system, user] = agentMessages(ctx({ count: 'asked' }));
    assert.match(String(system.content), /When the line says you asked and the new message does not answer the question, take it as one image/);
    assert.match(String(user.content), /^Images per request: you asked already; the new message is the answer, or one image when it does not answer$/m);
  });

  it('shows an edit next to the image it was made from, and asks for a check of the change', () => {
    const shown = agentMessages(
      ctx({
        shown: [
          { id: 'lighthouse', subject: 'lighthouse', uri: 'data:image/jpeg;base64,AFTER', why: 'looked' },
          { id: 'fox', subject: 'fox', uri: 'data:image/jpeg;base64,BEFORE', why: 'before' },
        ],
      }),
    );
    const parts = shown[1].content as Array<{ type: string; text?: string; image_url?: { url: string } }>;
    assert.deepEqual(parts.slice(1).map((c) => c.image_url?.url), ['data:image/jpeg;base64,AFTER', 'data:image/jpeg;base64,BEFORE']);
    assert.match(parts[0].text ?? '', /^Shown to you: image lighthouse \("lighthouse"\), attached below$/m);
    assert.match(parts[0].text ?? '', /^Shown to you: image fox \("fox"\), the image that edit was made from, attached below$/m);
    assert.match(parts[0].text ?? '', /1\. image lighthouse, which you asked to look at; 2\. image fox, the image that edit was made from \(before the change\)\./);
    assert.match(String(shown[0].content), /Checking an edit: when the message asks whether a change worked or whether anything else changed/);
    assert.match(String(shown[0].content), /first whether the change that was asked for happened, then anything else that differs/);
    // The follow-up that starts the check is only suggested where the agent can look.
    assert.match(agentSystemPrompt(0.4, 'off', false, false, false, false, { look: true }), /for an edit, make one of them a check of the result, such as "Did anything else change\?"/);
    assert.doesNotMatch(agentSystemPrompt(0.4), /Did anything else change/);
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

  it('lets the agent offer routes of an open brief on its own, and nowhere else', () => {
    const brief = { text: 'A poster for a small tea brand, calm and premium', images: [] };
    const set = [routes[0], routes[1], routes[3]];
    const offered = planFromAnswer(answer({ action: 'directions', directions: set, recommended: 2, why: 'Reads fast.', reply: 'Three routes to choose from.' }), ctx(brief));
    assert.equal(offered.action, 'directions');
    assert.equal(offered.offered, true);
    assert.equal(offered.directions.length, 3);
    // Asked for, in words, by the thread's count, or as the answer to the question: not an offer.
    for (const asked of [
      ctx({ ...brief, text: 'Three directions for a tea brand poster' }),
      ctx({ ...brief, text: 'Some ideas for a tea brand poster' }),
      ctx({ ...brief, text: 'Three to compare' }),
      ctx({ ...brief, text: 'Bir çay markası için üç seçenek' }),
      ctx({ ...brief, count: 3 }),
      ctx({ ...brief, count: 'asked' }),
    ]) {
      const p = planFromAnswer(answer({ action: 'directions', directions: set }), asked);
      assert.equal(p.action, 'directions', asked.text);
      assert.equal(p.offered, undefined, asked.text);
    }
    assert.equal(setAskedFor({ text: 'A poster for a tea brand', count: 'offered' }), false);
    assert.equal(setAskedFor({ text: 'A poster for a tea brand', count: 1 }), false);

    // Offered with a clicked image, a photo, or inside a chosen route, it is one image: the route the agent
    // would go with, without the reply about the set.
    const pick = { action: 'directions', directions: set, recommended: 2, reply: 'Three routes to choose from.' };
    const clicked = planFromAnswer(answer(pick), ctx({ text: 'Make it feel more premium', clicked: image('fox') }));
    assert.equal(clicked.action, 'edit');
    assert.equal(clicked.targetId, 'fox');
    assert.equal(clicked.prompt, 'A tea shop poster, flat colour blocks');
    assert.equal(clicked.reply, '');
    assert.deepEqual(clicked.directions, []);
    assert.equal(clicked.offered, undefined);
    const photo = planFromAnswer(answer(pick), ctx({ text: 'Make it feel more premium', photo: true }));
    assert.equal(photo.action, 'edit');
    assert.equal(photo.prompt, 'A tea shop poster, flat colour blocks');
    const inRoute = planFromAnswer(answer(pick), ctx({ ...brief, direction: { name: 'Bold graphic', idea: '', prompt: 'A tea shop poster, flat colour blocks' } }));
    assert.equal(inRoute.action, 'create');
    assert.equal(inRoute.prompt, 'A tea shop poster, flat colour blocks');
    // Takes of a change nobody asked for are one edit too.
    const takes = planFromAnswer(answer({ ...pick, target: 'fox' }), ctx({ text: 'Make it moodier' }));
    assert.equal(takes.action, 'edit');
    assert.equal(takes.targetId, 'fox');
    assert.equal(takes.takes, false);

    // When the limits leave no room for the set, it becomes the one image of the agent's pick.
    const one = oneOfOffered(offered);
    assert.equal(one.action, 'create');
    assert.equal(one.prompt, 'A tea shop poster, flat colour blocks');
    assert.equal(one.reply, '');
    assert.deepEqual(one.directions, []);
    assert.equal(one.offered, false);
  });

  it('puts the rule about offering routes in the prompt only where an offer can stand', () => {
    const system = (c: Partial<AgentContext>) => String(agentMessages(ctx(c))[0].content);
    const state = (c: Partial<AgentContext>) => String(agentMessages(ctx(c))[1].content);
    assert.match(system({ count: 'unasked' }), /\n16\. Offering directions: when the new message is an open brief/);
    assert.match(system({ count: 'unasked' }), /or on your own for an open brief \(rule 16\)/);
    assert.match(system({ count: 'unasked' }), /the action is "ask" \(unless it is an open brief: rule 16 comes first/);
    for (const no of [{ clicked: image('fox') }, { photo: true }, { forced: 'create' as const }, { direction: { name: 'Bold graphic', idea: '', prompt: 'A poster' } }]) {
      assert.doesNotMatch(system({ count: 'unasked', ...no }), /Offering directions|rule 16/);
    }
    assert.doesNotMatch(agentSystemPrompt(0.4, 'off', true, false, false, false, { offer: true }), /Offering directions/);
    assert.doesNotMatch(system({ count: 'unasked' }), /—/);
    // After an offered set the thread wants one image per request until the visitor says otherwise.
    assert.match(state({ count: 'offered' }), /^Images per request: one unless the message asks for more; the visitor has not said, and the last set was one you offered$/m);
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
    assert.match(String(system.content), /"suggestions": \[\], "directions": \[\], "recommended": null, "why": "", "tool": null, "keep": null, "subject": ""/);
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
    assert.match(agentSystemPrompt(0.4, 'off', false, false, true), /"directions": \[\], "recommended": null, "why": "", "tool": null, "keep": null, "subject": "", "lang": "", "photo": ""\}/);
    assert.match(agentSystemPrompt(0.4, 'off', false, false, true), /Takes: when the set is for a change to an image or a photo/);
  });
});

describe('prompt craft', () => {
  it('writes prompts the way the model makers ask: quotes, blank signs, positives, plain words, a light touch', () => {
    assert.match(REWRITE_RULES, /every count, colour and position they gave/);
    assert.match(REWRITE_RULES, /Add no people or animals the user did not ask for/);
    assert.match(REWRITE_RULES, /already detailed, polish it and add little/);
    assert.match(REWRITE_RULES, /in double quotes, spelled and capitalised exactly/);
    assert.match(REWRITE_RULES, /describe it as blank or facing away/);
    assert.match(REWRITE_RULES, /never what is not: for a street with no cars, write an empty street/);
    assert.match(REWRITE_RULES, /no praise words such as beautiful and no quality tags such as 8K/);
    assert.match(REWRITE_RULES, /under 70 words/);
    // From the paid run of 2026-12-06: no invented absences, no sign of its own, no ratio in the prompt.
    assert.match(REWRITE_RULES, /Name nothing in order to say it is missing/);
    assert.match(REWRITE_RULES, /Add no sign, label or screen of your own\. When the user asks for one and gives no words for it/);
    assert.match(shapeLine('16:9'), /without writing the ratio or naming the frame in the prompt/);
    assert.doesNotMatch(REWRITE_RULES, /—/);
    assert.match(shapeLine('16:9'), /^The image will be 16:9 \(width to height\): compose for that shape/);
    // The agent writes by the same rules, composes for the chip, and an edit says what stays.
    const system = agentSystemPrompt(0.4);
    assert.ok(system.includes(REWRITE_RULES));
    assert.match(system, /Compose for the aspect ratio in Chips/);
    assert.match(system, /what to change, then what must stay as it is\. Name the few things most at risk, such as the face, the pose, the framing and the light, and close with the words and everything else unchanged/);
    assert.match(system, /leave the ratio itself out of the prompt/);
    assert.doesNotMatch(system, /only what to change/);
  });

  it('shapes the prompt for the model routing picked: style early and hex codes for FLUX.2 only', () => {
    const prompt = 'A tea shop on a quiet street at dawn. Deep navy awning, cream walls, a sign that reads "NAVY & CREAM".';
    const palette = [
      { name: 'deep navy', hex: '#0B1F3A' },
      { name: 'navy', hex: '#112244' },
      { name: 'cream', hex: '#f4ead5' },
    ];
    const flux = promptForModel('flux-2-dev', prompt, 'watercolor', palette);
    // The style sentence sits right after the first sentence; the longest colour name wins; quoted words are left alone.
    assert.match(flux, /^A tea shop on a quiet street at dawn\. .*watercolo.*Deep navy \(color #0b1f3a\) awning, cream \(color #f4ead5\) walls, a sign that reads "NAVY & CREAM"\.$/i);
    assert.equal(flux.match(/color #/g)?.length, 2);
    // GPT Image 2 has no such guidance: the style stays last and colours stay words.
    assert.equal(promptForModel('gpt-image-2', prompt, 'watercolor', palette), applyStyle(prompt, 'watercolor'));
    // One sentence, or no style: nothing moves.
    assert.equal(promptForModel('flux-2-dev', 'a fox in the snow', 'watercolor'), applyStyle('a fox in the snow', 'watercolor'));
    assert.equal(promptForModel('flux-2-dev', prompt, 'none'), prompt);
    // A full stop inside quoted words is not the end of the sentence.
    assert.match(promptForModel('flux-2-dev', 'A poster that reads "Open. Daily." in red. A cat sits below.', 'watercolor'), /in red\. .*watercolo.* A cat sits below\.$/i);
    // Each colour gets its code once, and a code already there is not doubled.
    assert.equal(withHexCodes('cream cup on cream cloth', palette), 'cream (color #f4ead5) cup on cream cloth');
    assert.equal(withHexCodes('a cream (color #f4ead5) cup', palette), 'a cream (color #f4ead5) cup');
    assert.equal(withHexCodes('a creamy cup', palette), 'a creamy cup');
    assert.equal(withHexCodes('a cup', [{ name: 'cream', hex: 'not a colour' }]), 'a cup');
  });

  it('notes named characters and brands without changing the model or blocking', () => {
    assert.match(ROUTER_SYSTEM_PROMPT, /"named": \[\]/);
    assert.match(ROUTER_SYSTEM_PROMPT, /This does not make a prompt unsafe/);
    assert.deepEqual(namedThings(['Mickey Mouse (Disney)', ' Nike ', 'Nike', 'x', 'a', 'b2', 'c3', 'd4']), ['Mickey Mouse', 'Nike', 'b2', 'c3']);
    const rules = ruleSignals('Mickey Mouse drinking tea');
    const plain = mergeSignals(rules, parseClassifierAnswer('{"safe": true}'));
    assert.equal(plain.named, undefined);
    const named = mergeSignals(rules, parseClassifierAnswer('{"safe": true, "named": ["Mickey Mouse"]}'));
    assert.deepEqual(named.named, ['Mickey Mouse']);
    const [withNames, without] = [decide(named, 'classifier'), decide(plain, 'classifier')];
    assert.equal(withNames.model, without.model);
    assert.equal(withNames.reason, without.reason);
    assert.equal(namedNote(['Mickey Mouse']), 'Names Mickey Mouse. Check the rights before client use.');
    assert.equal(namedNote(['Mickey Mouse', 'Nike']), 'Names Mickey Mouse and Nike. Check the rights before client use.');
    assert.equal(namedNote([]), null);
    assert.equal(namedNote(undefined), null);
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

describe('reference images', () => {
  it('cost what fal bills: FLUX.2 [dev] edit a megapixel per reference and the output, the newer models flat', () => {
    assert.equal(MAX_REFERENCES, 3);
    assert.equal(referencedPriceUsd('flux-2-edit', 1), 0.024);
    assert.equal(referencedPriceUsd('flux-2-edit', 3), 0.048);
    assert.equal(referencedPriceUsd('nano-banana-2-edit', 3), 0.08);
    // FLUX 3.1 Fast's price takes in up to ten references; Nano Banana 3 is counted flat too.
    assert.equal(referencedPriceUsd('flux-3.1-fast-edit', 1), 0.015);
    assert.equal(referencedPriceUsd('flux-3.1-fast-edit', 3), 0.015);
    assert.equal(referencedPriceUsd('nano-banana-3-edit', 3), 0.045);
    // Auto counts the dearer of the two until it has picked; fast counts the fast edit model.
    assert.equal(estimateFor('fast', false, null, 2), 0.015);
    assert.equal(estimateFor('auto', false, null, 3), 0.045);
    assert.equal(estimateFor('fast', false, null, 0), 0.015);
  });

  it('open the prompt with one line per image, in the order sent', () => {
    assert.deepEqual(roleLines([{ role: 'product' }, { role: 'lighting' }]), [
      'Image 1 is the product: keep its shape, label, colours and materials exactly as they are.',
      'Image 2 sets the light: take its direction, colour and softness, not its subject.',
    ]);
    const kept = referencedPrompt('flux-2-edit', { prompt: 'A bottle on a beach', styleId: 'none' }, [{ role: 'product' }]);
    assert.equal(kept, 'Image 1 is the product: keep its shape, label, colours and materials exactly as they are. Make a new picture: A bottle on a beach. Take nothing else from the reference images.');
    const look = referencedPrompt('nano-banana-2-edit', { prompt: 'A harbour at dawn.', styleId: 'none' }, [{ role: 'look' }]);
    assert.match(look, /^Image 1 sets the look: .* Make a new picture: A harbour at dawn\. Show only what this description names: take no subject from the reference images\.$/);
    // A prompt written by hand for the creation is kept as it is.
    assert.match(referencedPrompt('flux-2-edit', { prompt: 'x', styleId: 'none', written: 'Exactly this.' }, [{ role: 'series' }]), /Make a new picture: Exactly this\. Take nothing else/);
  });

  it('a pin is a subject when it shows one, else the part of the look its tag names', () => {
    assert.equal(pinRole('color', 'product'), 'product');
    assert.equal(pinRole('lighting', null), 'lighting');
    assert.equal(pinRole('generated', null), 'look');
    assert.equal(pinRole('note', 'villain'), 'look');
  });

  it('say what they add under the image', () => {
    assert.equal(referenceNote([{ role: 'product' }]), 'Drawn from 1 reference image: the product');
    assert.equal(referenceNote([{ role: 'character' }, { role: 'series' }, { role: 'mood' }]), 'Drawn from 3 reference images: the character, the route and the mood');
  });

  it('near duplicates hash alike, different pictures do not', async () => {
    const svg = (a: string, b: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect width="150" height="200" fill="${a}"/><rect x="150" width="150" height="200" fill="${b}"/><circle cx="80" cy="60" r="40" fill="${b}"/></svg>`);
    const one = await Effect.runPromise(differenceHash(await sharp(svg('#202020', '#e0e0e0')).jpeg().toBuffer()));
    const recoded = await Effect.runPromise(differenceHash(await sharp(svg('#202020', '#e0e0e0')).resize(150, 100).jpeg({ quality: 40 }).toBuffer()));
    const flipped = await Effect.runPromise(differenceHash(await sharp(svg('#e0e0e0', '#202020')).jpeg().toBuffer()));
    assert.ok(hashDistance(one, recoded) <= NEAR_BITS);
    assert.ok(hashDistance(one, flipped) > NEAR_BITS);
    assert.equal(hashDistance(0b1011n, 0b0001n), 2);
  });
});

describe('the agent drawing from an image', () => {
  const ready = (id: string): AgentImage => ({ id, subject: id, prompt: `A ${id}`, styleId: 'none', aspect: '1:1', model: 'FLUX.2 [dev]', status: 'done', ready: true });
  const ctx = (over: Partial<AgentContext> = {}): AgentContext => ({
    text: 'three posters for this bottle',
    chips: { styleId: 'none', aspect: '1:1', model: 'auto' },
    photo: false,
    clicked: null,
    images: [ready('bottle')],
    history: [],
    edits: 'open',
    forced: null,
    leftUsd: 0.41,
    search: 'off',
    research: null,
    marks: null,
    canReference: true,
    ...over,
  });
  const answer = (json: Record<string, unknown>) => parseAgentAnswer(JSON.stringify(json));

  it('takes the photo, the clicked image or one of the visitor’s own, and nothing else', () => {
    assert.deepEqual(referenceAsk({ id: 'photo', role: 'product' }, ctx({ photo: true })), { id: 'photo', role: 'product' });
    assert.equal(referenceAsk({ id: 'photo', role: 'product' }, ctx()), null);
    assert.deepEqual(referenceAsk('bottle', ctx()), { id: 'bottle', role: 'look' });
    assert.deepEqual(referenceAsk({ id: 'bottle', role: 'Light' }, ctx()), { id: 'bottle', role: 'lighting' });
    // A route is the server's to send, never the agent's.
    assert.deepEqual(referenceAsk({ id: 'bottle', role: 'series' }, ctx()), { id: 'bottle', role: 'look' });
    assert.equal(referenceAsk({ id: 'someone-elses', role: 'product' }, ctx()), null);
    assert.equal(referenceAsk({ id: 'bottle', role: 'product' }, ctx({ canReference: false })), null);
  });

  it('a new picture drawn from the photo is a create, not an edit, and a set of it is routes, not takes', () => {
    const one = planFromAnswer(answer({ action: 'create', prompt: 'A squat amber bottle on a beach', reference: { id: 'photo', role: 'product' }, subject: 'bottle' }), ctx({ photo: true }));
    assert.equal(one.action, 'create');
    assert.deepEqual(one.reference, { id: 'photo', role: 'product' });
    const routes = planFromAnswer(
      answer({
        action: 'directions',
        directions: [
          { name: 'Calm', prompt: 'A squat amber bottle on linen', idea: 'quiet' },
          { name: 'Bold', prompt: 'A squat amber bottle on red', idea: 'loud' },
          { name: 'Busy', prompt: 'A squat amber bottle at a market', idea: 'full' },
        ],
        reference: { id: 'photo', role: 'product' },
      }),
      ctx({ photo: true }),
    );
    assert.equal(routes.action, 'directions');
    assert.equal(routes.takes, false);
    assert.deepEqual(routes.reference, { id: 'photo', role: 'product' });
    // Without a reference, a photo still makes an edit.
    assert.equal(planFromAnswer(answer({ action: 'create', prompt: 'A bottle' }), ctx({ photo: true })).action, 'edit');
    // An edit never carries one.
    assert.equal(planFromAnswer(answer({ action: 'edit', prompt: 'Make it green', target: 'bottle', reference: 'bottle' }), ctx()).reference, undefined);
  });

  it('is told rule 17 only when it may, and rule 18 always but for marked edits', () => {
    assert.match(agentSystemPrompt(0.4, 'off', false, false, false, false, { reference: true }), /^17\. References:/m);
    assert.match(agentSystemPrompt(0.4, 'off', false, false, false, false, { reference: true }), /"reference": null, /);
    assert.doesNotMatch(agentSystemPrompt(0.4, 'off', false, false, false, false, {}), /^17\. References:|"reference"/m);
    assert.match(agentSystemPrompt(0.4, 'off', false, false, false, false, {}), /^18\. Same subject, same words:/m);
    assert.doesNotMatch(agentSystemPrompt(0.4, 'off', true, false, false, false, { reference: true }), /^1[78]\. /m);
    assert.match(agentSystemPrompt(0.4, 'off', false, false, false, false, {}), /\$0\.015 with up to three references/);
  });
});
