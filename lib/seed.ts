// Loads the 2026-12-04 comparison into the app on first start: the Dream images, both Singular
// renders per prompt as Lab runs, and a Reimagine pair per prompt (Dream's image next to the
// model the router picks). Fixed ids make it safe to run on every start.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb } from './db';
import { creations, labRuns, reimaginings } from './db/schema';
import { prepareImage, saveImage } from './images';
import { BEST_MODEL, FAST_MODEL, IMAGE_MODELS, type ImageModelId } from './models';
import { getPreset } from './presets';
import { decide, ruleSignals } from './router';

type Manifest = {
  runs: Array<{
    preset: string;
    at: string;
    flux: { file: string; ms: number };
    gpt: { file: string; ms: number };
    note: string;
  }>;
};

export async function seed(root = process.cwd()): Promise<{ loaded: boolean }> {
  const db = await getDb();
  const [done] = await db.select({ id: labRuns.id }).from(labRuns).where(eq(labRuns.id, 'seed-lab-two-people'));
  if (done) return { loaded: false };

  const manifest: Manifest = JSON.parse(await readFile(path.join(root, 'seed', 'manifest.json'), 'utf8'));
  for (const run of manifest.runs) {
    const preset = getPreset(run.preset);
    if (!preset) continue;
    const at = new Date(run.at);

    const dreamBytes = await readFile(path.join(root, 'compare', 'dream', `${preset.id}.jpg`));
    await saveImage(await prepareImage(dreamBytes), preset.dream.imageId);

    const pick = decide(ruleSignals(preset.prompt), 'rules');
    const labId = `seed-lab-${preset.id}`;
    const laneIds: Record<ImageModelId, string> = { [FAST_MODEL]: `seed-flux-${preset.id}`, [BEST_MODEL]: `seed-gpt-${preset.id}` } as Record<ImageModelId, string>;

    for (const [modelId, lane] of [[FAST_MODEL, run.flux], [BEST_MODEL, run.gpt]] as const) {
      const model = IMAGE_MODELS[modelId];
      const prepared = await prepareImage(await readFile(path.join(root, 'seed', lane.file)));
      const imageId = await saveImage(prepared, `seed-img-${modelId}-${preset.id}`);
      await db
        .insert(creations)
        .values({
          id: laneIds[modelId],
          kind: 'seed',
          groupId: labId,
          prompt: preset.prompt,
          styleId: 'none',
          finalPrompt: preset.prompt,
          aspect: '1:1',
          requested: model.tier,
          model: modelId,
          routeSource: 'seed',
          routeReason: modelId === pick.model ? `Auto picks this model: ${pick.reason.charAt(0).toLowerCase()}${pick.reason.slice(1)}` : 'Rendered for comparison on 2026-12-04',
          status: 'done',
          estimateUsd: model.pricePerImageUsd,
          costUsd: model.pricePerImageUsd,
          renderMs: lane.ms,
          imageId,
          width: prepared.width,
          height: prepared.height,
          featured: true,
          meta: { size: '1024x1024', seedNote: 'From the 2026-12-04 comparison run' },
          createdAt: new Date(at.getTime() + (modelId === FAST_MODEL ? 1000 : 2000)),
          startedAt: at,
          finishedAt: new Date(at.getTime() + lane.ms),
        })
        .onConflictDoNothing();
    }

    await db
      .insert(reimaginings)
      .values({
        id: `seed-reimagine-${preset.id}`,
        originalImageId: preset.dream.imageId,
        originalPrompt: preset.prompt,
        originalSource: 'dream',
        originalNote: `Saved from the Dream app on ${preset.dream.capturedAt} (V4 Models, ${preset.dream.style}, 1:1, Enhance off)`,
        creationId: laneIds[pick.model],
        featured: true,
        createdAt: at,
      })
      .onConflictDoNothing();

    // The lab run goes last: its id is what marks the seed as loaded.
    await db
      .insert(labRuns)
      .values({
        id: labId,
        prompt: preset.prompt,
        presetId: preset.id,
        autoPick: { model: pick.model, reason: pick.reason, source: 'rules' },
        note: run.note,
        featured: true,
        createdAt: at,
      })
      .onConflictDoNothing();
  }
  return { loaded: true };
}
