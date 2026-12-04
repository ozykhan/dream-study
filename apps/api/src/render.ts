import { eq } from 'drizzle-orm';
import { Cause, Effect } from 'effect';
import { aspectRatio, isAspect, planSize, type AspectId } from '@dream-study/contract/aspect';
import { type Db, query } from './db';
import { creations, type Creation, type CreationMeta } from './db/schema';
import { critiqueImage } from './critic';
import { type DbError, isModelError } from './errors';
import { Fal } from './fal';
import { editSourceUri, loadImageBytes, prepareImage, previewUri, saveImage } from './images';
import { editModel, IMAGE_MODELS, imageModel, type ImageModelId } from '@dream-study/contract/models';
import { reimagineEditPrompt } from './prompts';
import { routePrompt, type RouteResult } from './router';
import { blockedMessage } from './safety';
import { Singular } from './singular';

const SIZE_ERROR = /size|dimension|width|height|resolution|aspect/i;

/**
 * Takes a creation in `routing` state through safety, model choice and the render.
 * Lab lanes arrive with their model already set and skip routing. Creations with a source
 * photo are edits on fal; the rest render from the prompt on Singular.
 */
export const runCreation = Effect.fn('runCreation')(function* (id: string) {
  const [c] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
  if (!c || c.status !== 'routing') return;
  if (c.sourceImageId) return yield* runEdit(c);

  let modelId: ImageModelId;
  let meta: CreationMeta = { ...(c.meta ?? {}) };
  if (c.kind === 'lab' && imageModel(c.model)) {
    modelId = c.model as ImageModelId;
  } else {
    const route = yield* routePrompt(c.prompt, c.requested, { creationId: c.id });
    if (route.blocked) return yield* markBlocked(c, route);
    const routed = imageModel(route.model);
    if (!routed) return yield* markFailed(c, `The router picked a model this path can't run (${route.model}).`);
    modelId = routed.id;
    meta = { ...meta, signals: route.signals };
    yield* query((db) =>
      db.update(creations).set({ model: route.model, routeSource: route.source, routeReason: route.reason }).where(eq(creations.id, id)),
    );
  }

  const model = IMAGE_MODELS[modelId];
  const aspect: AspectId = isAspect(c.aspect) ? c.aspect : '1:1';
  const plan = planSize(model, aspect);
  yield* query((db) =>
    db
      .update(creations)
      .set({ status: 'running', model: modelId, estimateUsd: model.pricePerImageUsd, startedAt: new Date(), meta: { ...meta, size: plan.size } })
      .where(eq(creations.id, id)),
  );

  const singular = yield* Singular;
  let sizeFallback = false;
  yield* Effect.gen(function* () {
    const out = yield* singular.generateImage({ model: modelId, prompt: c.finalPrompt, size: plan.size }).pipe(
      // If Singular turns down a non-square size, render square and crop.
      Effect.catchIf(
        (err) => err.code === 'bad_request' && plan.size !== '1024x1024' && SIZE_ERROR.test(err.detail),
        () => {
          sizeFallback = true;
          return singular.generateImage({ model: modelId, prompt: c.finalPrompt, size: '1024x1024' });
        },
      ),
    );
    const prepared = yield* prepareImage(out.bytes, aspectRatio(aspect));
    const imageId = yield* saveImage(prepared);
    yield* query((db) =>
      db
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
        .where(eq(creations.id, id)),
    );
  }).pipe(recordFailure(c, model.pricePerImageUsd, { ...meta, size: plan.size }));
});

/**
 * A photo edit: the router sees the prompt and a small copy of the photo, then fal edits it.
 * A Reimagine remake also has the critic list what the old image got wrong, in parallel with
 * the router, and the edit prompt names those fixes.
 */
