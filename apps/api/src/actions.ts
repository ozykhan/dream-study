import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { closestAspect, isAspect, type AspectId } from '@dream-study/contract/aspect';
import { checkLimits, type Spend } from './budget';
import { AppConfig } from './config';
import { query } from './db';
import { creations, labRuns, reimaginings, type Creation, type CreationKind, type CreationMeta, type ModelChoice, type Reference, type ToolMeta } from './db/schema';
import { refuse } from './errors';
import { Jobs } from './jobs';
import type { Lang } from './lang';
import {
  BEST_EDIT_MODEL,
  BEST_MASK_MODEL,
  BEST_MODEL,
  EDIT_MODELS,
  FAST_EDIT_MODEL,
  FAST_MASK_MODEL,
  FAST_MODEL,
  IMAGE_MODELS,
  MASK_MODELS,
  MAX_REFERENCES,
  referencedPriceUsd,
  SEGMENT_MODEL,
  cleanKeep,
  TOOL_MODEL,
  TOOL_MODELS,
  toolPriceUsd,
  toolRefusal,
  type ImageTool,
} from '@dream-study/contract/models';
import { segmentCalls, type Region } from '@dream-study/contract/marks';
import { getPreset } from '@dream-study/contract/presets';
import { reimagineEditPrompt, type PaletteColour } from './prompts';
import { runCreation } from './render';
import { pendingCheck, saveFixedBy } from './review';
import { routePrompt } from './router';
import { blockedMessage, checkPromptRules } from './safety';
import { annotate } from './tracing';
import { applyStyle } from '@dream-study/contract/styles';

export type Who = { visitorId: string; ip: string | null };

/**
 * The classifier call that every render makes through Singular, rounded up: at most about $0.0006
 * (a 512 px photo and up to 1,000 tokens out on Haiku 5.5), and an edit can ask twice.
 */
export const ROUTE_ESTIMATE_USD = 0.0015;

/** A marked edit: how many points it may send to SAM 3 to pick out the thing under them. */
export type Marked = { segments: number };

/**
 * Worst-case image cost: auto is counted at the dearer model until it has picked. A marked edit
 * is counted on the mask models, plus a SAM 3 call for each point it may pick out. A new image
 * drawn from `refs` reference images runs on the edit models (referencedPriceUsd): FLUX.2 [dev]
 * edit billed each reference as a megapixel in; FLUX 3.1 Fast edit and Nano Banana 3 are flat.
 */
export function estimateFor(choice: ModelChoice, edit = false, marked: Marked | null = null, refs = 0): number {
  if (edit && marked) return MASK_MODELS[choice === 'fast' ? FAST_MASK_MODEL : BEST_MASK_MODEL].pricePerImageUsd + marked.segments * SEGMENT_MODEL.pricePerCallUsd;
  if (edit) return EDIT_MODELS[choice === 'fast' ? FAST_EDIT_MODEL : BEST_EDIT_MODEL].pricePerImageUsd;
  if (refs > 0) {
    const fast = referencedPriceUsd(FAST_EDIT_MODEL, refs);
    const best = referencedPriceUsd(BEST_EDIT_MODEL, refs);
    return choice === 'fast' ? fast : choice === 'best' ? best : Math.max(fast, best);
  }
  return IMAGE_MODELS[choice === 'fast' ? FAST_MODEL : BEST_MODEL].pricePerImageUsd;
}

/** What one render can cost, per provider: the image on fal, and the classifier call on Singular. */
export function spendFor(choice: ModelChoice, edit: boolean, marked: Marked | null = null, refs = 0): Spend {
  return { fal: estimateFor(choice, edit, marked, refs), singular: ROUTE_ESTIMATE_USD };
}

/** fal is set up. Every image needs it, from a prompt or from a photo. */
export const photosEnabled = AppConfig.pipe(
  Effect.orDie,
  Effect.map((c) => c.falApiKey !== ''),
);

/** The refusal when fal has no key, so nothing can be made. */
export const imagesOff = (photo: boolean) =>
  refuse(501, 'not_offered', photo ? 'Photo input is off on this server.' : 'Making images is off on this server: it has no fal key.');

/** Refuses a prompt the word rules block, before anything is spent. */
export const checkPrompt = (prompt: string) => {
  const rules = checkPromptRules(prompt);
  return rules.blocked ? Effect.fail(refuse(422, 'blocked', blockedMessage(rules.reason))) : Effect.void;
};

