import { eq } from 'drizzle-orm';
import { aspectRatio, isAspect, planSize } from './aspect';
import { getDb } from './db';
import { creations, type CreationMeta } from './db/schema';
import { prepareImage, saveImage } from './images';
import { IMAGE_MODELS, imageModel, type ImageModelId } from './models';
import { routePrompt } from './router';
import { blockedMessage } from './safety';
import { generateImage, SingularError, type GeneratedImage } from './singular';

const SIZE_ERROR = /size|dimension|width|height|resolution|aspect/i;

/**
 * Takes a creation in `routing` state through safety, model choice and the render.
 * Lab lanes arrive with their model already set and skip routing.
 */
export async function runCreation(id: string): Promise<void> {
  const db = await getDb();
  const [c] = await db.select().from(creations).where(eq(creations.id, id));
  if (!c || c.status !== 'routing') return;

  let modelId: ImageModelId;
  let meta: CreationMeta = { ...(c.meta ?? {}) };
  if (c.kind === 'lab' && imageModel(c.model)) {
    modelId = c.model as ImageModelId;
  } else {
    const route = await routePrompt(c.prompt, c.requested, { creationId: c.id });
    if (route.blocked) {
      await db
        .update(creations)
        .set({ status: 'blocked', error: blockedMessage(route.reason), routeSource: route.source, costUsd: 0, finishedAt: new Date() })
        .where(eq(creations.id, id));
      return;
    }
    modelId = route.model;
    meta = { ...meta, signals: route.signals };
    await db
      .update(creations)
      .set({ model: route.model, routeSource: route.source, routeReason: route.reason })
      .where(eq(creations.id, id));
  }

  const model = IMAGE_MODELS[modelId];
  const aspect = isAspect(c.aspect) ? c.aspect : '1:1';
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
    const se = err instanceof SingularError ? err : null;
    if (!se) console.error(`[render ${id}]`, err);
    await db
      .update(creations)
      .set({
        status: se?.code === 'moderation' ? 'blocked' : 'failed',
        error: se ? se.message : 'Something went wrong while saving the image.',
        costUsd: se?.maybeBilled ? model.pricePerImageUsd : 0,
        finishedAt: new Date(),
        meta: { ...meta, size: plan.size, ...(se ? { errorStatus: se.status, errorDetail: se.detail.slice(0, 300) } : {}) },
      })
      .where(eq(creations.id, id));
  }
}
