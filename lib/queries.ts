import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from './db';
import { albumItems, albums, creations, images, labRuns, reimaginings, type Creation } from './db/schema';
import { imageUrls } from './images';
import { getPreset } from './presets';
import { canSee, creationView, type CreationView } from './views';

export const getCreation = (id: string) =>
  query((db) => db.select().from(creations).where(eq(creations.id, id))).pipe(Effect.map(([c]): Creation | null => c ?? null));

export const viewsOf = (rows: Creation[], visitorId: string | null) => Effect.forEach(rows, (r) => creationView(r, visitorId), { concurrency: 'unbounded' });

/** The visitor's own creations, newest first (Create and Reimagine renders; Lab lanes stay in the Lab). */
export const listMine = Effect.fn('listMine')(function* (visitorId: string, limit: number = 60) {
  const rows = yield* query((db) =>
    db
      .select()
      .from(creations)
      .where(and(eq(creations.visitorId, visitorId), inArray(creations.kind, ['create', 'reimagine'])))
      .orderBy(desc(creations.createdAt))
      .limit(limit),
  );
  return yield* viewsOf(rows, visitorId);
});

export const listFeatured = Effect.fn('listFeatured')(function* (visitorId: string | null, limit: number = 24) {
  const rows = yield* query((db) =>
    db
      .select()
      .from(creations)
      .where(and(eq(creations.featured, true), eq(creations.status, 'done')))
      .orderBy(desc(creations.createdAt), asc(creations.id))
      .limit(limit),
  );
  return yield* viewsOf(rows, visitorId);
});

export type AlbumSummary = { id: string; name: string; count: number; cover: string | null; createdAt: string };

export const listAlbums = Effect.fn('listAlbums')(function* (visitorId: string) {
  const rows = yield* query((db) =>
    db
      .select({
        id: albums.id,
        name: albums.name,
        createdAt: albums.createdAt,
        // Written out in full: inside a subquery Drizzle leaves ${albums.id} unqualified, and "id" would bind to creations.
        count: sql<number>`(select count(*) from album_items ai where ai.album_id = albums.id)`,
        coverImageId: sql<string | null>`(select c.image_id from album_items ai join creations c on c.id = ai.creation_id where ai.album_id = albums.id and c.image_id is not null order by ai.added_at desc limit 1)`,
      })
      .from(albums)
      .where(eq(albums.visitorId, visitorId))
      .orderBy(desc(albums.createdAt)),
  );
  return rows.map(
    (r): AlbumSummary => ({
      id: r.id,
      name: r.name,
      count: Number(r.count),
      cover: imageUrls(r.coverImageId)?.thumbUrl ?? null,
      createdAt: r.createdAt.toISOString(),
    }),
  );
});

export const getAlbum = Effect.fn('getAlbum')(function* (id: string, visitorId: string) {
  const [album] = yield* query((db) =>
    db
      .select()
      .from(albums)
      .where(and(eq(albums.id, id), eq(albums.visitorId, visitorId))),
  );
  if (!album) return null;
  const rows = yield* query((db) =>
    db
      .select({ c: creations })
      .from(albumItems)
      .innerJoin(creations, eq(creations.id, albumItems.creationId))
      .where(eq(albumItems.albumId, id))
      .orderBy(desc(albumItems.addedAt)),
  );
  const items = yield* viewsOf(
    rows.map((r) => r.c).filter((c) => canSee(c, visitorId)),
    visitorId,
  );
  return { id: album.id, name: album.name, createdAt: album.createdAt.toISOString(), items };
});

/** Albums that already hold this creation, for the "add to album" menu. */
export const albumsWith = (creationId: string, visitorId: string) =>
  query((db) =>
    db
      .select({ id: albumItems.albumId })
      .from(albumItems)
      .innerJoin(albums, eq(albums.id, albumItems.albumId))
      .where(and(eq(albumItems.creationId, creationId), eq(albums.visitorId, visitorId))),
  ).pipe(Effect.map((rows) => rows.map((r) => r.id)));

export type ReimagineView = {
  id: string;
  featured: boolean;
  mine: boolean;
  original: { url: string; thumbUrl: string; width: number; height: number; prompt: string; source: string; note: string | null };
  after: CreationView;
  createdAt: string;
};

