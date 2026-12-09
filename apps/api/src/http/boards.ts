// Moodboards: a visitor's boards, their pins (images made here, uploaded references, notes) and the
// link from a board to a thread on Create. The palette and the reading of references are in boards.ts.

import { and, count, eq, inArray, ne } from 'drizzle-orm';
import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Api, CurrentVisitor, type PinForm } from '@dream-study/contract/api';
import { CAPTION_MAX, MAX_BOARDS, MAX_PINS, NOTE_MAX } from '@dream-study/contract/boards';
import { PinBody } from '@dream-study/contract/bodies';
import {
  boardView,
  clipWords,
  getOwnBoard,
  guessTag,
  listBoards,
  newId,
  READ_ESTIMATE_USD,
  readReference,
  REFERENCE_HOURLY_LIMIT,
  referencesThisHour,
  refreshPalette,
  setThreadBoard,
  touchBoard,
} from '../boards';
import { checkLimits } from '../budget';
import { query } from '../db';
import { boardPins, boards, images, threadBoards, type Board, type BoardPin } from '../db/schema';
import { refuse } from '../errors';
import { Jobs } from '../jobs';
import { getCreation } from '../queries';
import { startThread } from '../threads';
import { readUpload, storeUpload } from '../uploads';
import { canSee } from '../views';
import { appHandlers } from './answer';
import { whoAsking } from './visitor';

const noSuchBoard = () => refuse(404, 'not_found', 'No such board.');
const noSuchPin = () => refuse(404, 'not_found', 'That pin is not on this board.');

/** The visitor's own board, or a 404. */
const ownBoard = Effect.fn('ownBoard')(function* (id: string) {
  const visitor = yield* CurrentVisitor;
  const board = visitor.isNew ? null : yield* getOwnBoard(id, visitor.id);
  if (!board) return yield* noSuchBoard();
  return board;
});

const pinOn = Effect.fn('pinOn')(function* (board: Board, pinId: string) {
  const [pin] = yield* query((db) => db.select().from(boardPins).where(and(eq(boardPins.id, pinId), eq(boardPins.boardId, board.id))));
  if (!pin) return yield* noSuchPin();
  return pin;
});

const pinCount = (boardId: string) =>
  query((db) => db.select({ n: count() }).from(boardPins).where(eq(boardPins.boardId, boardId))).pipe(Effect.map(([r]) => Number(r?.n ?? 0)));

/** A field of a form, with an empty one counted as missing. */
const field = (v: string | undefined) => (v === undefined || v.trim() === '' ? undefined : v.trim());

/** The board again after a change, read fresh. */
const fresh = Effect.fn('fresh')(function* (id: string) {
  const [board] = yield* query((db) => db.select().from(boards).where(eq(boards.id, id)));
  if (!board) return yield* noSuchBoard();
  return yield* boardView(board);
});

/** Deletes pins, and the uploaded images of the references among them. */
const deletePins = Effect.fn('deletePins')(function* (pins: BoardPin[]) {
  if (pins.length === 0) return;
  yield* query((db) =>
    db.delete(boardPins).where(
      inArray(
        boardPins.id,
        pins.map((p) => p.id),
      ),
    ),
  );
  const uploaded = pins.flatMap((p) => (p.imageId && !p.creationId ? [p.imageId] : []));
  if (uploaded.length > 0) yield* query((db) => db.delete(images).where(inArray(images.id, uploaded)));
});

