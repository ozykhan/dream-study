import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { getDb } from './db';
import { albumItems, albums, creations, images, labRuns, reimaginings, type Creation } from './db/schema';
import { imageUrls } from './images';
import { getPreset } from './presets';
import { canSee, creationView, type CreationView } from './views';

export async function getCreation(id: string): Promise<Creation | null> {
  const db = await getDb();
  const [c] = await db.select().from(creations).where(eq(creations.id, id));
  return c ?? null;
}

export async function viewsOf(rows: Creation[], visitorId: string | null): Promise<CreationView[]> {
  return Promise.all(rows.map((r) => creationView(r, visitorId)));
}

/** The visitor's own creations, newest first (Create and Reimagine renders; Lab lanes stay in the Lab). */
export async function listMine(visitorId: string, limit = 60): Promise<CreationView[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(creations)
    .where(and(eq(creations.visitorId, visitorId), inArray(creations.kind, ['create', 'reimagine'])))
    .orderBy(desc(creations.createdAt))
    .limit(limit);
  return viewsOf(rows, visitorId);
}

export async function listFeatured(visitorId: string | null, limit = 24): Promise<CreationView[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(creations)
    .where(and(eq(creations.featured, true), eq(creations.status, 'done')))
    .orderBy(desc(creations.createdAt), asc(creations.id))
    .limit(limit);
  return viewsOf(rows, visitorId);
}

export type AlbumSummary = { id: string; name: string; count: number; cover: string | null; createdAt: string };

export async function listAlbums(visitorId: string): Promise<AlbumSummary[]> {
  const db = await getDb();
  const rows = await db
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
    .orderBy(desc(albums.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    count: Number(r.count),
    cover: imageUrls(r.coverImageId)?.thumbUrl ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getAlbum(id: string, visitorId: string) {
  const db = await getDb();
  const [album] = await db.select().from(albums).where(and(eq(albums.id, id), eq(albums.visitorId, visitorId)));
  if (!album) return null;
  const rows = await db
    .select({ c: creations })
    .from(albumItems)
    .innerJoin(creations, eq(creations.id, albumItems.creationId))
    .where(eq(albumItems.albumId, id))
    .orderBy(desc(albumItems.addedAt));
  const items = await viewsOf(
    rows.map((r) => r.c).filter((c) => canSee(c, visitorId)),
    visitorId,
  );
  return { id: album.id, name: album.name, createdAt: album.createdAt.toISOString(), items };
}

/** Albums that already hold this creation, for the "add to album" menu. */
export async function albumsWith(creationId: string, visitorId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db
    .select({ id: albumItems.albumId })
    .from(albumItems)
    .innerJoin(albums, eq(albums.id, albumItems.albumId))
    .where(and(eq(albumItems.creationId, creationId), eq(albums.visitorId, visitorId)));
  return rows.map((r) => r.id);
}

export type ReimagineView = {
  id: string;
  featured: boolean;
  mine: boolean;
  original: { url: string; thumbUrl: string; width: number; height: number; prompt: string; source: string; note: string | null };
  after: CreationView;
  createdAt: string;
};

async function reimagineViews(rows: Array<typeof reimaginings.$inferSelect>, visitorId: string | null): Promise<ReimagineView[]> {
  if (rows.length === 0) return [];
  const db = await getDb();
  const imgs = await db
    .select({ id: images.id, width: images.width, height: images.height })
    .from(images)
    .where(inArray(images.id, rows.map((r) => r.originalImageId)));
  const cs = await db.select().from(creations).where(inArray(creations.id, rows.map((r) => r.creationId)));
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
      after: await creationView(c, visitorId),
      createdAt: r.createdAt.toISOString(),
    });
  }
  return out;
}

export async function listReimaginings(visitorId: string | null): Promise<ReimagineView[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(reimaginings)
    .where(visitorId ? or(eq(reimaginings.featured, true), eq(reimaginings.visitorId, visitorId)) : eq(reimaginings.featured, true))
    .orderBy(desc(reimaginings.featured), desc(reimaginings.createdAt), asc(reimaginings.id))
    .limit(60);
  return reimagineViews(rows, visitorId);
}

export async function getReimagining(id: string, visitorId: string | null): Promise<ReimagineView | null> {
  const db = await getDb();
  const [row] = await db.select().from(reimaginings).where(eq(reimaginings.id, id));
  if (!row || !(row.featured || (visitorId && row.visitorId === visitorId))) return null;
  return (await reimagineViews([row], visitorId))[0] ?? null;
}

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

async function labRunView(run: typeof labRuns.$inferSelect, visitorId: string | null): Promise<LabRunView> {
  const db = await getDb();
  const lanes = await db.select().from(creations).where(eq(creations.groupId, run.id)).orderBy(asc(creations.estimateUsd));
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
    lanes: await viewsOf(lanes, visitorId),
  };
}

export async function listLabRuns(visitorId: string | null): Promise<LabRunView[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(labRuns)
    .where(visitorId ? or(eq(labRuns.featured, true), eq(labRuns.visitorId, visitorId)) : eq(labRuns.featured, true))
    .orderBy(desc(labRuns.createdAt), asc(labRuns.id))
    .limit(40);
  return Promise.all(rows.map((r) => labRunView(r, visitorId)));
}

export async function getLabRun(id: string, visitorId: string | null): Promise<LabRunView | null> {
  const db = await getDb();
  const [run] = await db.select().from(labRuns).where(eq(labRuns.id, id));
  if (!run || !(run.featured || (visitorId && run.visitorId === visitorId))) return null;
  return labRunView(run, visitorId);
}