/** Starts a render in the background. Whatever goes wrong is written to the creation. */
export const startRender = (id: string) =>
  Effect.gen(function* () {
    const jobs = yield* Jobs;
    yield* jobs.start(
      `render ${id}`,
      runCreation(id).pipe(
        Effect.catchCause((cause) =>
          Effect.logError(`render ${id}`, cause).pipe(
            Effect.andThen(
              query((db) =>
                db
                  .update(creations)
                  .set({ status: 'failed', error: 'Something went wrong on the server.', costUsd: 0, finishedAt: new Date() })
                  .where(and(eq(creations.id, id), inArray(creations.status, ['routing', 'running']))),
              ),
            ),
          ),
        ),
        Effect.asVoid,
      ),
    );
  });

type CreateInput = {
  prompt: string;
  styleId: string;
  aspect: AspectId;
  choice: ModelChoice;
  kind?: CreationKind;
  groupId?: string | null;
  /** A stored photo to edit instead of rendering from the prompt alone. */
  sourceImageId?: string | null;
  /** What the model gets, when it differs from the prompt with its style. */
  finalPrompt?: string;
  /** An edit of a marked area of the source: only that area changes. */
  region?: Region | null;
  /** The visitor's language, for the reason line under the image. */
  lang?: Lang;
  /** The colours of the thread's moodboard, kept with the creation for models that read hex codes. */
  palette?: PaletteColour[] | null;
  /**
   * Stored images a new image is drawn from (never an edit), in the order the model gets them: the
   * first MAX_REFERENCES go with the prompt, and each is counted in the estimate.
   */
  refs?: readonly Reference[] | null;
  /**
   * Who checks the image once it is made: the critic in the render's job (review.ts), or the chat
   * agent in the loop of the message that made it, which hands it back to the critic if it can't.
   */
  checkedBy?: 'agent' | 'critic';
  /** A fix of what the check of another creation found: that creation's id. */
  fixOf?: string;
};

/** Checks, then queues one render. The router and the render run in the background. Returns the creation's id. */
export const createCreation = Effect.fn('createCreation')(function* (input: CreateInput, who: Who) {
  yield* checkPrompt(input.prompt);
  const edit = !!input.sourceImageId;
  if (!(yield* photosEnabled)) return yield* imagesOff(edit);
  const region = edit ? (input.region ?? null) : null;
  const marked = region ? { segments: segmentCalls(region) } : null;
  // Only a new image is drawn from references: an edit changes the image it is given, and nothing else goes with it.
  const refs = edit ? [] : (input.refs ?? []).slice(0, MAX_REFERENCES).map((r) => ({ imageId: r.imageId, role: r.role, ...(r.label ? { label: r.label } : {}) }));
  const estimateUsd = estimateFor(input.choice, edit, marked, refs.length);
  yield* checkLimits({ visitorId: who.visitorId, ip: who.ip, spend: spendFor(input.choice, edit, marked, refs.length), images: 1 });

  // Only a new image takes the board's colours as codes: an edit keeps the colours of what it edits.
  const palette = !edit && input.palette && input.palette.length > 0 ? input.palette.slice(0, 8) : null;
  const meta: CreationMeta = {
    ...(region ? { region } : {}),
    ...(input.lang === 'tr' ? { lang: 'tr' as const } : {}),
    ...(palette ? { palette } : {}),
    ...(refs.length > 0 ? { refs } : {}),
    check: pendingCheck(input.checkedBy ?? 'critic'),
    ...(input.fixOf ? { fixOf: input.fixOf } : {}),
  };
  const id = randomUUID();
  yield* query((db) =>
    db.insert(creations).values({
      id,
      visitorId: who.visitorId,
      ip: who.ip,
      kind: input.kind ?? 'create',
      groupId: input.groupId ?? null,
      prompt: input.prompt.trim(),
      styleId: input.styleId,
      finalPrompt: input.finalPrompt ?? applyStyle(input.prompt, input.styleId),
      aspect: input.aspect,
      requested: input.choice,
      provider: 'fal',
      sourceImageId: input.sourceImageId ?? null,
      status: 'routing',
      estimateUsd,
      meta,
    }),
  );
  yield* startRender(id);
  return id;
});

/**
 * Fixes what the check of a finished image found: an edit of it with the check's fix, routed like any
 * edit and held to the same limits. The image then links to its fix, and asking again returns that
 * fix instead of making another. Returns the fix's id.
 */
