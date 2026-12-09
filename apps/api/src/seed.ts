// Loads the 2026-12-04 comparison into the app on first start: the Dream images, both Singular
// renders per prompt as Lab runs, and a Reimagine pair per prompt (Dream's image next to the
// model the router picks). On later starts it only brings Auto's pick up to date with the routing
// policy. seed/reimagine.json adds the Dream images remade from the image itself on fal; such a
// remake replaces the pair on show only where it was checked by eye and came out better.
// Fixed ids make it safe to run on every start.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from './db';
import { creations, images, labRuns, reimaginings, type CreationMeta } from './db/schema';
import { readBytes, readJsonFile } from './files';
import { prepareImage, saveImage } from './images';
import { EDIT_MODELS, IMAGE_MODELS, SINGULAR_IMAGE_PRICES, anyModel, type EditModelId, type ImageModelId, type Tier } from '@dream-study/contract/models';
import { getPreset, PRESETS, type Preset } from '@dream-study/contract/presets';
import { reimagineEditPrompt } from './prompts';
import { decide, ruleSignals } from './router';

/**
 * The models the 2026-12-04 comparison ran on, by tier. The app moved to newer models on
 * 2026-12-09, so Auto's pick is matched to these lanes by its tier, not by its id.
 */
const SEED_LANES = { fast: 'flux-2-dev', best: 'gpt-image-2' } as const satisfies Record<Tier, ImageModelId & keyof typeof SINGULAR_IMAGE_PRICES>;

/** The tier of a model the router picked (fast when unknown). */
const tierOf = (model: string): Tier => anyModel(model)?.tier === 'best' ? 'best' : 'fast';

/** Auto's pick for a seed comparison, as the lane of the same tier. */
function seedPick(prompt: string) {
  const pick = decide(ruleSignals(prompt), 'rules');
  return { ...pick, model: SEED_LANES[tierOf(pick.model)] };
}

type Manifest = {
  runs: Array<{
    preset: string;
    at: string;
    flux: { file: string; ms: number };
    gpt: { file: string; ms: number };
    note: string;
  }>;
};

type ReimagineManifest = {
  /** Changes when the remakes or the checks change; a new version replaces the loaded pairs. */
  version?: string;
  /** What the critic listed for each Dream image, by preset id. */
  critiques?: Record<string, { fixes: string[]; watermark: 'app' | 'other' | null }>;
  /**
   * What was seen comparing each remake with the Dream image, by preset id: the remake that came
   * out better, if any, and a line on what each model did.
   */
  checked?: Record<string, { better: EditModelId | null; notes?: Partial<Record<EditModelId, string>> }>;
  runs: Array<{ preset: string; model: EditModelId; at: string; ok: boolean; ms?: number; file?: string; prompt?: string }>;
};

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

export const seed = Effect.fn('seed')(function* (root: string = process.cwd()) {
  const comparison = yield* seedComparison(root);
  const remakes = yield* seedImageReimaginings(root);
  return { loaded: comparison || remakes };
});

