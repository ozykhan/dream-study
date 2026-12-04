import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';
import * as reimagineRoute from '@/app/api/reimagine/route';
import { eq } from 'drizzle-orm';
import { budget } from '@/lib/budget';
import { runApp } from '@/lib/runtime';
import { labRuns, reimaginings } from '@/lib/db/schema';
import { PRESETS } from '@/lib/presets';
import { seed } from '@/lib/seed';
import { call, getDb, locked, request, setupApp } from './helpers/app';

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
  it('stay out of the showcase until checked, and load once', async () => {
    assert.deepEqual(await runApp(seed(root)), { loaded: true });
    assert.deepEqual(await runApp(seed(root)), { loaded: false });

    const re = await call(reimagineRoute.GET, request('/api/reimagine', { cookies: locked() }));
    const picks = Object.fromEntries(re.json.reimaginings.map((r: { id: string; after: { model: { id: string } } }) => [r.id, r.after.model.id]));
    assert.deepEqual(picks, {
      'seed-reimagine-shop-sign': 'flux-2-dev',
      'seed-reimagine-hands': 'gpt-image-2',
      'seed-reimagine-two-people': 'flux-2-dev',
    });
    // Seed renders are not spend, on either provider.
    const b = await runApp(budget());
    assert.equal(b.spentUsd, 0);
    assert.equal(b.photos?.spentUsd, 0);
  });

  it('replace the pairs made from the prompt with remakes checked better, under the same ids', async () => {
    const file = path.join(root, 'seed', 'reimagine.json');
    const old = JSON.parse(await readFile(file, 'utf8'));
    const runs = old.runs.map((r: { ms: number }) => ({ ...r, ms: 12000, prompt: 'Make this picture again, fixed' }));
    const critiques = {
      'shop-sign': { fixes: ['Remove the swirl before OPEN'], watermark: 'app' },
      hands: { fixes: ['Give the oud a proper neck'], watermark: 'app' },
      'two-people': { fixes: ['Untangle the hands on the handle'], watermark: null },
    };
    const checked = {
      'shop-sign': { better: 'nano-banana-2-edit', notes: { 'nano-banana-2-edit': 'Removed the swirl.' } },
      // Better on the model Auto would not pick for an oud.
      hands: { better: 'flux-2-edit' },
      // Fixes were listed, but neither remake came out better, so the pair from the prompt stays.
      'two-people': { better: null },
    };
    await writeFile(file, JSON.stringify({ version: '2026-12-04T14:00', critiques, checked, runs }));
    assert.deepEqual(await runApp(seed(root)), { loaded: true });
    assert.deepEqual(await runApp(seed(root)), { loaded: false });

    const re = await call(reimagineRoute.GET, request('/api/reimagine', { cookies: locked() }));
    const picks = Object.fromEntries(re.json.reimaginings.map((r: { id: string; after: { model: { id: string } } }) => [r.id, r.after.model.id]));
    assert.deepEqual(picks, {
      'seed-reimagine-image-shop-sign': 'nano-banana-2-edit',
      'seed-reimagine-image-hands': 'flux-2-edit',
      'seed-reimagine-two-people': 'flux-2-dev',
    });
    const shop = re.json.reimaginings.find((r: { id: string }) => r.id === 'seed-reimagine-image-shop-sign');
    assert.ok(shop.after.notes.some((n: string) => /Removed the swirl$/.test(n)));
    const hands = re.json.reimaginings.find((r: { id: string }) => r.id === 'seed-reimagine-image-hands');
    assert.match(hands.after.routeReason, /came out better than Nano Banana 2/);
    for (const r of re.json.reimaginings.filter((x: { id: string }) => x.id.startsWith('seed-reimagine-image-'))) {
      assert.match(r.after.source.url, /seed-dream-/);
      assert.equal(r.after.source.url, r.original.url);
      assert.equal(r.after.renderMs, 12000);
      assert.equal(r.after.finalPrompt, 'Make this picture again, fixed');
      assert.equal(r.after.fixes.length, 1);
    }
    const b = await runApp(budget());
    assert.equal(b.spentUsd, 0);
    assert.equal(b.photos?.spentUsd, 0);
  });

  it("bring Auto's pick in the loaded comparison up to date with the routing policy", async () => {
    // As loaded before 2026-12-04, when readable text still went to GPT Image 2.
    const db = await getDb();
    await db.update(labRuns).set({ autoPick: { model: 'gpt-image-2', reason: 'Readable text: “OPEN LATE”', source: 'rules' } }).where(eq(labRuns.id, 'seed-lab-shop-sign'));
    await db.update(reimaginings).set({ creationId: 'seed-gpt-shop-sign' }).where(eq(reimaginings.id, 'seed-reimagine-shop-sign'));
    assert.deepEqual(await runApp(seed(root)), { loaded: false });
    const [lab] = await db.select().from(labRuns).where(eq(labRuns.id, 'seed-lab-shop-sign'));
    assert.equal(lab.autoPick?.model, 'flux-2-dev');
    assert.match(lab.autoPick?.reason ?? '', /in the evals the fast model spelled every word right/);
    const [pair] = await db.select().from(reimaginings).where(eq(reimaginings.id, 'seed-reimagine-shop-sign'));
    assert.equal(pair.creationId, 'seed-flux-shop-sign');
  });
});