const runEdit = Effect.fn('runEdit')(function* (c: Creation) {
  const source = yield* loadImageBytes(c.sourceImageId!);
  if (!source) return yield* markFailed(c, 'The photo to edit is missing.');
  const [imageUri, preview] = yield* Effect.all([editSourceUri(source), previewUri(source)], { concurrency: 'unbounded' });

  const remake = c.kind === 'reimagine';
  const [route, critique] = yield* Effect.all(
    [
      routePrompt(c.prompt, c.requested, { creationId: c.id, mode: 'edit', image: preview }),
      remake
        ? critiqueImage(imageUri, c.prompt, c.id).pipe(
            // The remake still goes ahead, asking for fixes in general terms.
            Effect.catch((err) => Effect.logWarning(`critic ${c.id}`, String(err.message).slice(0, 400)).pipe(Effect.as(null))),
          )
        : Effect.succeed(null),
    ],
    { concurrency: 'unbounded' },
  );
  if (route.blocked) return yield* markBlocked(c, route);
  const model = editModel(route.model);
  if (!model) return yield* markFailed(c, `The router picked a model this path can't run (${route.model}).`);

  const aspect: AspectId = isAspect(c.aspect) ? c.aspect : '1:1';
  const finalPrompt = remake ? reimagineEditPrompt(c.prompt, critique) : c.finalPrompt;
  const meta: CreationMeta = {
    ...(c.meta ?? {}),
    signals: route.signals,
    ...(remake ? { fixes: critique?.fixes ?? null, ...(critique?.watermark ? { watermark: critique.watermark } : {}) } : {}),
  };
  yield* query((db) =>
    db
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
      .where(eq(creations.id, c.id)),
  );

  const fal = yield* Fal;
  yield* Effect.gen(function* () {
    const out = yield* fal.editImage({ model: model.id, prompt: finalPrompt, imageUri, aspect });
    const prepared = yield* prepareImage(out.bytes, aspectRatio(aspect));
    const imageId = yield* saveImage(prepared);
    yield* query((db) =>
      db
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
        .where(eq(creations.id, c.id)),
    );
  }).pipe(recordFailure(c, model.pricePerImageUsd, meta));
});

const markBlocked = (c: Creation, route: Extract<RouteResult, { blocked: true }>) =>
  query((db) =>
    db
      .update(creations)
      .set({ status: 'blocked', error: blockedMessage(route.reason), routeSource: route.source, costUsd: 0, finishedAt: new Date() })
      .where(eq(creations.id, c.id)),
  ).pipe(Effect.asVoid);

const markFailed = (c: Creation, message: string) =>
  query((db) => db.update(creations).set({ status: 'failed', error: message, costUsd: 0, finishedAt: new Date() }).where(eq(creations.id, c.id))).pipe(
    Effect.asVoid,
  );

/**
 * Whatever stops a render once it is running (a provider error, or anything that broke while
 * saving) is written to the creation instead of failing the job. Maybe-billed failures keep
 * their cost. An interruption (the server stopping) is left to sweepStaleRenders.
 */
const recordFailure =
  (c: Creation, priceUsd: number, meta: CreationMeta) =>
  <A, E, R>(render: Effect.Effect<A, E, R>) =>
    render.pipe(
      Effect.asVoid,
      Effect.catchCause((cause): Effect.Effect<void, E | DbError, Db> => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause);
        const err = Cause.squash(cause);
        const me = isModelError(err) ? err : null;
        return Effect.gen(function* () {
          if (!me) yield* Effect.logError(`render ${c.id}`, cause);
          yield* query((db) =>
            db
              .update(creations)
              .set({
                status: me?.code === 'moderation' ? 'blocked' : 'failed',
                error: me ? me.message : 'Something went wrong while saving the image.',
                costUsd: me?.billed ? priceUsd : 0,
                finishedAt: new Date(),
                meta: { ...meta, ...(me ? { errorStatus: me.status, errorDetail: me.detail.slice(0, 300) } : {}) },
              })
              .where(eq(creations.id, c.id)),
          );
        });
      }),
    );
