import { eq } from 'drizzle-orm';
import { Cause, Clock, Effect } from 'effect';
import { aspectRatio, isAspect, planSize, type AspectId } from '@dream-study/contract/aspect';
import { type Db, query } from './db';
import { creations, type Creation, type CreationMeta, type Reference, type ToolMeta } from './db/schema';
import { critiqueImage } from './critic';
import { type DbError, isModelError } from './errors';
import { Fal } from './fal';
import { CUTOUT_MAX_PIXELS, editSourceUri, loadImageBytes, prepareImage, previewUri, saveImage, slimUpscale, toolSourceUri } from './images';
import { segmentCalls, type Region } from '@dream-study/contract/marks';
import { applyStyle } from '@dream-study/contract/styles';
import {
  editModel,
  IMAGE_MODELS,
  imageModel,
  maskModel,
  MAX_REFERENCES,
  referencedPriceUsd,
  SEGMENT_MODEL,
  TOOL_MODEL,
  TOOL_MODELS,
  UPSCALE_MAX_PIXELS,
  type ImageModelId,
} from '@dream-study/contract/models';
import { maskEditPrompt, promptForModel, referencedPrompt, reimagineEditPrompt } from './prompts';
import { keepsSubject } from './references';
import { editMarkedArea } from './regions';
import { reviewCreation } from './review';
import { routePrompt, type RouteResult } from './router';
import { blockedMessage } from './safety';
import { annotate, logReport } from './tracing';

/**
 * Takes a creation in `routing` state through safety, model choice and the render, all on fal.
 * Lab lanes arrive with their model already set and skip routing. Creations with a source
 * photo are edits; those with reference images are new pictures drawn from them; the rest render
 * from the prompt alone. However it ends, its span and one log line say how (reportCreation), so
 * a bad image can be read back from the trace. A finished image is then checked in the same trace.
 */
export const runCreation = Effect.fn('runCreation')(function* (id: string) {
  yield* annotate({ 'creation.id': id });
  yield* renderCreation(id).pipe(Effect.ensuring(reportCreation(id)));
  // The finished image is checked against what was asked for, unless the chat agent checks it (review.ts).
  yield* reviewCreation(id);
});

const renderCreation = Effect.fnUntraced(function* (id: string) {
  const [c] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
  if (!c || c.status !== 'routing') return;
  if (c.meta?.tool && c.sourceImageId) return yield* runTool(c, c.meta.tool);
  if (c.sourceImageId) return yield* runEdit(c);
  const refs = yield* loadReferences(c);
  if (refs.length > 0) return yield* runReferenced(c, refs);

  let modelId: ImageModelId;
  // References that are all gone (a pin's image deleted meanwhile) leave a render from the prompt alone.
  let meta: CreationMeta = { ...(c.meta ?? {}), refs: undefined };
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
  // Now that the model is known, the prompt is shaped for it (promptForModel). A prompt written
  // for this creation by hand (a seed, a remake) is left as it is.
  const finalPrompt = c.finalPrompt === applyStyle(c.prompt, c.styleId) ? promptForModel(modelId, c.prompt, c.styleId, c.meta?.palette) : c.finalPrompt;
  yield* query((db) =>
    db
      .update(creations)
      .set({ status: 'running', model: modelId, finalPrompt, estimateUsd: model.pricePerImageUsd, startedAt: new Date(), meta: { ...meta, size: plan.size, queued: true } })
      .where(eq(creations.id, id)),
  );

  const fal = yield* Fal;
  const onStart = yield* startedAtFal(id, { ...meta, size: plan.size });
  yield* Effect.gen(function* () {
    const out = yield* fal.generateImage({ model: modelId, prompt: finalPrompt, width: plan.width, height: plan.height, onStart });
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
          meta: { ...meta, size: plan.size, queuedMs: out.queuedMs, ...(prepared.croppedFrom ? { croppedFrom: prepared.croppedFrom } : {}) },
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
        meta: { ...meta, queued: true },
      })
      .where(eq(creations.id, c.id)),
  );

  const fal = yield* Fal;
  const onStart = yield* startedAtFal(c.id, meta);
  yield* Effect.gen(function* () {
    const out = yield* fal.editImage({ model: model.id, prompt: finalPrompt, imageUri, aspect, onStart });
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
          meta: { ...meta, queuedMs: out.queuedMs, ...(prepared.croppedFrom ? { croppedFrom: prepared.croppedFrom } : {}) },
        })
        .where(eq(creations.id, c.id)),
    );
  }).pipe(recordFailure(c, model.pricePerImageUsd, meta));
});

/**
 * A tool on a finished image (startTool in actions.ts): no router and no prompt, since the image was
 * checked when it was made. A photo the visitor sent was not, so the classifier looks at it first, as
 * it does before an edit. The result keeps its own shape and format, so nothing is cropped: an
 * upscale is twice the size (a JPEG), a cut-out a PNG with a transparent background.
 */