export const fixFlaw = Effect.fn('fixFlaw')(function* (id: string, who: Who) {
  const [c] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
  if (!c || c.visitorId !== who.visitorId) return yield* refuse(404, 'not_found', 'No such creation.');
  const check = c.meta?.check;
  if (check?.fixedBy) {
    const [made] = yield* query((db) => db.select({ id: creations.id }).from(creations).where(eq(creations.id, check.fixedBy!)));
    if (made) return made.id;
  }
  if (c.status !== 'done' || !c.imageId || check?.state !== 'flawed' || !check.fix) return yield* refuse(409, 'invalid', 'There is nothing to fix on this image.');
  yield* annotate({ 'creation.id': id, 'fix.flaw': check.flaw, 'fix.prompt': check.fix });
  const fixId = yield* createCreation(
    {
      prompt: check.fix,
      styleId: 'none',
      aspect: isAspect(c.aspect) ? c.aspect : '1:1',
      choice: 'auto',
      sourceImageId: c.imageId,
      lang: c.meta?.lang === 'tr' ? 'tr' : 'en',
      fixOf: c.id,
    },
    who,
  );
  yield* saveFixedBy(c.id, fixId);
  return fixId;
});

/** Why the app chose the tool's model, as the line under the image says it. lang.ts has it in Turkish. */
export function toolReason(tool: ImageTool, keep?: string | null): string {
  if (tool === 'upscale') return `Upscale 2x: ${TOOL_MODELS[TOOL_MODEL.upscale].label} doubles the size and sharpens the detail, with no prompt`;
  const label = TOOL_MODELS[TOOL_MODEL.cutout].label;
  return keep ? `Cut out: ${label} keeps “${keep}” on a transparent background` : `Cut out: ${label} keeps the main subject on a transparent background, with no prompt`;
}

/** What a tool works on: one of the visitor's finished images, or a photo they sent (with the message it came with). */
export type ToolSource =
  | { creation: Creation }
  | { photo: { imageId: string; width: number; height: number; text: string } };

/** A tool creation of this image still being made or done, keeping the same thing, so a second tap starts no second one. */
const madeByTool = (of: string, tool: ImageTool, visitorId: string, keep: string | null) =>
  query((db) =>
    db
      .select({ id: creations.id })
      .from(creations)
      .where(
        and(
          eq(creations.visitorId, visitorId),
          inArray(creations.status, ['routing', 'running', 'done']),
          sql`${creations.meta}->'tool'->>'of' = ${of}`,
          sql`${creations.meta}->'tool'->>'kind' = ${tool}`,
          keep ? sql`${creations.meta}->'tool'->>'keep' = ${keep}` : sql`${creations.meta}->'tool'->>'keep' is null`,
        ),
      )
      .orderBy(desc(creations.createdAt))
      .limit(1),
  ).pipe(Effect.map(([row]) => row?.id ?? null));

/**
 * Starts a tool on an image: Upscale 2x or Cut out, on fal, with no prompt and no router. It is
 * priced from the image's size (toolPriceUsd) and held to the fal caps and the image limits before
 * anything is spent, like any render. A photo the visitor sent is screened by the classifier first
 * (runTool), so that is counted too. An image the tool already made, or is making, from the same
 * creation is returned instead of a new one. Returns the new creation's id.
 */
export const startTool = Effect.fn('startTool')(function* (input: { tool: ImageTool; source: ToolSource; lang?: Lang; keep?: string | null }, who: Who) {
  // Only a cut-out keeps a named thing; Upscale takes no words.
  const keep = input.tool === 'cutout' ? cleanKeep(input.keep) : null;
  if (!(yield* photosEnabled)) return yield* imagesOff(false);
  const made = 'creation' in input.source ? input.source.creation : null;
  const photo = 'photo' in input.source ? input.source.photo : null;
  if (made && (made.visitorId !== who.visitorId)) return yield* refuse(404, 'not_found', 'No such image.');
  if (made && (made.status === 'routing' || made.status === 'running')) return yield* refuse(409, 'busy', 'Wait for the image to finish first.');
  const imageId = made ? made.imageId : photo!.imageId;
  const size = made ? (made.width && made.height ? { width: made.width, height: made.height } : null) : { width: photo!.width, height: photo!.height };
  if (!imageId || !size || (made && made.status !== 'done')) return yield* refuse(409, 'invalid', 'That image has nothing to work on. Pick one that finished.');
  const refusal = toolRefusal(input.tool, size, made?.meta?.tool?.kind === 'cutout');
  if (refusal) return yield* refuse(409, 'invalid', refusal);
  if (made) {
    const already = yield* madeByTool(made.id, input.tool, who.visitorId, keep);
    if (already) return already;
  }

  const priceUsd = toolPriceUsd(input.tool, size.width, size.height);
  // A photo goes past the classifier first, which is the safety check.
  const screen = !!photo;
  yield* checkLimits({ visitorId: who.visitorId, ip: who.ip, spend: { fal: priceUsd, ...(screen ? { singular: ROUTE_ESTIMATE_USD } : {}) }, images: 1 });
  const tool: ToolMeta = { kind: input.tool, of: made?.id ?? null, fromWidth: size.width, fromHeight: size.height, ...(screen ? { screen: true } : {}), ...(keep ? { keep } : {}) };
  const id = randomUUID();
  yield* annotate({ 'tool.kind': input.tool, 'tool.of': tool.of, 'tool.price_usd': priceUsd, 'creation.id': id });
  yield* query((db) =>
    db.insert(creations).values({
      id,
      visitorId: who.visitorId,
      ip: who.ip,
      kind: 'create',
      // What the image shows, for the gallery and the agent: the prompt it was made from, or the message a photo came with.
      prompt: made ? made.prompt : photo!.text.trim() || 'A photo',
      styleId: made?.styleId ?? 'none',
      // No prompt goes to a tool.
      finalPrompt: '',
      aspect: made && isAspect(made.aspect) ? made.aspect : closestAspect(size.width, size.height),
      requested: 'auto',
      model: TOOL_MODEL[input.tool],
      provider: 'fal',
      routeSource: 'user',
      routeReason: toolReason(input.tool, keep),
      sourceImageId: imageId,
      status: 'routing',
      estimateUsd: priceUsd,
      meta: { tool, ...(input.lang === 'tr' || made?.meta?.lang === 'tr' ? { lang: 'tr' as const } : {}) },
    }),
  );
  yield* startRender(id);
  return id;
});

