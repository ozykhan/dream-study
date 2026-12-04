import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import * as creationsRoute from '@/app/api/creations/route';
import * as labRoute from '@/app/api/lab/route';
import * as reimagineRoute from '@/app/api/reimagine/route';
import { budget } from '@/lib/budget';
import { seed } from '@/lib/seed';
import { startup } from '@/lib/startup';
import { listFeatured } from '@/lib/queries';
import { call, locked, request, setupApp } from './helpers/app';

let app: Awaited<ReturnType<typeof setupApp>>;
before(async () => {
  app = await setupApp();
});
after(() => app.close());

describe('seed data from the 2026-12-04 run', () => {
  it('loads once, and everyone can see it', async () => {
    await startup();
    assert.deepEqual(await seed(), { loaded: false });

    const lab = await call(labRoute.GET, request('/api/lab', { cookies: locked() }));
    assert.equal(lab.json.runs.length, 3);
    const shop = lab.json.runs.find((r: { presetId: string }) => r.presetId === 'shop-sign');
    assert.equal(shop.autoPick.model, 'gpt-image-2');
    assert.deepEqual(shop.lanes.map((l: { renderMs: number }) => l.renderMs), [13964, 43337]);
    assert.match(shop.dream.url, /seed-dream-shop-sign/);

    // With seed/reimagine.json in the repo, the Reimagine pairs are the remakes from the image.
    const remakes: { runs: Array<{ ok: boolean }> } | null = existsSync('seed/reimagine.json')
      ? JSON.parse(readFileSync('seed/reimagine.json', 'utf8'))
      : null;
    const re = await call(reimagineRoute.GET, request('/api/reimagine', { cookies: locked() }));
    const picks = Object.fromEntries(re.json.reimaginings.map((r: { id: string; after: { model: { id: string } } }) => [r.id, r.after.model.id]));
    assert.deepEqual(
      picks,
      remakes
        ? {
            'seed-reimagine-image-shop-sign': 'nano-banana-2-edit',
            'seed-reimagine-image-hands': 'nano-banana-2-edit',
            'seed-reimagine-image-two-people': 'flux-2-edit',
          }
        : {
            'seed-reimagine-shop-sign': 'gpt-image-2',
            'seed-reimagine-hands': 'gpt-image-2',
            'seed-reimagine-two-people': 'flux-2-dev',
          },
    );

    assert.equal((await listFeatured(null)).length, 6 + (remakes?.runs.filter((r) => r.ok).length ?? 0));
    // Seed renders are not spend.
    assert.equal((await budget()).spentUsd, 0);
    // And they are not in anyone's own gallery.
    const mine = await call(creationsRoute.GET, request('/api/creations', { cookies: locked() }));
    assert.equal(mine.json.creations.length, 0);
  });
});