const runTool = Effect.fn('runTool')(function* (c: Creation, tool: ToolMeta) {
  const model = TOOL_MODELS[TOOL_MODEL[tool.kind]];
  yield* annotate({ 'tool.kind': tool.kind, 'tool.of': tool.of, 'tool.from': `${tool.fromWidth}x${tool.fromHeight}`, 'tool.keep': tool.keep });
  const source = yield* loadImageBytes(c.sourceImageId!);
  if (!source) return yield* markFailed(c, 'The image to work on is missing.');
  if (tool.screen) {
    const preview = yield* previewUri(source);
    // The message the photo came with is the change asked for (startTool keeps it as the prompt).
    const route = yield* routePrompt(c.prompt, 'auto', { creationId: c.id, mode: 'edit', image: preview });
    if (route.blocked) return yield* markBlocked(c, route);
  }
  // The price was worked out from the image's size when the tool was asked for (toolPriceUsd).
  const priceUsd = c.estimateUsd;
  const meta: CreationMeta = { ...(c.meta ?? {}) };
  yield* query((db) =>
    db
      .update(creations)
      .set({ status: 'running', model: model.id, startedAt: new Date(), meta: { ...meta, queued: true } })
      .where(eq(creations.id, c.id)),
  );

  const fal = yield* Fal;
  const onStart = yield* startedAtFal(c.id, meta);
  yield* Effect.gen(function* () {
    const imageUri = yield* toolSourceUri(source, tool.kind === 'upscale' ? UPSCALE_MAX_PIXELS : CUTOUT_MAX_PIXELS);
    const out = yield* fal.tool({ tool: tool.kind, imageUri, keep: tool.keep ?? null, onStart });
    const bytes = tool.kind === 'upscale' ? yield* slimUpscale(out.bytes) : out.bytes;
    const prepared = yield* prepareImage(bytes, null);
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
          costUsd: priceUsd,
          finishedAt: new Date(),
          meta: { ...meta, queuedMs: out.queuedMs },
        })
        .where(eq(creations.id, c.id)),
    );
    yield* annotate({ 'tool.size': `${prepared.width}x${prepared.height}`, 'tool.mime': prepared.mime, 'tool.bytes': prepared.bytes.length });
  }).pipe(recordFailure(c, priceUsd, meta));
});

type LoadedReference = Reference & { uri: string };

/**
 * The reference images of a creation that are still stored, ready to send: each at most a
 * megapixel, as fal resizes and bills it. One that is gone or can't be read is left out.
 */
const loadReferences = (c: Creation) =>
  Effect.forEach((c.meta?.refs ?? []).slice(0, MAX_REFERENCES), (ref) =>
    Effect.gen(function* () {
      const bytes = yield* loadImageBytes(ref.imageId);
      if (!bytes) return [];
      const uri = yield* editSourceUri(bytes).pipe(Effect.orElseSucceed(() => null));
      return uri ? [{ ...ref, uri } satisfies LoadedReference] : [];
    }),
  ).pipe(Effect.map((list) => list.flat()));

/** A new image whose safety check never answered: not made, and nothing charged. */
export const UNCHECKED_REFERENCED = "The safety check didn't answer, so this image wasn't made. Nothing was charged. Send it again in a moment.";

/**
 * A new image drawn from reference images: the prompt is routed on the edit models (words the image
 * must show, fiddly objects and groups go to Nano Banana 3), with the first reference shown to the
 * classifier as the safety check. The prompt opens with what each reference is for (referencedPrompt)
 * and the images go in that order, so "image 1" is the first sent. The price counts each one
 * (referencedPriceUsd), and what is stored is what was sent.
 */
const runReferenced = Effect.fn('runReferenced')(function* (c: Creation, refs: LoadedReference[]) {
  // The classifier sees the reference the picture keeps something of, else the first.
  const shown = refs.find((r) => keepsSubject(r.role)) ?? refs[0];
  const bytes = yield* loadImageBytes(shown.imageId);
  const preview = bytes ? yield* previewUri(bytes).pipe(Effect.orElseSucceed(() => undefined)) : undefined;
  const route = yield* routePrompt(c.prompt, c.requested, { creationId: c.id, mode: 'reference', image: preview });
  if (route.blocked) return yield* (route.unchecked ? markFailed(c, UNCHECKED_REFERENCED) : markBlocked(c, route));
  const model = editModel(route.model);
  if (!model) return yield* markFailed(c, `The router picked a model this path can't run (${route.model}).`);

  const aspect: AspectId = isAspect(c.aspect) ? c.aspect : '1:1';
  // A prompt written for this creation by hand (not the visitor's words with their style) is kept as it is.
  const written = c.finalPrompt === applyStyle(c.prompt, c.styleId) ? null : c.finalPrompt;
  const finalPrompt = referencedPrompt(model.id, { prompt: c.prompt, styleId: c.styleId, palette: c.meta?.palette, written }, refs);
  const priceUsd = referencedPriceUsd(model.id, refs.length);
  const meta: CreationMeta = { ...(c.meta ?? {}), signals: route.signals, refs: refs.map(({ uri: _uri, ...r }) => r) };
  yield* annotate({ 'creation.refs': meta.refs });
  yield* query((db) =>
    db
      .update(creations)
      .set({
        status: 'running',
        model: model.id,
        finalPrompt,
        routeSource: route.source,
        routeReason: route.reason,
        estimateUsd: priceUsd,
        startedAt: new Date(),
        meta: { ...meta, queued: true },
      })
      .where(eq(creations.id, c.id)),
  );

  const fal = yield* Fal;
  const onStart = yield* startedAtFal(c.id, meta);
  yield* Effect.gen(function* () {
    const out = yield* fal.editImage({ model: model.id, prompt: finalPrompt, imageUri: refs[0].uri, moreUris: refs.slice(1).map((r) => r.uri), aspect, onStart });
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
          costUsd: priceUsd,
          finishedAt: new Date(),
          meta: { ...meta, queuedMs: out.queuedMs, ...(prepared.croppedFrom ? { croppedFrom: prepared.croppedFrom } : {}) },
        })
        .where(eq(creations.id, c.id)),
    );
  }).pipe(recordFailure(c, priceUsd, meta));
});