export const BoardsHandlers = HttpApiBuilder.group(Api, 'boards', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('list', ({ query: q }) =>
        orDie(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            return { boards: visitor.isNew ? [] : yield* listBoards(visitor.id, q.creationId) };
          }),
        ),
      )
      .handle('create', ({ payload }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const [{ n }] = yield* query((db) => db.select({ n: count() }).from(boards).where(eq(boards.visitorId, visitor.id)));
            if (n >= MAX_BOARDS) return yield* refuse(400, 'too_many', `That is ${MAX_BOARDS} boards, the limit here.`);
            const now = new Date();
            const board = { id: newId(), visitorId: visitor.id, name: payload.name, description: payload.description || null, createdAt: now, updatedAt: now };
            yield* query((db) => db.insert(boards).values(board));
            return { board: { id: board.id, name: board.name, pins: 0, cover: null, updatedAt: now.toISOString() } };
          }),
        ),
      )
      .handle('get', ({ params }) => answer(ownBoard(params.id).pipe(Effect.flatMap(boardView), Effect.map((board) => ({ board })))))
      .handle('update', ({ params, payload }) =>
        answer(
          Effect.gen(function* () {
            const board = yield* ownBoard(params.id);
            yield* query((db) =>
              db
                .update(boards)
                .set({
                  ...(payload.name !== undefined ? { name: payload.name } : {}),
                  ...(payload.description !== undefined ? { description: payload.description || null } : {}),
                  updatedAt: new Date(),
                })
                .where(eq(boards.id, board.id)),
            );
            return { board: yield* fresh(board.id) };
          }),
        ),
      )
      .handle('remove', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const board = yield* ownBoard(params.id);
            yield* deletePins(yield* query((db) => db.select().from(boardPins).where(eq(boardPins.boardId, board.id))));
            yield* query((db) => db.delete(threadBoards).where(eq(threadBoards.boardId, board.id)));
            yield* query((db) => db.delete(boards).where(eq(boards.id, board.id)));
            return { ok: true };
          }),
        ),
      )
      /** JSON pins one of the visitor's images or a note; a multipart form with an `image` pins a reference. */
      .handle('pin', ({ params, payload, request }) =>
        answer(
          Effect.gen(function* () {
            const board = yield* ownBoard(params.id);
            const who = yield* whoAsking;
            const form = (request.headers['content-type'] ?? '').includes('multipart/form-data') ? (payload as typeof PinForm.Type) : null;
            const body = form ? null : (payload as typeof PinBody.Type);
            if (!form && !body?.creationId && !body?.note) return yield* refuse(400, 'invalid', 'Pick an image or write a note to pin.');
            if ((yield* pinCount(board.id)) >= MAX_PINS) return yield* refuse(400, 'too_many', `That is ${MAX_PINS} pins, the limit for a board.`);
            const base = { id: newId(), boardId: board.id, createdAt: new Date() };
            let pinId: string = base.id;

            if (form) {
              // A reference: checked and stored like a photo, then read once by the chat model in the background.
              const bytes = yield* readUpload(form.image);
              const text = field(form.text);
              if (text && text.length > NOTE_MAX) return yield* refuse(400, 'invalid', `Keep the line under ${NOTE_MAX} characters.`);
              if ((yield* referencesThisHour(who.visitorId)) >= REFERENCE_HOURLY_LIMIT) {
                return yield* refuse(429, 'rate_limited', `That's ${REFERENCE_HOURLY_LIMIT} references this hour, the limit here. Try again later.`);
              }
              yield* checkLimits({ ...who, spend: { singular: READ_ESTIMATE_USD }, images: 0 });
              const stored = yield* storeUpload(bytes, 'image');
              yield* query((db) =>
                db.insert(boardPins).values({
                  ...base,
                  kind: 'image',
                  imageId: stored.imageId,
                  tag: guessTag(text) ?? 'mood',
                  caption: text ? clipWords(text, CAPTION_MAX) : null,
                  captionByVisitor: !!text,
                  reading: true,
                }),
              );
              yield* refreshPalette(board.id);
              const jobs = yield* Jobs;
              yield* jobs.start(`read reference ${base.id}`, readReference(base.id));
            } else if (body?.creationId) {
              const c = yield* getCreation(body.creationId);
              if (!c || !canSee(c, who.visitorId) || c.status !== 'done' || !c.imageId) return yield* refuse(404, 'not_found', 'No such image.');
              const [already] = yield* query((db) => db.select({ id: boardPins.id }).from(boardPins).where(and(eq(boardPins.boardId, board.id), eq(boardPins.creationId, c.id))));
              if (already) pinId = already.id;
              else {
                yield* query((db) => db.insert(boardPins).values({ ...base, kind: 'image', creationId: c.id, tag: 'generated' }));
                yield* refreshPalette(board.id);
              }
            } else {
              yield* query((db) => db.insert(boardPins).values({ ...base, kind: 'note', tag: 'note', note: body!.note! }));
              yield* touchBoard(board.id);
            }

            const view = yield* fresh(board.id);
            const pin = view.pins.find((p) => p.id === pinId);
            if (!pin) return yield* refuse(404, 'not_found', 'No such image.');
            return { pin, board: view };
          }),
        ),
      )
      .handle('updatePin', ({ params, payload }) =>
        answer(
          Effect.gen(function* () {
            const board = yield* ownBoard(params.id);
            const pin = yield* pinOn(board, params.pin);
            if (payload.tag !== undefined && pin.creationId) return yield* refuse(400, 'invalid', 'An image made here keeps its Generated tag.');
            if (payload.subject !== undefined && pin.kind !== 'image') return yield* refuse(400, 'invalid', 'Only an image can be a product, a character or a place.');
            if (payload.hero) {
              yield* query((db) => db.update(boardPins).set({ hero: false }).where(and(eq(boardPins.boardId, board.id), ne(boardPins.id, pin.id))));
            }
            yield* query((db) =>
              db
                .update(boardPins)
                .set({
                  ...(payload.hero !== undefined ? { hero: payload.hero } : {}),
                  // An empty caption goes back to the image's own (its prompt, or the reading).
                  ...(payload.caption !== undefined && pin.kind === 'image' ? { caption: payload.caption || null, captionByVisitor: !!payload.caption } : {}),
                  ...(payload.caption !== undefined && pin.kind === 'note' && payload.caption ? { note: payload.caption } : {}),
                  ...(payload.tag !== undefined ? { tag: payload.tag } : {}),
                  // What the image shows for new images to keep; null when it lends only its look.
                  ...(payload.subject !== undefined ? { subject: payload.subject } : {}),
                })
                .where(eq(boardPins.id, pin.id)),
            );
            if (payload.hero !== undefined && pin.kind === 'image') yield* refreshPalette(board.id);
            else yield* touchBoard(board.id);
            return { board: yield* fresh(board.id) };
          }),
        ),
      )
      .handle('unpin', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const board = yield* ownBoard(params.id);
            const pin = yield* pinOn(board, params.pin);
            yield* deletePins([pin]);
            if (pin.kind === 'image') yield* refreshPalette(board.id);
            else yield* touchBoard(board.id);
            return { board: yield* fresh(board.id) };
          }),
        ),
      )
      /** Links the board to the visitor's current thread if it is still empty, else to a new thread. */
      .handle('use', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const board = yield* ownBoard(params.id);
            const thread = yield* startThread(board.visitorId);
            yield* setThreadBoard(board.visitorId, thread, board.id);
            return { thread };
          }),
        ),
      ),
  ),
);