const reimagineViews = Effect.fn('reimagineViews')(function* (rows: Array<typeof reimaginings.$inferSelect>, visitorId: string | null) {
  if (rows.length === 0) return [];
  const imgs = yield* query((db) =>
    db
      .select({ id: images.id, width: images.width, height: images.height })
      .from(images)
      .where(
        inArray(
          images.id,
          rows.map((r) => r.originalImageId),
        ),
      ),
  );
  const cs = yield* query((db) =>
    db
      .select()
      .from(creations)
      .where(
        inArray(
          creations.id,
          rows.map((r) => r.creationId),
        ),
      ),
  );
  const out: ReimagineView[] = [];
  for (const r of rows) {
    const img = imgs.find((i) => i.id === r.originalImageId);
    const c = cs.find((x) => x.id === r.creationId);
    if (!img || !c) continue;
    out.push({
      id: r.id,
      featured: r.featured,
      mine: !!visitorId && r.visitorId === visitorId,
      original: { ...imageUrls(img.id)!, width: img.width, height: img.height, prompt: r.originalPrompt, source: r.originalSource, note: r.originalNote },
      after: yield* creationView(c, visitorId),
      createdAt: r.createdAt.toISOString(),
    });
  }
  return out;
});

export const listReimaginings = Effect.fn('listReimaginings')(function* (visitorId: string | null) {
  const rows = yield* query((db) =>
    db
      .select()
      .from(reimaginings)
      .where(visitorId ? or(eq(reimaginings.featured, true), eq(reimaginings.visitorId, visitorId)) : eq(reimaginings.featured, true))
      .orderBy(desc(reimaginings.featured), desc(reimaginings.createdAt), asc(reimaginings.id))
      .limit(60),
  );
  return yield* reimagineViews(rows, visitorId);
});

export const getReimagining = Effect.fn('getReimagining')(function* (id: string, visitorId: string | null) {
  const [row] = yield* query((db) => db.select().from(reimaginings).where(eq(reimaginings.id, id)));
  if (!row || !(row.featured || (visitorId && row.visitorId === visitorId))) return null;
  return (yield* reimagineViews([row], visitorId))[0] ?? null;
});

export type LabRunView = {
  id: string;
  prompt: string;
  presetId: string | null;
  autoPick: { model: string; reason: string; source: string } | null;
  note: string | null;
  featured: boolean;
  mine: boolean;
  createdAt: string;
  dream: { url: string; thumbUrl: string; seconds: string; style: string; capturedAt: string } | null;
  lanes: CreationView[];
};

const labRunView = Effect.fn('labRunView')(function* (run: typeof labRuns.$inferSelect, visitorId: string | null) {
  const lanes = yield* query((db) => db.select().from(creations).where(eq(creations.groupId, run.id)).orderBy(asc(creations.estimateUsd)));
  const preset = getPreset(run.presetId);
  return {
    id: run.id,
    prompt: run.prompt,
    presetId: run.presetId,
    autoPick: run.autoPick ?? null,
    note: run.note,
    featured: run.featured,
    mine: !!visitorId && run.visitorId === visitorId,
    createdAt: run.createdAt.toISOString(),
    dream: preset ? { ...imageUrls(preset.dream.imageId)!, seconds: preset.dream.seconds, style: preset.dream.style, capturedAt: preset.dream.capturedAt } : null,
    lanes: yield* viewsOf(lanes, visitorId),
  } satisfies LabRunView;
});

export const listLabRuns = Effect.fn('listLabRuns')(function* (visitorId: string | null) {
  const rows = yield* query((db) =>
    db
      .select()
      .from(labRuns)
      .where(visitorId ? or(eq(labRuns.featured, true), eq(labRuns.visitorId, visitorId)) : eq(labRuns.featured, true))
      .orderBy(desc(labRuns.createdAt), asc(labRuns.id))
      .limit(40),
  );
  return yield* Effect.forEach(rows, (r) => labRunView(r, visitorId), { concurrency: 'unbounded' });
});

export const getLabRun = Effect.fn('getLabRun')(function* (id: string, visitorId: string | null) {
  const [run] = yield* query((db) => db.select().from(labRuns).where(eq(labRuns.id, id)));
  if (!run || !(run.featured || (visitorId && run.visitorId === visitorId))) return null;
  return yield* labRunView(run, visitorId);
});
