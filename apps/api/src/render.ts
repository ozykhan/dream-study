import { eq } from 'drizzle-orm';
import { Cause, Clock, Effect } from 'effect';
import { aspectRatio, isAspect, planSize, type AspectId } from '@dream-study/contract/aspect';
import { type Db, query } from './db';
import { creations, type Creation, type CreationMeta } from './db/schema';
import { critiqueImage } from './critic';
import { type DbError, isModelError } from './errors';
import { Fal } from './fal';
import { editSource, editSourceUri, loadImageBytes, prepareImage, previewUri, saveImage } from './images';
import { OBJECT_RADIUS, segmentCalls, type PointMark, type Region } from '@dream-study/contract/marks';
import { editModel, IMAGE_MODELS, imageModel, maskModel, SEGMENT_MODEL, type ImageModelId } from '@dream-study/contract/models';
import { maskEditPrompt, reimagineEditPrompt } from './prompts';
import { cutRegion, growMask, imageSize, maskBounds, objectMask, paintMarks, pasteBack, planCrop, pointRadius, unionMasks, type Mask } from './regions';
import { routePrompt, type RouteResult } from './router';
import { blockedMessage } from './safety';

/**
 * Takes a creation in `routing` state through safety, model choice and the render, all on fal.
 * Lab lanes arrive with their model already set and skip routing. Creations with a source
 * photo are edits; the rest render from the prompt.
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

  const fal = yield* Fal;
  yield* Effect.gen(function* () {
    const out = yield* fal.generateImage({ model: modelId, prompt: c.finalPrompt, width: plan.width, height: plan.height });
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
          meta: { ...meta, size: plan.size, ...(prepared.croppedFrom ? { croppedFrom: prepared.croppedFrom } : {}) },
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
  if (c.meta?.region) return yield* runMarkedEdit(c, c.meta.region);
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

/** How much the mask grows for the model, and how soft the pasted edge is, as shares of the short side. */
const GROW = 0.02;
const FEATHER = 0.006;

/**
 * An edit of a marked area (regions.ts). The router picks the mask model from the prompt and a
 * small copy of the image. A point that is about the thing under it goes to SAM 3 first, to pick
 * that thing out; when that fails, a circle around the point stands in. Only the marked area of
 * the answer is kept, so the rest of the image stays as it was (one JPEG re-encode aside).
 */
const runMarkedEdit = Effect.fn('runMarkedEdit')(function* (c: Creation, region: Region) {
  const source = yield* loadImageBytes(c.sourceImageId!);
  if (!source) return yield* markFailed(c, 'The image to edit is missing.');
  const preview = yield* previewUri(source);
  const route = yield* routePrompt(c.prompt, c.requested, { creationId: c.id, mode: 'mask', image: preview });
  if (route.blocked) return yield* markBlocked(c, route);
  const model = maskModel(route.model);
  if (!model) return yield* markFailed(c, `The router picked a model this path can't run (${route.model}).`);

  const segments = segmentCalls(region);
  const finalPrompt = maskEditPrompt(model.id, c.prompt);
  const meta: CreationMeta = { ...(c.meta ?? {}), signals: route.signals };
  yield* query((db) =>
    db
      .update(creations)
      .set({
        status: 'running',
        model: model.id,
        finalPrompt,
        routeSource: route.source,
        routeReason: route.reason,
        estimateUsd: model.pricePerImageUsd + segments * SEGMENT_MODEL.pricePerCallUsd,
        startedAt: new Date(),
        meta,
      })
      .where(eq(creations.id, c.id)),
  );

  const fal = yield* Fal;
  // SAM 3 calls already made, counted even if the edit after them fails.
  const spent = { usd: 0 };
  yield* Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const { width, height } = yield* imageSize(source);
    const short = Math.min(width, height);
    const points = region.marks.filter((m): m is PointMark => m.tool === 'point');
    const drawn = segments > 0 ? region.marks.filter((m) => m.tool !== 'point') : region.marks;
    let mask: Mask = yield* paintMarks(drawn, width, height, pointRadius(region.area));
    let segmented = 0;
    let fallbacks = 0;
    if (segments > 0) {
      const sent = yield* editSource(source);
      for (const p of points) {
        const picked = yield* fal.segment({ imageUri: sent.uri, x: p.at[0] * sent.width, y: p.at[1] * sent.height, object: region.object ?? '' }).pipe(
          Effect.tap(() => Effect.sync(() => (spent.usd += SEGMENT_MODEL.pricePerCallUsd))),
          Effect.flatMap((out) => objectMask(out.bytes, p.at, width, height)),
          Effect.catch((err) =>
            Effect.gen(function* () {
              if (isModelError(err) && err.billed) spent.usd += SEGMENT_MODEL.pricePerCallUsd;
              yield* Effect.logWarning(`segment ${c.id}`, String(err.message).slice(0, 300));
              return null;
            }),
          ),
        );
        if (picked) segmented++;
        else fallbacks++;
        mask = unionMasks(mask, picked ?? (yield* paintMarks([p], width, height, OBJECT_RADIUS)));
      }
    }

    const grown = yield* growMask(mask, GROW * short);
    const bounds = maskBounds(grown);
    if (!bounds) return yield* markFailed(c, 'The marks cover nothing on this image.');
    const crop = planCrop(bounds, width, height);
    const cut = yield* cutRegion(source, grown, crop);
    const out = yield* fal.maskEdit({ model: model.id, prompt: finalPrompt, imageUri: cut.imageUri, maskUri: cut.maskUri, width: crop.outW, height: crop.outH });
    const pasted = yield* pasteBack(source, out.bytes, grown, crop, FEATHER * short);
    const prepared = yield* prepareImage(pasted, null);
    const imageId = yield* saveImage(prepared);
    const renderMs = (yield* Clock.currentTimeMillis) - started;
    const regionInfo = { crop: `${crop.width}x${crop.height} at ${crop.left},${crop.top}, sent at ${crop.outW}x${crop.outH}`, segmented, fallbacks, segmentUsd: spent.usd };
    yield* query((db) =>
      db
        .update(creations)
        .set({
          status: 'done',
          imageId,
          width: prepared.width,
          height: prepared.height,
          renderMs,
          costUsd: model.pricePerImageUsd + spent.usd,
          finishedAt: new Date(),
          meta: { ...meta, regionInfo },
        })
        .where(eq(creations.id, c.id)),
    );
  }).pipe(recordFailure(c, model.pricePerImageUsd, meta, spent));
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
  (c: Creation, priceUsd: number, meta: CreationMeta, spent: { usd: number } = { usd: 0 }) =>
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
                costUsd: (me?.billed ? priceUsd : 0) + spent.usd,
                finishedAt: new Date(),
                meta: { ...meta, ...(me ? { errorStatus: me.status, errorDetail: me.detail.slice(0, 300) } : {}) },
              })
              .where(eq(creations.id, c.id)),
          );
        });
      }),
    );
