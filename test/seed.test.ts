import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import * as creationsRoute from '@/app/api/creations/route';
import * as labRoute from '@/app/api/lab/route';
import * as reimagineRoute from '@/app/api/reimagine/route';
import { budget } from '@/lib/budget';
import { seed } from '@/lib/seed';
import { eq } from 'drizzle-orm';
import { runApp } from '@/lib/runtime';
import { creations } from '@/lib/db/schema';
import { startup, sweepStaleRendersSometimes } from '@/lib/startup';
import { listFeatured } from '@/lib/queries';
import { call, getDb, locked, request, setupApp } from './helpers/app';

let app: Awaited<ReturnType<typeof setupApp>>;
before(async () => {
  app = await setupApp();
});
after(() => app.close());

describe('seed data from the 2026-12-04 run', () => {
  it('loads once, and everyone can see it', async () => {
    await runApp(startup);
    assert.deepEqual(await runApp(seed()), { loaded: false });

    const lab = await call(labRoute.GET, request('/api/lab', { cookies: locked() }));
    assert.equal(lab.json.runs.length, 3);
    const shop = lab.json.runs.find((r: { presetId: string }) => r.presetId === 'shop-sign');
    // Text alone stays on the fast model since the 2026-12-04 evals.
    assert.equal(shop.autoPick.model, 'flux-2-dev');
    assert.deepEqual(shop.lanes.map((l: { renderMs: number }) => l.renderMs), [13964, 43337]);
    assert.match(shop.dream.url, /seed-dream-shop-sign/);

    // With seed/reimagine.json in the repo, an image whose remake was checked and came out better
    // shows that remake; the others keep the pair rendered from the prompt alone.
    type Remakes = {
      checked?: Record<string, { better: string | null }>;
      runs: Array<{ preset: string; model: string; ok: boolean }>;
    };
    const remakes: Remakes | null = existsSync('seed/reimagine.json') ? JSON.parse(readFileSync('seed/reimagine.json', 'utf8')) : null;
    const better = (id: string) => {
      const m = remakes?.checked?.[id]?.better;
      return m && remakes!.runs.some((r) => r.preset === id && r.ok && r.model === m) ? m : null;
    };
    const remade = (id: string) => better(id) !== null;
    const fromPrompt: Record<string, string> = { 'shop-sign': 'flux-2-dev', hands: 'gpt-image-2', 'two-people': 'flux-2-dev' };
    const re = await call(reimagineRoute.GET, request('/api/reimagine', { cookies: locked() }));
    const picks = Object.fromEntries(re.json.reimaginings.map((r: { id: string; after: { model: { id: string } } }) => [r.id, r.after.model.id]));
    assert.deepEqual(
      picks,
      Object.fromEntries(
        ['shop-sign', 'hands', 'two-people'].map((id) => (remade(id) ? [`seed-reimagine-image-${id}`, better(id)] : [`seed-reimagine-${id}`, fromPrompt[id]])),
      ),
    );
    const shownRemakes = remakes?.runs.filter((r) => r.ok && remade(r.preset)).length ?? 0;
    assert.equal((await runApp(listFeatured(null))).length, 6 + shownRemakes);
    // Seed renders are not spend.
    assert.equal((await runApp(budget())).spentUsd, 0);
    // And they are not in anyone's own gallery.
    const mine = await call(creationsRoute.GET, request('/api/creations', { cookies: locked() }));
    assert.equal(mine.json.creations.length, 0);
  });
});

describe('renders cut off by a stop', () => {
  it('fail only once they are older than any function can run, so other instances keep theirs', async () => {
    const db = await getDb();
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);
    const row = (id: string, createdAt: Date) => ({ id, prompt: 'A kite', finalPrompt: 'A kite', status: 'running' as const, createdAt });
    await db.insert(creations).values([row('cut-off', minutesAgo(7)), row('still-running', minutesAgo(1))]);
    const status = async (id: string) => (await db.select({ s: creations.status }).from(creations).where(eq(creations.id, id)))[0].s;

    await runApp(startup);
    assert.equal(await status('cut-off'), 'failed');
    assert.equal(await status('still-running'), 'running');

    // The polled routes sweep at most once a minute; six minutes on, this one is cut off too.
    await runApp(sweepStaleRendersSometimes(new Date(Date.now() + 10_000)));
    assert.equal(await status('still-running'), 'running');
    await runApp(sweepStaleRendersSometimes(new Date(Date.now() + 6 * 60_000)));
    assert.equal(await status('still-running'), 'failed');
    await db.delete(creations).where(eq(creations.id, 'cut-off'));
    await db.delete(creations).where(eq(creations.id, 'still-running'));
  });
});
