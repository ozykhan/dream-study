import { eq } from 'drizzle-orm';
import { aspectRatio, isAspect, planSize, type AspectId } from './aspect';
import { getDb } from './db';
import { creations, type Creation, type CreationMeta } from './db/schema';
import { critiqueImage } from './critic';
import { ModelError } from './errors';
import { editImage } from './fal';
import { editSourceUri, loadImageBytes, prepareImage, previewUri, saveImage } from './images';
import { editModel, IMAGE_MODELS, imageModel, type ImageModelId } from './models';
import { reimagineEditPrompt } from './prompts';
import { routePrompt, type RouteResult } from './router';
import { blockedMessage } from './safety';
import { generateImage, SingularError, type GeneratedImage } from './singular';

const SIZE_ERROR = /size|dimension|width|height|resolution|aspect/i;

/**
 * Takes a creation in `routing` state through safety, model choice and the render.
 * Lab lanes arrive with their model already set and skip routing. Creations with a source
 * photo are edits on fal; the rest render from the prompt on Singular.
 */
export async function runCreation(id: string): Promise<void> {
  const db = await getDb();
  const [c] = await db.select().from(creations).where(eq(creations.id, id));
  if (!c || c.status !== 'routing') return;
  if (c.sourceImageId) return runEdit(c);

  let modelId: ImageModelId;
  let meta: CreationMeta = { ...(c.meta ?? {}) };
  if (c.kind === 'lab' && imageModel(c.model)) {
    modelId = c.model as ImageModelId;
  } else {
    const route = await routePrompt(c.prompt, c.requested, { creationId: c.id });
    if (route.blocked) return markBlocked(c, route);
    const routed = imageModel(route.model);
    if (!routed) return markFailed(c, `The router picked a model this path can't run (${route.model}).`);
    modelId = routed.id;
    meta = { ...meta, signals: route.signals };
    await db
      .update(creations)
      .set({ model: route.model, routeSource: route.source, routeReason: route.reason })
      .where(eq(creations.id, id));
  }

  const model = IMAGE_MODELS[modelId];
  const aspect: AspectId = isAspect(c.aspect) ? c.aspect : '1:1';
  const plan = planSize(model, aspect);
  await db
    .update(creations)
    .set({ status: 'running', model: modelId, estimateUsd: model.pricePerImageUsd, startedAt: new Date(), meta: { ...meta, size: plan.size } })
    .where(eq(creations.id, id));

  try {
    let out: GeneratedImage;
    let sizeFallback = false;
    try {
      out = await generateImage({ model: modelId, prompt: c.finalPrompt, size: plan.size });
    } catch (err) {
      // If Singular turns down a non-square size, render square and crop.
      if (err instanceof SingularError && err.code === 'bad_request' && plan.size !== '1024x1024' && SIZE_ERROR.test(err.detail)) {
        sizeFallback = true;
        out = await generateImage({ model: modelId, prompt: c.finalPrompt, size: '1024x1024' });
      } else {
        throw err;
      }
    }
    const prepared = await prepareImage(out.bytes, aspectRatio(aspect));
    const imageId = await saveImage(prepared);
    await db
      .update(creations)
      .set({
        status: 'done',
        imageId,
        width: prepared.width,
        height: prepared.height,
        renderMs: out.ms,
        costUsd: model.pricePerImageUsd,
        finishedAt: new Date(),
        meta: {
          ...meta,
          size: sizeFallback ? '1024x1024' : plan.size,
          ...(sizeFallback ? { sizeFallback: true } : {}),
          ...(prepared.croppedFrom ? { croppedFrom: prepared.croppedFrom } : {}),
          ...(out.revisedPrompt ? { revisedPrompt: out.revisedPrompt } : {}),
        },
      })
      .where(eq(creations.id, id));
  } catch (err) {
    await markError(c, err, model.pricePerImageUsd, { ...meta, size: plan.size });
  }
}

/**
 * A photo edit: the router sees the prompt and a small copy of the photo, then fal edits it.
 * A Reimagine remake also has the critic list what the old image got wrong, in parallel with
 * the router, and the edit prompt names those fixes.
 */
