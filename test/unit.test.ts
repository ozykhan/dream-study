import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import { accessToken } from '@/lib/access';
import { cropBox, planSize } from '@/lib/aspect';
import { prepareImage, sniffImageType } from '@/lib/images';
import { chatCostUsd, formatSeconds, formatUsd, IMAGE_MODELS } from '@/lib/models';
import { decide, ruleSignals } from '@/lib/router';
import { checkPromptRules } from '@/lib/safety';
import { extractJson } from '@/lib/singular';
import { applyStyle } from '@/lib/styles';
import { PRESETS } from '@/lib/presets';

describe('rule signals', () => {
  it('finds the sign text in the shop-sign preset', () => {
    const s = ruleSignals(PRESETS[0].prompt);
    assert.deepEqual(s.text, ['OPEN LATE']);
    assert.equal(decide(s, 'rules').model, 'gpt-image-2');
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
    const p = await prepareImage(square, 16 / 9);
    assert.equal(p.width, 400);
    assert.equal(p.height, 225);
    assert.equal(p.croppedFrom, '400x400');
    assert.equal(p.mime, 'image/jpeg');
    assert.equal(sniffImageType(p.thumbBytes), 'image/webp');
    const same = await prepareImage(square, 1);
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
