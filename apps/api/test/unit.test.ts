import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Effect } from 'effect';
import sharp from 'sharp';
import { accessToken } from '../src/access';
import { cropBox, planSize } from '@dream-study/contract/aspect';
import { CritiqueUnreadable, parseCritique } from '../src/critic';
import { scoreText } from '../src/evals';
import { buildEditInput, classifyFal, decodeDataUri, toDataUri } from '../src/fal';
import { editSourceUri, prepareImage, sniffImageType } from '../src/images';
import { chatCostUsd, formatSeconds, formatUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { decide, ruleSignals } from '../src/router';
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
  it('asks FLUX.2 for the exact ratio and GPT Image 2 for the closest one', () => {
    assert.deepEqual(planSize(IMAGE_MODELS['flux-2-dev'], '16:9'), { size: '1280x720', width: 1280, height: 720, crop: null });
    assert.deepEqual(planSize(IMAGE_MODELS['flux-2-dev'], '3:4').crop, null);
    const gpt = planSize(IMAGE_MODELS['gpt-image-2'], '9:16');
    assert.equal(gpt.size, '1024x1536');
    assert.deepEqual(gpt.crop, { width: 864, height: 1536 });
    assert.equal(planSize(IMAGE_MODELS['gpt-image-2'], '4:3').size, '1536x1024');
    assert.equal(planSize(IMAGE_MODELS['gpt-image-2'], '1:1').crop, null);
  });

  it('every FLUX.2 size is a multiple of 16', () => {
    for (const [w, h] of IMAGE_MODELS['flux-2-dev'].sizes) assert.ok(w % 16 === 0 && h % 16 === 0, `${w}x${h}`);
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
