import { and, eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Api, CurrentVisitor, type PhotoEditForm } from '@dream-study/contract/api';
import { isAspect } from '@dream-study/contract/aspect';
import { checkPrompt, createCreation, fixFlaw, photosEnabled, spendFor, toolOn } from '../actions';
import { budget, checkLimits } from '../budget';
import { query } from '../db';
import { albumItems, creations, images, reimaginings } from '../db/schema';
import { enhancePrompt } from '../enhance';
import { refuse } from '../errors';
import { getCreation, listFeatured, listMine } from '../queries';
import { CreateBody, decodeBody } from '../schemas';
import { sweepStaleRendersSometimes } from '../startup';
import { readUpload, storeUpload } from '../uploads';
import { canSee, creationView } from '../views';
import { appHandlers } from './answer';
import { knownVisitorId, limitOf, whoAsking } from './visitor';

const noSuchCreation = () => refuse(404, 'not_found', 'No such creation.');

/** A form field, with an empty one counted as missing. */
const field = (v: string | undefined) => (v === undefined || v === '' ? undefined : v);

export const CreationsHandlers = HttpApiBuilder.group(Api, 'creations', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('mine', ({ query: q }) =>
        knownVisitorId.pipe(
          Effect.flatMap((visitorId) => (visitorId ? listMine(visitorId, limitOf(q.limit, 60)) : Effect.succeed([]))),
          Effect.map((list) => ({ creations: list })),
          orDie,
        ),
      )
      .handle('featured', ({ query: q }) =>
        knownVisitorId.pipe(
          Effect.flatMap((visitorId) => listFeatured(visitorId, limitOf(q.limit, 24))),
          Effect.map((list) => ({ creations: list })),
          orDie,
        ),
      )
      .handle('get', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const visitorId = yield* knownVisitorId;
            yield* sweepStaleRendersSometimes();
            const c = yield* getCreation(params.id);
            if (!c || !canSee(c, visitorId)) return yield* noSuchCreation();
            return { creation: yield* creationView(c, visitorId) };
          }),
        ),
      )
      .handle('remove', ({ params: { id } }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const c = yield* getCreation(id);
            if (!c || c.visitorId !== visitor.id || c.featured) return yield* noSuchCreation();
            if (c.status === 'routing' || c.status === 'running') return yield* refuse(409, 'busy', 'Wait for the render to finish first.');
            yield* query((db) => db.delete(albumItems).where(eq(albumItems.creationId, id)));
            yield* query((db) => db.delete(reimaginings).where(and(eq(reimaginings.creationId, id), eq(reimaginings.visitorId, visitor.id))));
            yield* query((db) => db.delete(creations).where(eq(creations.id, id)));
            if (c.imageId) yield* query((db) => db.delete(images).where(eq(images.id, c.imageId!)));
            return { ok: true };
          }),
        ),
      )
      /** JSON renders from a prompt; a multipart form with an `image` edits that photo (through fal). */
      .handle('create', ({ payload, request }) =>
        answer(
          Effect.gen(function* () {
            const who = yield* whoAsking;
            const form = (request.headers['content-type'] ?? '').includes('multipart/form-data') ? (payload as typeof PhotoEditForm.Type) : null;
            const body = form
              ? yield* decodeBody(CreateBody)({ prompt: field(form.prompt) ?? '', styleId: field(form.styleId), aspect: field(form.aspect), model: field(form.model) })
              : (payload as typeof CreateBody.Type);
            let aspect = body.aspect;
  
            let sourceImageId: string | null = null;
            if (form) {
              if (!(yield* photosEnabled)) return yield* refuse(501, 'not_offered', 'Photo input is off on this server.');
              yield* checkPrompt(body.prompt);
              yield* checkLimits({ ...who, spend: spendFor(body.model, true), images: 1 });
              const stored = yield* storeUpload(yield* readUpload(form.image), 'photo');
              sourceImageId = stored.imageId;
              if (!field(form.aspect)) aspect = stored.aspect;
            }
  
            const id = yield* createCreation({ prompt: body.prompt, styleId: body.styleId, aspect, choice: body.model, sourceImageId }, who);
            const c = yield* getCreation(id);
            return { id, creation: c ? yield* creationView(c, who.visitorId) : null };
          }),
        ),
      )
      .handle('fix', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const who = yield* whoAsking;
            const id = yield* fixFlaw(params.id, who);
            const c = yield* getCreation(id);
            return { id, creation: c ? yield* creationView(c, who.visitorId) : null };
          }),
        ),
      )
      .handle('upscale', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const who = yield* whoAsking;
            const id = yield* toolOn(params.id, 'upscale', who);
            const c = yield* getCreation(id);
            return { id, creation: c ? yield* creationView(c, who.visitorId) : null };
          }),
        ),
      )
      .handle('cutout', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const who = yield* whoAsking;
            const id = yield* toolOn(params.id, 'cutout', who);
            const c = yield* getCreation(id);
            return { id, creation: c ? yield* creationView(c, who.visitorId) : null };
          }),
        ),
      )
      .handle('enhance', ({ payload }) =>
        answer(
          Effect.gen(function* () {
            yield* checkPrompt(payload.prompt);
            if ((yield* budget()).messages.leftUsd < 0.01) return yield* refuse(429, 'budget', "Today's budget for the chat model is used up. It resets at 00:00 UTC.");
            const out = yield* enhancePrompt(payload.prompt, payload.aspect && isAspect(payload.aspect) ? payload.aspect : null).pipe(
              Effect.mapError((err) => refuse(502, 'enhance_failed', err._tag === 'SingularError' ? err.message : 'Enhance is not available right now.')),
            );
            return { prompt: out.prompt };
          }),
        ),
      ),
  ),
);
