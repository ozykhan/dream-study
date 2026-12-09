// Reference images: the few stored images a new image is drawn from, sent to an edit model with the
// prompt. They come from three places, in this order: an image the visitor names for it (a photo
// they sent, or one the app made), the subjects pinned to the thread's moodboard (a product, a
// character, a place), the image of the route the thread follows, then the board's look pins (its
// light, textures, palette). The picker keeps to ViMax's rules (agents/reference_image_selector.py):
// few of them, one view per subject, the newest first, and no near duplicates.

import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import sharp from 'sharp';
import { isPinSubject, ROLE_LABELS } from '@dream-study/contract/boards';
import { formatUsd, MAX_REFERENCES } from '@dream-study/contract/models';
import { query } from './db';
import { images, type Reference } from './db/schema';
import { withSharp } from './images';

export type { Reference };

/** A reference that may be sent. `key`: only the first candidate with a key is kept (one view per subject, one image per part of the look). */
export type Candidate = Reference & { key?: string; pinId?: string };

/** Whether a role keeps what the image shows (a product, a character, a place), rather than lending its look. */
export const keepsSubject = (role: string) => isPinSubject(role);

/** Two thumbnails whose hashes differ in this many of 64 bits or fewer are the same picture, give or take a crop or a re-encode. */
export const NEAR_BITS = 6;

/**
 * A difference hash of an image: 64 bits, one per pair of neighbouring pixels in a 9x8 grey copy,
 * set where the left one is brighter. Near duplicates differ in a few bits.
 */
export const differenceHash = (bytes: Buffer) =>
  withSharp('could not hash the image', async () => {
    const data = await sharp(bytes).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer();
    let hash = 0n;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) hash = (hash << 1n) | (data[y * 9 + x] > data[y * 9 + x + 1] ? 1n : 0n);
    return hash;
  });

export function hashDistance(a: bigint, b: bigint): number {
  let d = a ^ b;
  let n = 0;
  while (d > 0n) {
    n += Number(d & 1n);
    d >>= 1n;
  }
  return n;
}

/** Hashes by image id. A stored image never changes, so its hash holds for as long as the server runs. */
const hashes = new Map<string, bigint | null>();
const HASHES_KEPT = 2000;

/** The hash of a stored image's thumbnail, or null when it is gone or can't be read. */
const hashOf = Effect.fn('hashOf')(function* (imageId: string) {
  if (hashes.has(imageId)) return hashes.get(imageId) ?? null;
  const [row] = yield* query((db) => db.select({ thumb: images.thumbBytes }).from(images).where(eq(images.id, imageId)));
  const hash = row ? yield* differenceHash(row.thumb).pipe(Effect.orElseSucceed(() => null)) : null;
  if (hashes.size >= HASHES_KEPT) hashes.clear();
  hashes.set(imageId, hash);
  return hash;
});

/**
 * The references to send, from candidates in the order they are wanted: at most `max`, the same
 * image once, one per key, and none that looks like one already taken.
 */
export const pickReferences = Effect.fn('pickReferences')(function* (candidates: ReadonlyArray<Candidate>, max: number = MAX_REFERENCES) {
  const picked: Candidate[] = [];
  const taken: bigint[] = [];
  const keys = new Set<string>();
  for (const c of candidates) {
    if (picked.length >= max) break;
    if (picked.some((p) => p.imageId === c.imageId) || (c.key && keys.has(c.key))) continue;
    const hash = yield* hashOf(c.imageId);
    if (hash !== null && taken.some((t) => hashDistance(t, hash) <= NEAR_BITS)) continue;
    picked.push(c);
    if (hash !== null) taken.push(hash);
    if (c.key) keys.add(c.key);
  }
  return picked;
});

/**
 * The references of a new image in a thread, in the order the model gets them: the image the
 * visitor named for it, the board's subjects, the image of the route the thread follows, then the
 * board's look pins. The board's candidates come in its own order (boardCandidates).
 */
export const threadReferences = (args: { named: Candidate | null; series: Candidate | null; board: ReadonlyArray<Candidate> }) =>
  pickReferences([
    ...(args.named ? [args.named] : []),
    ...args.board.filter((c) => keepsSubject(c.role)),
    ...(args.series ? [args.series] : []),
    ...args.board.filter((c) => !keepsSubject(c.role)),
  ]).pipe(Effect.map((list) => list.map(({ imageId, role, label }): Reference => ({ imageId, role, ...(label ? { label } : {}) }))));

/** A reference in a few words, for the agent and the trace: "product (amber bottle with a cream label)". */
export function describeReference(r: Pick<Reference, 'role' | 'label'>): string {
  return `${ROLE_LABELS[r.role]?.toLowerCase() ?? r.role}${r.label ? ` (${r.label})` : ''}`;
}

/**
 * The note under an image drawn from references: "Drawn from 2 reference images: the product and the
 * light". On FLUX.2 [dev] edit it says what that does to the price, since fal bills each one.
 */
export function referenceNote(refs: ReadonlyArray<Pick<Reference, 'role'>>, model: string | null): string {
  const names = refs.map((r) => `the ${(ROLE_LABELS[r.role] ?? 'Look').toLowerCase()}`);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? '');
  const billed = model === 'flux-2-edit' ? ` (fal bills each as a megapixel in, ${refs.length === 1 ? 'so it costs' : 'so they cost'} ${formatUsd(0.012 * refs.length)} on top)` : '';
  return `Drawn from ${refs.length} reference ${refs.length === 1 ? 'image' : 'images'}: ${list}${billed}`;
}