/**
 * An edit of a marked area (regions.ts). The router picks the mask model from the prompt and a
 * small copy of the image; an edit that only removes what is marked goes to FLUX Erase, with no prompt. A point that is about the thing under it goes to SAM 3 first, to pick
 * that thing out; when that fails, a circle around the point stands in. Only the marked area of
 * the answer is kept, so the rest of the image stays as it was (one JPEG re-encode aside).
 */
const runMarkedEdit = Effect.fn('runMarkedEdit')(function* (c: Creation, region: Region) {
  const source = yield* loadImageBytes(c.sourceImageId!);
  if (!source) return yield* markFailed(c, 'The image to edit is missing.');
  const preview = yield* previewUri(source);
  const route = yield* routePrompt(c.prompt, c.requested, { creationId: c.id, mode: 'mask', image: preview, words: region.words, erase: region.erase });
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

  // SAM 3 calls already made, counted even if the edit after them fails.
  const spent = { usd: 0 };
  yield* Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const edited = yield* editMarkedArea({ source, region, model: model.id, prompt: finalPrompt, spent });
    if (!edited) return yield* markFailed(c, 'The marks cover nothing on this image.');
    const { crop, segmented, fallbacks } = edited;
    const prepared = yield* prepareImage(edited.image, null);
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
  }).pipe(recordFailure(c, model.pricePerImageUsd, meta, spent), Effect.annotateLogs('creation', c.id));
});

/**
 * How a creation ended, on the current span and in one log line with the trace id: what was asked,
 * the route and its reason, the prompt the model got, the model, time, cost, and the error if any.
 * Never fails: a report that can't be read leaves the render as it was.
 */
const reportCreation = (id: string) =>
  Effect.gen(function* () {
    const [c] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
    if (!c) return;
    yield* annotate({
      'creation.kind': c.kind,
      'creation.status': c.status,
      'creation.visitor_id': c.visitorId,
      'creation.group_id': c.groupId,
      'creation.prompt': c.prompt,
      'creation.style_id': c.styleId,
      'creation.aspect': c.aspect,
      'creation.requested': c.requested,
      'creation.source_image_id': c.sourceImageId,
      'creation.model': c.model,
      'creation.route_source': c.routeSource,
      'creation.route_reason': c.routeReason,
      'creation.final_prompt': c.finalPrompt,
      'creation.image_id': c.imageId,
      'creation.cost_usd': c.costUsd,
      'creation.render_ms': c.renderMs,
      'creation.error': c.error,
      'creation.meta': c.meta,
    });
    yield* logReport(`render ${id} ${c.status}`, c.status === 'failed', [
      c.model ?? 'no model',
      c.renderMs != null ? `${(c.renderMs / 1000).toFixed(1)} s` : 'no render',
      `$${c.costUsd.toFixed(3)}`,
      c.error,
    ]);
  }).pipe(Effect.ignore);

/**
 * What runs when fal starts on a render: the creation stops saying it waits for the model. It
 * carries the database with it, since fal's client has none, and never fails the render.
 */
const startedAtFal = (id: string, meta: CreationMeta) =>
  Effect.map(Effect.context<Db>(), (ctx) =>
    query((db) => db.update(creations).set({ meta: { ...meta, queued: false } }).where(eq(creations.id, id))).pipe(Effect.ignore, Effect.provideContext(ctx)),
  );

/** An edit the safety check never answered for: not made, and nothing charged, so it can be sent again. */
export const UNCHECKED_EDIT = "The safety check didn't answer, so this edit wasn't made. Nothing was charged. Send it again in a moment.";

const markBlocked = (c: Creation, route: Extract<RouteResult, { blocked: true }>) =>
  route.unchecked
    ? markFailed(c, UNCHECKED_EDIT)
    : query((db) =>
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
