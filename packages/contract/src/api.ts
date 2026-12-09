// The HTTP API between the frontend and the backend, defined once. The backend implements it
// (apps/api/src/http), the frontend calls it with a typed client, and /api/openapi.json and
// /api/docs describe it for any other client. Every path starts with /api, so a frontend can
// forward /api/* to the backend and keep its cookies on one domain.

import { Context, Schema } from 'effect';
import { Multipart } from 'effect/http';
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity, OpenApi } from 'effect/http-api';
import {
  AlbumBody,
  AlbumItemBody,
  BoardBody,
  BoardPatchBody,
  ChatBoardBody,
  ChatBody,
  CreateBody,
  DarkroomBody,
  EnhanceBody,
  LabBody,
  PinBody,
  PinPatchBody,
  UnlockBody,
} from './bodies';
import { ACCESS_COOKIE, VISITOR_COOKIE } from './cookies';
import { ApiErrors, BadRequest, Forbidden, PayloadTooLarge } from './errors';
import { EvalReport } from './evals';
import {
  AlbumSummary,
  AlbumView,
  BoardPinView,
  BoardSummary,
  BoardView,
  Budget,
  ChatBoard,
  ChatSent,
  ChatThread,
  ChatView,
  CreationView,
  DarkroomView,
  LabRunView,
  Ok,
  ReimagineView,
  Session,
  Settings,
} from './views';

export { ACCESS_COOKIE, VISITOR_COOKIE };

/** Photos and old images people upload, at most. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;

// ---------- middleware ----------

/** The browser asking, from its visitor cookie. A browser without one gets a new id, and the cookie comes back with the answer. */
export class CurrentVisitor extends Context.Service<CurrentVisitor, { readonly id: string; readonly isNew: boolean }>()('dream-study/CurrentVisitor') {}

export class Visitor extends HttpApiMiddleware.Service<Visitor, { provides: CurrentVisitor }>()('dream-study/Visitor') {}

/** Turns a body that fails its Schema into a 400 that names the first problem, and anything unexpected into a JSON 500. */
export class Errors extends HttpApiMiddleware.Service<Errors>()('dream-study/Errors', { error: [BadRequest, PayloadTooLarge] }) {}

/**
 * The access cookie, made by POST /api/unlock. Every group but Session and Images needs it: the
 * whole app sits behind the unlock screen, and anything that spends money stays refused without it.
 * Images stay open because their ids are random and a CDN keeps them for a year.
 */
export class Access extends HttpApiMiddleware.Service<Access>()('dream-study/Access', {
  error: Forbidden,
  security: { cookie: HttpApiSecurity.apiKey({ in: 'cookie', key: ACCESS_COOKIE }) },
}) {}

// ---------- shared pieces ----------

const id = { id: Schema.String };
const limit = { limit: Schema.optional(Schema.String) };

/** A photo upload with its fields, all optional here: the server checks them and says what is missing. */
const uploadField = Schema.optional(Multipart.FilesSchema);
const formField = Schema.optional(Schema.String);
const upload = HttpApiSchema.asMultipart({ maxFileSize: MAX_UPLOAD_BYTES });

export const PhotoEditForm = Schema.Struct({ image: uploadField, prompt: formField, styleId: formField, aspect: formField, model: formField }).pipe(upload);
export const ReimagineForm = Schema.Struct({ image: uploadField, prompt: formField, note: formField }).pipe(upload);
export const ChatForm = Schema.Struct({
  image: uploadField,
  text: formField,
  styleId: formField,
  aspect: formField,
  model: formField,
  targetId: formField,
  action: formField,
  thread: formField,
  /** The marks on the photo, as JSON (ChatBody's `marks`). */
  marks: formField,
  /** "1" for ChatBody's `live`. */
  live: formField,
}).pipe(upload);
/** A reference image for a board, with an optional line on what it should bring. */
export const PinForm = Schema.Struct({ image: uploadField, text: formField }).pipe(upload);

const Creations = Schema.Struct({ creations: Schema.Array(CreationView) });

// ---------- groups ----------

