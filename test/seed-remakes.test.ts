import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import * as reimagineRoute from '@/app/api/reimagine/route';
import { budget } from '@/lib/budget';
import { PRESETS } from '@/lib/presets';
import { seed } from '@/lib/seed';
import { call, locked, request, setupApp } from './helpers/app';

let app: Awaited<ReturnType<typeof setupApp>>;
let root: string;

// A copy of the seed folder plus made-up fal remakes, so the test does not depend on real runs.
before(async () => {
  app = await setupApp();
  root = await mkdtemp(path.join(os.tmpdir(), 'dream-seed-'));
  await mkdir(path.join(root, 'seed'));
  await mkdir(path.join(root, 'compare', 'dream'), { recursive: true });
  for (const f of await readdir('seed')) {
    if (f === 'manifest.json' || /^(flux|gpt)-.*\.jpg$/.test(f)) await copyFile(path.join('seed', f), path.join(root, 'seed', f));
  }
  for (const p of PRESETS) await copyFile(path.join('compare', 'dream', `${p.id}.jpg`), path.join(root, 'compare', 'dream', `${p.id}.jpg`));
  const runs = [];
  for (const p of PRESETS) {
    for (const model of ['flux-2-edit', 'nano-banana-2-edit']) {
      const file = `fal-${model}-${p.id}.jpg`;
      await writeFile(path.join(root, 'seed', file), await sharp({ create: { width: 64, height: 64, channels: 3, background: '#556677' } }).jpeg().toBuffer());
      runs.push({ preset: p.id, model, at: '2026-12-04T13:00:00.000Z', ok: true, ms: 9000, file });
    }
  }
  await writeFile(path.join(root, 'seed', 'reimagine.json'), JSON.stringify({ runs }));
});

after(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

describe('Dream images remade from the image', () => {
  it('stay out of the showcase without the critic, and load once', async () => {
    assert.deepEqual(await seed(root), { loaded: true });
    assert.deepEqual(await seed(root), { loaded: false });

    const re = await call(reimagineRoute.GET, request('/api/reimagine', { cookies: locked() }));
    const picks = Object.fromEntries(re.json.reimaginings.map((r: { id: string; after: { model: { id: string } } }) => [r.id, r.after.model.id]));
    assert.deepEqual(picks, {
      'seed-reimagine-shop-sign': 'gpt-image-2',
      'seed-reimagine-hands': 'gpt-image-2',
      'seed-reimagine-two-people': 'flux-2-dev',
    });
    // Seed renders are not spend, on either provider.
    const b = await budget();
    assert.equal(b.spentUsd, 0);
    assert.equal(b.photos?.spentUsd, 0);
  });

  it('replace the pairs made from the prompt once remade with fixes, under the same ids', async () => {
    const file = path.join(root, 'seed', 'reimagine.json');
    const old = JSON.parse(await readFile(file, 'utf8'));
    const runs = old.runs.map((r: { ms: number }) => ({ ...r, ms: 12000, prompt: 'Make this picture again, fixed' }));
    const critiques = {
      'shop-sign': { fixes: ['Remove the swirl before OPEN'], watermark: 'app' },
      hands: { fixes: ['Give the oud a proper neck'], watermark: 'app' },
      // Nothing listed, so this one keeps the pair made from the prompt.
      'two-people': { fixes: [], watermark: null },
    };
    await writeFile(file, JSON.stringify({ version: '2026-12-04T14:00', critiques, runs }));
    assert.deepEqual(await seed(root), { loaded: true });
    assert.deepEqual(await seed(root), { loaded: false });

    const re = await call(reimagineRoute.GET, request('/api/reimagine', { cookies: locked() }));
    const picks = Object.fromEntries(re.json.reimaginings.map((r: { id: string; after: { model: { id: string } } }) => [r.id, r.after.model.id]));
    assert.deepEqual(picks, {
      'seed-reimagine-image-shop-sign': 'nano-banana-2-edit',
      'seed-reimagine-image-hands': 'nano-banana-2-edit',
      'seed-reimagine-two-people': 'flux-2-dev',
    });
    for (const r of re.json.reimaginings.filter((x: { id: string }) => x.id.startsWith('seed-reimagine-image-'))) {
      assert.match(r.after.source.url, /seed-dream-/);
      assert.equal(r.after.source.url, r.original.url);
      assert.equal(r.after.renderMs, 12000);
      assert.equal(r.after.finalPrompt, 'Make this picture again, fixed');
      assert.equal(r.after.fixes.length, 1);
    }
    const b = await budget();
    assert.equal(b.spentUsd, 0);
    assert.equal(b.photos?.spentUsd, 0);
  });
});