const seedComparison = Effect.fn('seedComparison')(function* (root: string) {
  const [done] = yield* query((db) => db.select({ id: labRuns.id }).from(labRuns).where(eq(labRuns.id, 'seed-lab-two-people')));
  if (done) {
    // Loaded on an earlier start: only Auto's pick can have changed, with the routing policy.
    for (const preset of PRESETS) yield* updateComparisonPick(preset);
    return false;
  }

  const manifest = yield* readJsonFile<Manifest>(path.join(root, 'seed', 'manifest.json'));
  for (const run of manifest.runs) {
    const preset = getPreset(run.preset);
    if (!preset) continue;
    const at = new Date(run.at);

    const dreamBytes = yield* readBytes(path.join(root, 'seed', 'dream', `${preset.id}.jpg`));
    yield* saveImage(yield* prepareImage(dreamBytes), preset.dream.imageId);

    const pick = seedPick(preset.prompt);
    const labId = `seed-lab-${preset.id}`;
    const laneIds: Record<string, string> = { [SEED_LANES.fast]: `seed-flux-${preset.id}`, [SEED_LANES.best]: `seed-gpt-${preset.id}` };

    for (const [modelId, lane] of [[SEED_LANES.fast, run.flux], [SEED_LANES.best, run.gpt]] as const) {
      const model = IMAGE_MODELS[modelId];
      const prepared = yield* prepareImage(yield* readBytes(path.join(root, 'seed', lane.file)));
      const imageId = yield* saveImage(prepared, `seed-img-${modelId}-${preset.id}`);
      yield* query((db) => db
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
          // Rendered through Singular, at its prices then.
          provider: 'singular',
          routeSource: 'seed',
          routeReason: modelId === pick.model ? `Auto picks this model: ${lowerFirst(pick.reason)}` : 'Rendered for comparison on 2026-12-04',
          status: 'done',
          estimateUsd: SINGULAR_IMAGE_PRICES[modelId],
          costUsd: SINGULAR_IMAGE_PRICES[modelId],
          renderMs: lane.ms,
          imageId,
          width: prepared.width,
          height: prepared.height,
          featured: true,
          meta: { size: '1024x1024', seedNote: 'From the 2026-12-04 comparison run' },
          createdAt: new Date(at.getTime() + (modelId === SEED_LANES.fast ? 1000 : 2000)),
          startedAt: at,
          finishedAt: new Date(at.getTime() + lane.ms),
        })
        .onConflictDoNothing());
    }

    yield* query((db) => db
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
      .onConflictDoNothing());

    // The lab run goes last: its id is what marks the seed as loaded.
    yield* query((db) => db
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
      .onConflictDoNothing());
  }
  return true;
});

/** Auto's pick for a loaded comparison, under the routing policy this code has. */
const updateComparisonPick = Effect.fn('updateComparisonPick')(function* (preset: Preset) {
  const pick = seedPick(preset.prompt);
  const laneIds: Record<string, string> = { [SEED_LANES.fast]: `seed-flux-${preset.id}`, [SEED_LANES.best]: `seed-gpt-${preset.id}` };
  yield* query((db) => db
    .update(labRuns)
    .set({ autoPick: { model: pick.model, reason: pick.reason, source: 'rules' } })
    .where(eq(labRuns.id, `seed-lab-${preset.id}`)));
  for (const [modelId, id] of Object.entries(laneIds)) {
    yield* query((db) => db
      .update(creations)
      .set({ routeReason: modelId === pick.model ? `Auto picks this model: ${lowerFirst(pick.reason)}` : 'Rendered for comparison on 2026-12-04' })
      .where(eq(creations.id, id)));
  }
  yield* query((db) => db.update(reimaginings).set({ creationId: laneIds[pick.model] }).where(eq(reimaginings.id, `seed-reimagine-${preset.id}`)));
});

/**
 * The Dream images remade from the image itself on fal (scripts/reimagine-seeds.ts), both edit
 * models per image. A remake replaces the pair rendered from the prompt alone only where it was
 * checked by eye and came out better than the Dream image: asked for fixes, the edit models often
 * hand the image back nearly unchanged, or fix one thing and break another. When the manifest's
 * version changes, the remakes loaded earlier are replaced under the same ids, so album links to
 * them keep working.
 */
