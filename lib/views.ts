import { and, desc, eq, isNotNull } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from './db';
import { creations, type Creation } from './db/schema';
import { imageUrls } from './images';
import { anyModel, type AnyModelId, type Provider } from './models';
import { getStyle } from './styles';

export type CreationView = {
  id: string;
  kind: Creation['kind'];
  status: Creation['status'];
  prompt: string;
  finalPrompt: string;
  style: { id: string; name: string };
  aspect: string;
  requested: Creation['requested'];
  model: { id: string; label: string; maker: string; tier: string; provider: Provider } | null;
  /** The photo an edit started from. */
  source: { url: string; thumbUrl: string } | null;
  /** Reimagine from the image: what the critic asked the edit model to fix. */
  fixes: string[] | null;
  routeReason: string | null;
  routeSource: Creation['routeSource'];
  costUsd: number;
  estimateUsd: number;
  renderMs: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  now: string;
  expectedSeconds: [number, number] | null;
  image: { url: string; thumbUrl: string; width: number; height: number } | null;
  error: string | null;
  featured: boolean;
  notes: string[];
  mine: boolean;
};

// Typical render times per model, from the last finished renders once there are enough.
const typicalCache = new Map<string, { at: number; value: [number, number] }>();

export const typicalSeconds = Effect.fn('typicalSeconds')(function* (modelId: AnyModelId) {
  const cached = typicalCache.get(modelId);
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const rows = yield* query((db) =>
    db
      .select({ ms: creations.renderMs })
      .from(creations)
      .where(and(eq(creations.model, modelId), eq(creations.status, 'done'), isNotNull(creations.renderMs)))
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

export const creationView = Effect.fn('creationView')(function* (c: Creation, visitorId: string | null) {
  const m = anyModel(c.model);
  const urls = imageUrls(c.imageId);
  const style = getStyle(c.styleId);
  const notes: string[] = [];
  if (c.meta?.croppedFrom) notes.push(`Cropped to ${c.aspect} from ${c.meta.croppedFrom}`);
  if (c.meta?.sizeFallback) notes.push(`Singular turned down ${c.aspect}, so it was rendered square and cropped`);
  if (typeof c.meta?.seedNote === 'string') notes.push(c.meta.seedNote);
  return {
    id: c.id,
    kind: c.kind,
    status: c.status,
    prompt: c.prompt,
    finalPrompt: c.finalPrompt,
    style: { id: style.id, name: style.name },
    aspect: c.aspect,
    requested: c.requested,
    model: m ? { id: m.id, label: m.label, maker: m.maker, tier: m.tier, provider: m.provider } : null,
    source: imageUrls(c.sourceImageId),
    fixes: Array.isArray(c.meta?.fixes) ? c.meta.fixes.filter((f): f is string => typeof f === 'string') : null,
    routeReason: c.routeReason,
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
  } satisfies CreationView;
});

/** Visitors see their own creations and the featured ones. */
export function canSee(c: Pick<Creation, 'visitorId' | 'featured'>, visitorId: string | null): boolean {
  return c.featured || (!!visitorId && c.visitorId === visitorId);
}
