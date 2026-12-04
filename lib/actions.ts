import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { checkLimits } from './budget';
import { getDb } from './db';
import { creations, labRuns, reimaginings, type CreationKind, type ModelChoice } from './db/schema';
import { startJob } from './jobs';
import { BEST_MODEL, FAST_MODEL, IMAGE_MODELS } from './models';
import { getPreset } from './presets';
import { runCreation } from './render';
import { routePrompt } from './router';
import { blockedMessage, checkPromptRules } from './safety';
import { applyStyle } from './styles';
import type { AspectId } from './aspect';

export type Who = { visitorId: string; ip: string | null };
export type ActionError = { ok: false; status: number; error: string; message: string };

export function estimateFor(choice: ModelChoice): number {
  if (choice === 'fast') return IMAGE_MODELS[FAST_MODEL].pricePerImageUsd;
  return IMAGE_MODELS[BEST_MODEL].pricePerImageUsd; // auto is counted at the dearer model until it has picked
}

export function startRender(id: string): void {
  startJob(`render ${id}`, async () => {
    try {
      await runCreation(id);
    } catch (err) {
      console.error(`[render ${id}]`, err);
      const db = await getDb();
      await db
        .update(creations)
        .set({ status: 'failed', error: 'Something went wrong on the server.', costUsd: 0, finishedAt: new Date() })
        .where(and(eq(creations.id, id), inArray(creations.status, ['routing', 'running'])));
    }
  });
}

type CreateInput = {
  prompt: string;
  styleId: string;
  aspect: AspectId;
  choice: ModelChoice;
  kind?: CreationKind;
  groupId?: string | null;
};

/** Checks, then queues one render. The router and the render run in the background. */
export async function createCreation(input: CreateInput, who: Who): Promise<{ ok: true; id: string } | ActionError> {
  const rules = checkPromptRules(input.prompt);
  if (rules.blocked) return { ok: false, status: 422, error: 'blocked', message: blockedMessage(rules.reason) };
  const estimateUsd = estimateFor(input.choice);
  const limits = await checkLimits({ visitorId: who.visitorId, ip: who.ip, estimateUsd: estimateUsd + 0.001, images: 1 });
  if (!limits.ok) return limits;

  const db = await getDb();
  const id = randomUUID();
  await db.insert(creations).values({
    id,
    visitorId: who.visitorId,
    ip: who.ip,
    kind: input.kind ?? 'create',
    groupId: input.groupId ?? null,
    prompt: input.prompt.trim(),
    styleId: input.styleId,
    finalPrompt: applyStyle(input.prompt, input.styleId),
    aspect: input.aspect,
    requested: input.choice,
    status: 'routing',
    estimateUsd,
  });
  startRender(id);
  return { ok: true, id };
}

/**
 * The Lab: one prompt on both models at once, plus what auto would have picked.
 * Both lanes are always rendered, so the router result is only shown, not used.
 */
export async function createLabRun(
  input: { prompt: string; presetId: string | null; aspect: AspectId; styleId: string },
  who: Who,
): Promise<{ ok: true; id: string } | ActionError> {
  const rules = checkPromptRules(input.prompt);
  if (rules.blocked) return { ok: false, status: 422, error: 'blocked', message: blockedMessage(rules.reason) };
  const fast = IMAGE_MODELS[FAST_MODEL];
  const best = IMAGE_MODELS[BEST_MODEL];
  const estimateUsd = fast.pricePerImageUsd + best.pricePerImageUsd;
  const limits = await checkLimits({ visitorId: who.visitorId, ip: who.ip, estimateUsd: estimateUsd + 0.001, images: 2 });
  if (!limits.ok) return limits;

  const route = await routePrompt(input.prompt, 'auto');
  if (route.blocked) return { ok: false, status: 422, error: 'blocked', message: blockedMessage(route.reason) };

  const db = await getDb();
  const runId = randomUUID();
  const preset = getPreset(input.presetId);
  await db.insert(labRuns).values({
    id: runId,
    visitorId: who.visitorId,
    prompt: input.prompt.trim(),
    presetId: preset && preset.prompt === input.prompt.trim() ? preset.id : null,
    autoPick: { model: route.model, reason: route.reason, source: route.source },
  });
  const ids: string[] = [];
  for (const m of [fast, best]) {
    const id = randomUUID();
    ids.push(id);
    await db.insert(creations).values({
      id,
      visitorId: who.visitorId,
      ip: who.ip,
      kind: 'lab',
      groupId: runId,
      prompt: input.prompt.trim(),
      styleId: input.styleId,
      finalPrompt: applyStyle(input.prompt, input.styleId),
      aspect: input.aspect,
      requested: m.tier,
      model: m.id,
      routeSource: 'lab',
      routeReason: 'Lab renders every prompt on both models',
      status: 'routing',
      estimateUsd: m.pricePerImageUsd,
    });
  }
  ids.forEach(startRender);
  return { ok: true, id: runId };
}

/** Reimagine: an old image and its prompt, re-rendered with today's routed model. */
export async function createReimagining(
  input: { originalImageId: string; prompt: string; note: string | null; aspect: AspectId },
  who: Who,
): Promise<{ ok: true; id: string; creationId: string } | ActionError> {
  const made = await createCreation({ prompt: input.prompt, styleId: 'none', aspect: input.aspect, choice: 'auto', kind: 'reimagine' }, who);
  if (!made.ok) return made;
  const db = await getDb();
  const id = randomUUID();
  await db.insert(reimaginings).values({
    id,
    visitorId: who.visitorId,
    originalImageId: input.originalImageId,
    originalPrompt: input.prompt.trim(),
    originalSource: 'upload',
    originalNote: input.note,
    creationId: made.id,
  });
  await db.update(creations).set({ groupId: id }).where(eq(creations.id, made.id));
  return { ok: true, id, creationId: made.id };
}