const seedImageReimaginings = Effect.fn('seedImageReimaginings')(function* (root: string) {
  const file = path.join(root, 'seed', 'reimagine.json');
  if (!existsSync(file)) return false;
  const manifest = yield* readJsonFile<ReimagineManifest>(file);
  const version = manifest.version ?? 'v1';
  const presets = PRESETS.filter((p) => manifest.runs.some((r) => r.preset === p.id && r.ok && r.file && r.model in EDIT_MODELS));
  if (presets.length === 0) return false;

  const pairIds = presets.map((p) => `seed-reimagine-image-${p.id}`);
  const pairs = yield* query((db) => db.select({ creationId: reimaginings.creationId }).from(reimaginings).where(inArray(reimaginings.id, pairIds)));
  if (pairs.length === pairIds.length) {
    const made = yield* query((db) => db
      .select({ meta: creations.meta })
      .from(creations)
      .where(inArray(creations.id, pairs.map((p) => p.creationId))));
    if (made.length === pairs.length && made.every((m) => m.meta?.seedVersion === version)) return false;
  }

  for (const preset of presets) {
    const runs = manifest.runs.filter((r) => r.preset === preset.id && r.ok && r.file && r.model in EDIT_MODELS);
    const pairId = `seed-reimagine-image-${preset.id}`;
    // The remakes ran on the edit models of 2026-12-04: Auto's pick is the remake of the same tier.
    const routed = decide(ruleSignals(preset.prompt), 'rules', 'edit');
    const pick = { ...routed, model: runs.find((r) => EDIT_MODELS[r.model].tier === tierOf(routed.model))?.model ?? routed.model };
    const critique = manifest.critiques?.[preset.id] ?? null;
    const check = manifest.checked?.[preset.id];
    const better = check?.better && runs.some((r) => r.model === check.better) ? check.better : null;
    const chosen = runs.find((r) => r.model === (better ?? pick.model)) ?? runs[0];
    const showcase = better !== null;

    // Clear an earlier version of this preset's remakes (seed rows only).
    const editIds = Object.keys(EDIT_MODELS) as EditModelId[];
    yield* query((db) => db.delete(reimaginings).where(eq(reimaginings.id, pairId)));
    yield* query((db) => db.delete(creations).where(inArray(creations.id, editIds.map((m) => `seed-${m}-${preset.id}`))));
    yield* query((db) => db.delete(images).where(inArray(images.id, editIds.map((m) => `seed-img-${m}-${preset.id}`))));

    for (const run of runs) {
      const model = EDIT_MODELS[run.model];
      const at = new Date(run.at);
      const prepared = yield* prepareImage(yield* readBytes(path.join(root, 'seed', run.file!)));
      const imageId = yield* saveImage(prepared, `seed-img-${run.model}-${preset.id}`);
      const seen = check?.notes?.[run.model];
      const meta: CreationMeta = {
        seedNote: `Remade from the Dream image on ${run.at.slice(0, 10)}${seen ? `. ${seen.replace(/\.$/, '')}` : ''}`,
        seedVersion: version,
        ...(critique ? { fixes: critique.fixes, ...(critique.watermark ? { watermark: critique.watermark } : {}) } : {}),
      };
      yield* query((db) => db
        .insert(creations)
        .values({
          id: `seed-${run.model}-${preset.id}`,
          kind: 'seed',
          groupId: pairId,
          prompt: preset.prompt,
          styleId: 'none',
          finalPrompt: run.prompt ?? reimagineEditPrompt(preset.prompt, critique),
          aspect: '1:1',
          requested: model.tier,
          provider: 'fal',
          sourceImageId: preset.dream.imageId,
          model: run.model,
          routeSource: 'seed',
          routeReason:
            run.model === pick.model
              ? `Auto picks this model: ${lowerFirst(pick.reason)}`
              : run.model === better
                ? `On show because it came out better than ${EDIT_MODELS[pick.model as EditModelId]?.label ?? pick.model}`
                : `Made for comparison on ${run.at.slice(0, 10)}`,
          status: 'done',
          estimateUsd: model.pricePerImageUsd,
          costUsd: model.pricePerImageUsd,
          renderMs: run.ms ?? null,
          imageId,
          width: prepared.width,
          height: prepared.height,
          featured: showcase,
          meta,
          createdAt: at,
          startedAt: at,
          finishedAt: new Date(at.getTime() + (run.ms ?? 0)),
        })
        .onConflictDoNothing());
    }

    yield* query((db) => db
      .insert(reimaginings)
      .values({
        id: pairId,
        originalImageId: preset.dream.imageId,
        originalPrompt: preset.prompt,
        originalSource: 'dream',
        originalNote: `Saved from the Dream app on ${preset.dream.capturedAt} (V4 Models, ${preset.dream.style}, 1:1, Enhance off)`,
        creationId: `seed-${chosen.model}-${preset.id}`,
        featured: showcase,
        createdAt: new Date(chosen.at),
      })
      .onConflictDoNothing());
    // The pair made from the prompt alone stays in the database, on show only when this one is not.
    yield* query((db) => db.update(reimaginings).set({ featured: !showcase }).where(eq(reimaginings.id, `seed-reimagine-${preset.id}`)));
  }
  return true;
});