async function runEdit(c: Creation): Promise<void> {
  const db = await getDb();
  const source = await loadImageBytes(c.sourceImageId!);
  if (!source) return markFailed(c, 'The photo to edit is missing.');
  const [imageUri, preview] = await Promise.all([editSourceUri(source), previewUri(source)]);

  const remake = c.kind === 'reimagine';
  const [route, critique] = await Promise.all([
    routePrompt(c.prompt, c.requested, { creationId: c.id, mode: 'edit', image: preview }),
    remake
      ? critiqueImage(imageUri, c.prompt, c.id).catch((err) => {
          // The remake still goes ahead, asking for fixes in general terms.
          console.warn(`[critic ${c.id}]`, String((err as Error)?.message ?? err).slice(0, 400));
          return null;
        })
      : Promise.resolve(null),
  ]);
  if (route.blocked) return markBlocked(c, route);
  const model = editModel(route.model);
  if (!model) return markFailed(c, `The router picked a model this path can't run (${route.model}).`);

  const aspect: AspectId = isAspect(c.aspect) ? c.aspect : '1:1';
  const finalPrompt = remake ? reimagineEditPrompt(c.prompt, critique) : c.finalPrompt;
  const meta: CreationMeta = {
    ...(c.meta ?? {}),
    signals: route.signals,
    ...(remake ? { fixes: critique?.fixes ?? null, ...(critique?.watermark ? { watermark: critique.watermark } : {}) } : {}),
  };
  await db
    .update(creations)
    .set({
      status: 'running',
      model: model.id,
      finalPrompt,
      routeSource: route.source,
      routeReason: route.reason,
      estimateUsd: model.pricePerImageUsd,
      startedAt: new Date(),
      meta,
    })
    .where(eq(creations.id, c.id));

  try {
    const out = await editImage({ model: model.id, prompt: finalPrompt, imageUri, aspect });
    const prepared = await prepareImage(out.bytes, aspectRatio(aspect));
    const imageId = await saveImage(prepared);
    await db
      .update(creations)
      .set({
        status: 'done',
        imageId,
        width: prepared.width,
        height: prepared.height,
        renderMs: out.ms,
        costUsd: model.pricePerImageUsd,
        finishedAt: new Date(),
        meta: { ...meta, ...(prepared.croppedFrom ? { croppedFrom: prepared.croppedFrom } : {}) },
      })
      .where(eq(creations.id, c.id));
  } catch (err) {
    await markError(c, err, model.pricePerImageUsd, meta);
  }
}

async function markBlocked(c: Creation, route: Extract<RouteResult, { blocked: true }>): Promise<void> {
  const db = await getDb();
  await db
    .update(creations)
    .set({ status: 'blocked', error: blockedMessage(route.reason), routeSource: route.source, costUsd: 0, finishedAt: new Date() })
    .where(eq(creations.id, c.id));
}

async function markFailed(c: Creation, message: string): Promise<void> {
  const db = await getDb();
  await db.update(creations).set({ status: 'failed', error: message, costUsd: 0, finishedAt: new Date() }).where(eq(creations.id, c.id));
}

/** A provider error, or anything else that broke while saving. Maybe-billed failures keep their cost. */
async function markError(c: Creation, err: unknown, priceUsd: number, meta: CreationMeta): Promise<void> {
  const me = err instanceof ModelError ? err : null;
  if (!me) console.error(`[render ${c.id}]`, err);
  const db = await getDb();
  await db
    .update(creations)
    .set({
      status: me?.code === 'moderation' ? 'blocked' : 'failed',
      error: me ? me.message : 'Something went wrong while saving the image.',
      costUsd: me?.maybeBilled ? priceUsd : 0,
      finishedAt: new Date(),
      meta: { ...meta, ...(me ? { errorStatus: me.status, errorDetail: me.detail.slice(0, 300) } : {}) },
    })
    .where(eq(creations.id, c.id));
}