/** A tool on one of the visitor's creations, by its id (POST /api/creations/:id/upscale and /cutout). */
export const toolOn = Effect.fn('toolOn')(function* (id: string, tool: ImageTool, who: Who) {
  const [c] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
  if (!c || c.visitorId !== who.visitorId) return yield* refuse(404, 'not_found', 'No such creation.');
  return yield* startTool({ tool, source: { creation: c } }, who);
});

/**
 * The Lab: one prompt on both models at once, plus what auto would have picked.
 * Both lanes are always rendered, so the router result is only shown, not used. Returns the run's id.
 */
export const createLabRun = Effect.fn('createLabRun')(function* (
  input: { prompt: string; presetId: string | null; aspect: AspectId; styleId: string },
  who: Who,
) {
  yield* checkPrompt(input.prompt);
  if (!(yield* photosEnabled)) return yield* imagesOff(false);
  const fast = IMAGE_MODELS[FAST_MODEL];
  const best = IMAGE_MODELS[BEST_MODEL];
  const estimateUsd = fast.pricePerImageUsd + best.pricePerImageUsd;
  yield* checkLimits({ visitorId: who.visitorId, ip: who.ip, spend: { fal: estimateUsd, singular: ROUTE_ESTIMATE_USD }, images: 2 });

  const route = yield* routePrompt(input.prompt, 'auto');
  if (route.blocked) return yield* refuse(422, 'blocked', blockedMessage(route.reason));

  const runId = randomUUID();
  const preset = getPreset(input.presetId);
  yield* query((db) =>
    db.insert(labRuns).values({
      id: runId,
      visitorId: who.visitorId,
      prompt: input.prompt.trim(),
      presetId: preset && preset.prompt === input.prompt.trim() ? preset.id : null,
      autoPick: { model: route.model, reason: route.reason, source: route.source },
    }),
  );
  const ids: string[] = [];
  for (const m of [fast, best]) {
    const id = randomUUID();
    ids.push(id);
    yield* query((db) =>
      db.insert(creations).values({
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
        provider: 'fal',
        routeSource: 'lab',
        routeReason: 'Lab renders every prompt on both models',
        status: 'routing',
        estimateUsd: m.pricePerImageUsd,
        meta: { check: pendingCheck('critic') },
      }),
    );
  }
  yield* Effect.forEach(ids, startRender, { discard: true });
  return runId;
});

/** Reimagine: an old image and its prompt, made again with today's routed model. The old image itself goes to the edit model. */
export const createReimagining = Effect.fn('createReimagining')(function* (
  input: { originalImageId: string; prompt: string; note: string | null; aspect: AspectId },
  who: Who,
) {
  const creationId = yield* createCreation(
    {
      prompt: input.prompt,
      styleId: 'none',
      aspect: input.aspect,
      choice: 'auto',
      kind: 'reimagine',
      sourceImageId: input.originalImageId,
      finalPrompt: reimagineEditPrompt(input.prompt),
    },
    who,
  );
  const id = randomUUID();
  yield* query((db) =>
    db.insert(reimaginings).values({
      id,
      visitorId: who.visitorId,
      originalImageId: input.originalImageId,
      originalPrompt: input.prompt.trim(),
      originalSource: 'upload',
      originalNote: input.note,
      creationId,
    }),
  );
  yield* query((db) => db.update(creations).set({ groupId: id }).where(eq(creations.id, creationId)));
  return { id, creationId };
});