export class SessionApi extends HttpApiGroup.make('session')
  .add(
    HttpApiEndpoint.get('session', '/session', { success: Session }),
    HttpApiEndpoint.get('settings', '/settings', { success: Settings }),
    HttpApiEndpoint.get('budget', '/budget', { success: Schema.Struct({ ...Budget.fields, unlocked: Schema.Boolean }) }),
    HttpApiEndpoint.post('unlock', '/unlock', { payload: UnlockBody, success: Ok, error: ApiErrors }),
    HttpApiEndpoint.delete('lock', '/unlock', { success: Ok }),
    HttpApiEndpoint.get('health', '/health', { success: Ok, error: Ok.pipe(HttpApiSchema.status(503)) }),
  )
  .annotateMerge(OpenApi.annotations({ title: 'Session', description: 'Who is asking, whether they can create, and what is left to spend.' })) {}

export class CreationsApi extends HttpApiGroup.make('creations')
  .add(
    HttpApiEndpoint.get('mine', '/creations', { query: limit, success: Creations }),
    HttpApiEndpoint.get('featured', '/creations/featured', { query: limit, success: Creations }),
    HttpApiEndpoint.get('get', '/creations/:id', { params: id, success: Schema.Struct({ creation: CreationView }), error: ApiErrors }),
    HttpApiEndpoint.delete('remove', '/creations/:id', { params: id, success: Ok, error: ApiErrors }),
    HttpApiEndpoint.post('create', '/creations', {
      payload: [CreateBody, PhotoEditForm],
      success: Schema.Struct({ id: Schema.String, creation: Schema.NullOr(CreationView) }).pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
    /**
     * Fixes what the check of a finished image found: an edit of it with the check's fix, through the
     * usual limits. Asking again returns the fix already made.
     */
    HttpApiEndpoint.post('fix', '/creations/:id/fix', {
      params: id,
      success: Schema.Struct({ id: Schema.String, creation: Schema.NullOr(CreationView) }).pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
    /**
     * Upscale 2x: a new creation, twice the width and height of this finished image, made on fal
     * (SeedVR2) with no prompt, through the usual caps and limits. Asking again while one is made or
     * after it is done returns that one.
     */
    HttpApiEndpoint.post('upscale', '/creations/:id/upscale', {
      params: id,
      success: Schema.Struct({ id: Schema.String, creation: Schema.NullOr(CreationView) }).pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
    /** Cut out: a new creation, this image's main subject on a transparent background (a PNG), made on fal (Bria RMBG 2.0). Asking again returns the one made. */
    HttpApiEndpoint.post('cutout', '/creations/:id/cutout', {
      params: id,
      success: Schema.Struct({ id: Schema.String, creation: Schema.NullOr(CreationView) }).pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
    HttpApiEndpoint.post('enhance', '/enhance', { payload: EnhanceBody, success: Schema.Struct({ prompt: Schema.String }), error: ApiErrors }),
  )
  .middleware(Access)
  .annotateMerge(
    OpenApi.annotations({
      title: 'Creations',
      description: 'Render from a prompt or edit a photo, then poll the creation until it is done. A finished image can be upscaled 2x or cut out of its background.',
    }),
  ) {}

export class ChatApi extends HttpApiGroup.make('chat')
  .add(
    HttpApiEndpoint.get('get', '/chat', { query: { thread: Schema.optional(Schema.String) }, success: ChatView }),
    HttpApiEndpoint.get('threads', '/chat/threads', { success: Schema.Struct({ threads: Schema.Array(ChatThread) }) }),
    HttpApiEndpoint.post('send', '/chat', {
      payload: [ChatBody, ChatForm],
      success: ChatSent.pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
    /** One turn of the chat, by the visitor's message: its agent messages as they stand, and whether it is still working. */
    HttpApiEndpoint.get('turn', '/chat/turn', { query: { id: Schema.String }, success: ChatSent, error: ApiErrors }),
    HttpApiEndpoint.delete('reset', '/chat', { success: Ok }),
    HttpApiEndpoint.put('board', '/chat/board', { payload: ChatBoardBody, success: Schema.Struct({ board: Schema.NullOr(ChatBoard) }), error: ApiErrors }),
  )
  .middleware(Access)
  .annotateMerge(
    OpenApi.annotations({
      title: 'Chat',
      description:
        'Threads of conversation with the image agent, kept per browser. Each message makes at most one image (a new one or an edit) or one set of two or three directions, changes the chips, or gets an answer. `pick` goes with one route of a set, which renders nothing. A multipart form with an `image` edits that photo. DELETE starts a new thread; `thread` opens or sends to an earlier one.',
    }),
  ) {}

export class AlbumsApi extends HttpApiGroup.make('albums')
  .add(
    HttpApiEndpoint.get('list', '/albums', { query: { creationId: Schema.optional(Schema.String) }, success: Schema.Struct({ albums: Schema.Array(AlbumSummary) }) }),
    HttpApiEndpoint.post('create', '/albums', { payload: AlbumBody, success: Schema.Struct({ album: AlbumSummary }).pipe(HttpApiSchema.status(201)), error: ApiErrors }),
    HttpApiEndpoint.get('get', '/albums/:id', { params: id, success: Schema.Struct({ album: AlbumView }), error: ApiErrors }),
    HttpApiEndpoint.patch('rename', '/albums/:id', { params: id, payload: AlbumBody, success: Ok, error: ApiErrors }),
    HttpApiEndpoint.delete('remove', '/albums/:id', { params: id, success: Ok, error: ApiErrors }),
    HttpApiEndpoint.post('add', '/albums/:id/items', { params: id, payload: AlbumItemBody, success: Ok.pipe(HttpApiSchema.status(201)), error: ApiErrors }),
    HttpApiEndpoint.delete('take', '/albums/:id/items', { params: id, query: { creationId: Schema.optional(Schema.String) }, success: Ok, error: ApiErrors }),
  )
  .middleware(Access)
  .annotateMerge(OpenApi.annotations({ title: 'Albums', description: "A browser's albums of its own and featured creations." })) {}

const pinParams = { id: Schema.String, pin: Schema.String };
const Board = Schema.Struct({ board: BoardView });

export class BoardsApi extends HttpApiGroup.make('boards')
  .add(
    HttpApiEndpoint.get('list', '/boards', { query: { creationId: Schema.optional(Schema.String) }, success: Schema.Struct({ boards: Schema.Array(BoardSummary) }) }),
    HttpApiEndpoint.post('create', '/boards', { payload: BoardBody, success: Schema.Struct({ board: BoardSummary }).pipe(HttpApiSchema.status(201)), error: ApiErrors }),
    HttpApiEndpoint.get('get', '/boards/:id', { params: id, success: Board, error: ApiErrors }),
    HttpApiEndpoint.patch('update', '/boards/:id', { params: id, payload: BoardPatchBody, success: Board, error: ApiErrors }),
    HttpApiEndpoint.delete('remove', '/boards/:id', { params: id, success: Ok, error: ApiErrors }),
    HttpApiEndpoint.post('pin', '/boards/:id/pins', {
      params: id,
      payload: [PinBody, PinForm],
      success: Schema.Struct({ pin: BoardPinView, board: BoardView }).pipe(HttpApiSchema.status(201)),
      error: ApiErrors,
    }),
    HttpApiEndpoint.patch('updatePin', '/boards/:id/pins/:pin', { params: pinParams, payload: PinPatchBody, success: Board, error: ApiErrors }),
    HttpApiEndpoint.delete('unpin', '/boards/:id/pins/:pin', { params: pinParams, success: Board, error: ApiErrors }),
    HttpApiEndpoint.post('use', '/boards/:id/use', { params: id, success: Schema.Struct({ thread: Schema.Number }), error: ApiErrors }),
  )
  .middleware(Access)
  .annotateMerge(
    OpenApi.annotations({
      title: 'Boards',
      description:
        "A browser's moodboards: images made here, uploaded references and written notes. A thread on Create that uses a board gets prompts in its look. A multipart form with an `image` pins a reference; `use` links the board to a thread and returns it.",
    }),
  ) {}

export class LabApi extends HttpApiGroup.make('lab')
  .add(
    HttpApiEndpoint.get('list', '/lab', { success: Schema.Struct({ runs: Schema.Array(LabRunView) }) }),
    HttpApiEndpoint.get('get', '/lab/:id', { params: id, success: Schema.Struct({ run: LabRunView }), error: ApiErrors }),
    HttpApiEndpoint.post('create', '/lab', {
      payload: LabBody,
      success: Schema.Struct({ id: Schema.String, run: Schema.NullOr(LabRunView) }).pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
  )
  .middleware(Access)
  .annotateMerge(OpenApi.annotations({ title: 'Lab', description: 'One prompt on both models side by side.' })) {}

export class ReimagineApi extends HttpApiGroup.make('reimagine')
  .add(
    HttpApiEndpoint.get('list', '/reimagine', { success: Schema.Struct({ reimaginings: Schema.Array(ReimagineView) }) }),
    HttpApiEndpoint.get('get', '/reimagine/:id', { params: id, success: Schema.Struct({ reimagining: ReimagineView }), error: ApiErrors }),
    HttpApiEndpoint.post('create', '/reimagine', {
      payload: ReimagineForm,
      success: Schema.Struct({ id: Schema.String, reimagining: Schema.NullOr(ReimagineView) }).pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
  )
  .middleware(Access)
  .annotateMerge(OpenApi.annotations({ title: 'Reimagine', description: 'An old image remade with today’s models.' })) {}

export class DarkroomApi extends HttpApiGroup.make('darkroom')
  .add(
    HttpApiEndpoint.get('list', '/darkroom', { success: DarkroomView }),
    HttpApiEndpoint.post('create', '/darkroom', {
      payload: DarkroomBody,
      success: Schema.Struct({ id: Schema.String, creation: Schema.NullOr(CreationView) }).pipe(HttpApiSchema.status(202)),
      error: ApiErrors,
    }),
    HttpApiEndpoint.post('cancel', '/darkroom/:id/cancel', { params: id, success: Schema.Struct({ creation: CreationView }), error: ApiErrors }),
  )
  .middleware(Access)
  .annotateMerge(
    OpenApi.annotations({
      title: 'Darkroom',
      description:
        "Slow images made on the mesh, a network of ordinary computers. A new one waits in the mesh's queue until a machine takes it, so it takes minutes; poll the list (or the creation) until it is done. Each finished image carries the machine's signed receipt.",
    }),
  ) {}

export class ImagesApi extends HttpApiGroup.make('images')
  .add(
    HttpApiEndpoint.get('get', '/images/:id', {
      params: id,
      query: { v: Schema.optional(Schema.String), download: Schema.optional(Schema.String) },
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array({ contentType: 'image/*' })),
      error: ApiErrors,
    }),
  )
  .annotateMerge(OpenApi.annotations({ title: 'Images', description: 'Image bytes. They never change once saved, so they are cached for a year. `?v=thumb` gives the thumbnail.' })) {}

export class EvalsApi extends HttpApiGroup.make('evals')
  .add(HttpApiEndpoint.get('latest', '/evals/latest', { success: Schema.Struct({ report: Schema.NullOr(EvalReport) }) }))
  .middleware(Access)
  .annotateMerge(OpenApi.annotations({ title: 'Evals', description: 'The last eval report: text accuracy, time and cost for each routing policy.' })) {}

export class Api extends HttpApi.make('dream-study')
  .add(SessionApi)
  .add(CreationsApi)
  .add(ChatApi)
  .add(AlbumsApi)
  .add(BoardsApi)
  .add(LabApi)
  .add(ReimagineApi)
  .add(DarkroomApi)
  .add(ImagesApi)
  .add(EvalsApi)
  .middleware(Visitor)
  .middleware(Errors)
  .prefix('/api')
  .annotateMerge(
    OpenApi.annotations({
      title: 'Dream Study API',
      description: 'Routes each image prompt to a model that suits it, and reports the time and cost of every image.',
    }),
  ) {}
