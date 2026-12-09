import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from './db';
import { creations, type Creation } from './db/schema';
import { imageUrls } from './images';
import { reasonIn } from './lang';
import { referenceNote } from './references';
import { checkView } from './review';
import { anyModel, formatUsd, type AnyModelId } from '@dream-study/contract/models';
import type { CreationView, DarkroomInfo } from '@dream-study/contract/views';
import { getStyle } from '@dream-study/contract/styles';

export type { CreationView };

// Typical render times per model, from the last finished renders on its provider once there are
// enough (renders through Singular until 2026-12-04 don't count for the same model on fal).
const typicalCache = new Map<string, { at: number; value: [number, number] }>();

export const typicalSeconds = Effect.fn('typicalSeconds')(function* (modelId: AnyModelId) {
  const cached = typicalCache.get(modelId);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const rows = yield* query((db) =>
    db
      .select({ ms: creations.renderMs })
      .from(creations)
      .where(
        and(
          eq(creations.model, modelId),
          eq(creations.provider, anyModel(modelId)?.provider ?? 'fal'),
          eq(creations.status, 'done'),
          isNotNull(creations.renderMs),
        ),
      )
      .orderBy(desc(creations.finishedAt))
      .limit(30),
  );
  let value = anyModel(modelId)?.measuredSeconds ?? [10, 60];
  const ms = rows.map((r) => r.ms!).sort((a, b) => a - b);
  if (ms.length >= 6) {
    const lo = ms[Math.floor(ms.length * 0.1)];
    const hi = ms[Math.min(ms.length - 1, Math.ceil(ms.length * 0.9))];
    value = [Math.max(1, Math.round(lo / 1000)), Math.max(1, Math.round(hi / 1000))];
  }
  typicalCache.set(modelId, { at: Date.now(), value });
  return value;
});

/** The characters and brands the classifier named in a creation's prompt (router.ts); empty when it named none. */
function namedIn(signals: Record<string, unknown> | undefined): string[] {
  const named = signals?.named;
  return Array.isArray(named) ? named.filter((n): n is string => typeof n === 'string' && n.length > 0).slice(0, 4) : [];
}

/** A wait at fal this long gets a note on the image. */
const QUEUE_NOTE_MS = 5_000;

export const creationView = Effect.fn('creationView')(function* (c: Creation, visitorId: string | null) {
  const m = anyModel(c.model);
  const urls = imageUrls(c.imageId);
  const style = getStyle(c.styleId);
  const notes: string[] = [];
  if (c.meta?.croppedFrom) notes.push(`Cropped to ${c.aspect} from ${c.meta.croppedFrom}`);
  if (c.meta?.sizeFallback) notes.push(`Singular turned down ${c.aspect}, so it was rendered square and cropped`);
  if (typeof c.meta?.seedNote === 'string') notes.push(c.meta.seedNote);
  const region = c.meta?.region;
  const info = c.meta?.regionInfo;
  if (region) notes.push('Only the marked area was redone; the rest is the original image');
  if (region && info && info.segmented > 0) notes.push(`SAM 3 picked out the ${region.object ?? 'object'} under ${info.segmented === 1 ? 'the point' : `${info.segmented} points`} (${formatUsd(info.segmentUsd)})`);
  if (region && info && info.fallbacks > 0) notes.push(`Could not pick out the ${region.object ?? 'object'}, so a circle around the point was used`);
  const queuedMs = typeof c.meta?.queuedMs === 'number' ? c.meta.queuedMs : 0;
  if (queuedMs >= QUEUE_NOTE_MS) notes.push(`fal took ${Math.round(queuedMs / 1000)} s to start on it`);
  // A new image drawn from references: until it runs, the ones asked for; from then on, the ones sent.
  const refs = !c.sourceImageId && Array.isArray(c.meta?.refs) ? c.meta.refs : [];
  const references = refs.flatMap((r) => {
    const u = imageUrls(r.imageId);
    return u ? [{ ...u, role: r.role, label: r.label ?? null }] : [];
  });
  if (references.length > 0 && c.status !== 'routing') notes.push(referenceNote(refs, c.model));
  const tool = c.meta?.tool;
  if (tool && c.status === 'done' && c.width && c.height) {
    notes.push(
      tool.kind === 'upscale'
        ? `Upscaled 2x from ${tool.fromWidth}×${tool.fromHeight} to ${c.width}×${c.height}`
        : `Cut out of a ${tool.fromWidth}×${tool.fromHeight} image: a PNG with a transparent background`,
    );
  }
  return {
    id: c.id,
    kind: c.kind,
    status: c.status,
    prompt: c.prompt,
    finalPrompt: c.finalPrompt,
    style: { id: style.id, name: style.name },
    aspect: c.aspect,
    requested: c.requested,
    // The provider that made this one: images from a prompt came through Singular until 2026-12-04.
    model: m && c.provider !== 'mesh' ? { id: m.id, label: m.label, maker: m.maker, tier: m.tier, provider: c.provider } : null,
    source: imageUrls(c.sourceImageId),
    fixes: Array.isArray(c.meta?.fixes) ? c.meta.fixes.filter((f): f is string => typeof f === 'string') : null,
    routeReason: reasonIn(c.routeReason, c.meta?.lang),
    routeSource: c.routeSource,
    costUsd: c.costUsd,
    estimateUsd: c.estimateUsd,
    renderMs: c.renderMs,
    createdAt: c.createdAt.toISOString(),
    startedAt: c.startedAt?.toISOString() ?? null,
    finishedAt: c.finishedAt?.toISOString() ?? null,
    now: new Date().toISOString(),
    expectedSeconds: m ? yield* typicalSeconds(m.id) : null,
    image: urls && c.width && c.height ? { ...urls, width: c.width, height: c.height } : null,
    error: c.error,
    featured: c.featured,
    notes,
    mine: !!visitorId && c.visitorId === visitorId,
    marks: region?.marks ?? null,
    waiting: c.status === 'running' && c.meta?.queued === true,
    darkroom: darkroomInfo(c),
    named: namedIn(c.meta?.signals),
    references: references.length > 0 ? references : null,
    check: checkView(c, !!visitorId && c.visitorId === visitorId),
    tool: tool ? { kind: tool.kind, of: tool.of, fromWidth: tool.fromWidth, fromHeight: tool.fromHeight } : null,
  } satisfies CreationView;
});

/** A Darkroom image's progress, from the mesh job kept on it; null for every other creation. */
export function darkroomInfo(c: Creation): DarkroomInfo | null {
  const m = c.meta?.mesh;
  if (c.kind !== 'darkroom' || !m) return null;
  const stage: DarkroomInfo['stage'] =
    c.status === 'routing' ? 'checking' : c.status === 'running' ? (m.status === 'leased' ? 'developing' : 'waiting') : c.status === 'done' ? 'done' : m.cancelled ? 'cancelled' : 'failed';
  return {
    stage,
    jobId: m.jobId,
    attempts: m.attempts ?? 0,
    nodeId: m.receipt?.nodeId ?? m.nodeId ?? null,
    queuePosition: c.status === 'running' && m.status === 'queued' ? (m.queuePosition ?? null) : null,
    model: m.output?.model ?? null,
    seed: m.output?.seed ?? null,
    nodeMs: m.output?.ms ?? null,
    task: m.task,
    deadlineAt: m.deadlineAt,
    receipt: m.receipt ?? null,
  };
}

/** Visitors see their own creations and the featured ones. */
export function canSee(c: Pick<Creation, 'visitorId' | 'featured'>, visitorId: string | null): boolean {
  return c.featured || (!!visitorId && c.visitorId === visitorId);
}
