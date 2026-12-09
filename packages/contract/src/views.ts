// What the API sends back, as Schemas: the server encodes its answers with them and the typed
// client decodes with them, so both sides agree on every field. Dates travel as ISO strings.

import { Schema } from 'effect';
import { Marks } from './marks';

/** `darkroom`: made on the mesh (Darkroom), not on fal. */
export const CreationKind = Schema.Literals(['create', 'reimagine', 'lab', 'seed', 'darkroom']);
export type CreationKind = typeof CreationKind.Type;

export const CreationStatus = Schema.Literals(['routing', 'running', 'done', 'failed', 'blocked']);
export type CreationStatus = typeof CreationStatus.Type;

/** What the person picked: Auto lets the router decide. */
export const ModelChoice = Schema.Literals(['auto', 'fast', 'best']);
export type ModelChoice = typeof ModelChoice.Type;

/** Who decided the model. */
export const RouteSource = Schema.Literals(['user', 'rules', 'classifier', 'lab', 'seed']);
export type RouteSource = typeof RouteSource.Type;

export const ProviderId = Schema.Literals(['singular', 'fal']);

const ImageUrls = Schema.Struct({ url: Schema.String, thumbUrl: Schema.String });

/**
 * Where a Darkroom image is: the prompt being checked, waiting in the mesh's queue for a machine,
 * developing on one, or finished (done, failed or cancelled).
 */
export const DarkroomStage = Schema.Literals(['checking', 'waiting', 'developing', 'done', 'failed', 'cancelled']);
export type DarkroomStage = typeof DarkroomStage.Type;

/** A mesh receipt: the node that made the image and its signature over the output, as Darkroom checked them. */
export const DarkroomReceipt = Schema.Struct({
  nodeId: Schema.String,
  outputHash: Schema.String,
  signature: Schema.String,
  startedAt: Schema.String,
  completedAt: Schema.String,
  /** The signature is the node's, over this output. */
  verified: Schema.Boolean,
  /** The node is on this app's list of trusted machines (true when there is no list). */
  trusted: Schema.Boolean,
});
export type DarkroomReceipt = typeof DarkroomReceipt.Type;

/** A Darkroom image's progress on the mesh. */
export const DarkroomInfo = Schema.Struct({
  stage: DarkroomStage,
  /** The mesh's job id, once the job is queued there. */
  jobId: Schema.NullOr(Schema.String),
  /** How many machines have taken the job; more than one means a machine went quiet and it moved. */
  attempts: Schema.Number,
  /** The machine working on it now, or the one that made it, when the mesh says. */
  nodeId: Schema.NullOr(Schema.String),
  /** Jobs ahead of it in the queue, when the mesh says. */
  queuePosition: Schema.NullOr(Schema.Number),
  /** What ran: the model, its seed and how long it took on the machine. Null until it is done. */
  model: Schema.NullOr(Schema.String),
  seed: Schema.NullOr(Schema.Number),
  nodeMs: Schema.NullOr(Schema.Number),
  /** The mesh task it ran as: `image`, or `echo` (a stand-in that makes a placeholder). */
  task: Schema.String,
  /** When Darkroom gives up on it. */
  deadlineAt: Schema.String,
  receipt: Schema.NullOr(DarkroomReceipt),
});
export type DarkroomInfo = typeof DarkroomInfo.Type;

/**
 * What a look at a finished image found, judged against what was asked for: still being checked, nothing
 * wrong, a flaw, or not checked (the check failed, its budget was used up, or it never answered).
 */
export const ImageCheckState = Schema.Literals(['checking', 'clean', 'flawed', 'unchecked']);
export type ImageCheckState = typeof ImageCheckState.Type;

/** Why an image was not checked: the check failed, the chat model's budget was used up, or it never answered. */
export const UncheckedWhy = Schema.Literals(['failed', 'budget', 'stale']);
export type UncheckedWhy = typeof UncheckedWhy.Type;

export const ImageCheck = Schema.Struct({
  state: ImageCheckState,
  /** Who looked: the chat agent, which checks the one image a message makes, or the small critic model, which checks the rest. */
  by: Schema.Literals(['agent', 'critic']),
  /** When flawed: what is wrong, in a few words in the visitor's language, such as "the sign reads OPNE instead of OPEN". */
  flaw: Schema.NullOr(Schema.String),
  /** When flawed: an edit can fix it, and the visitor can ask for it (POST /creations/:id/fix). */
  canFix: Schema.Boolean,
  /** The creation that fixes it, once one was asked for. */
  fixedBy: Schema.NullOr(Schema.String),
  /** When unchecked: why. */
  why: Schema.NullOr(UncheckedWhy),
});
export type ImageCheck = typeof ImageCheck.Type;

/** The tools for a finished image: a bigger copy, or the subject cut out. */
export const ImageToolId = Schema.Literals(['upscale', 'cutout']);

/** What a tool made an image from. */
export const ToolInfo = Schema.Struct({
  kind: ImageToolId,
  /** The creation it was made from, or null for a photo the visitor sent. */
  of: Schema.NullOr(Schema.String),
  /** The size of the image it was made from. */
  fromWidth: Schema.Number,
  fromHeight: Schema.Number,
});
export type ToolInfo = typeof ToolInfo.Type;

/** One image render, as pages show it. */
export const CreationView = Schema.Struct({
  id: Schema.String,
  kind: CreationKind,
  status: CreationStatus,
  prompt: Schema.String,
  finalPrompt: Schema.String,
  style: Schema.Struct({ id: Schema.String, name: Schema.String }),
  aspect: Schema.String,
  requested: ModelChoice,
  model: Schema.NullOr(Schema.Struct({ id: Schema.String, label: Schema.String, maker: Schema.String, tier: Schema.String, provider: ProviderId })),
  /** The photo an edit started from. */
  source: Schema.NullOr(ImageUrls),
  /** Reimagine from the image: what the critic asked the edit model to fix. */
  fixes: Schema.NullOr(Schema.Array(Schema.String)),
  routeReason: Schema.NullOr(Schema.String),
  routeSource: Schema.NullOr(RouteSource),
  costUsd: Schema.Number,
  estimateUsd: Schema.Number,
  renderMs: Schema.NullOr(Schema.Number),
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  /** The server's clock when it answered, so a page can show elapsed time without trusting its own. */
  now: Schema.String,
  /** Typical seconds for this model, from recent renders once there are enough. */
  expectedSeconds: Schema.NullOr(Schema.Tuple([Schema.Number, Schema.Number])),
  image: Schema.NullOr(Schema.Struct({ url: Schema.String, thumbUrl: Schema.String, width: Schema.Number, height: Schema.Number })),
  error: Schema.NullOr(Schema.String),
  featured: Schema.Boolean,
  notes: Schema.Array(Schema.String),
  /** Made by the browser asking. */
  mine: Schema.Boolean,
  /** An edit of a marked area: the marks on the source image. Optional, so a backend from before marks still fits. */
  marks: Schema.optional(Schema.NullOr(Marks)),
  /** Running, but fal has not started on it yet (it is waiting for the model to start). Optional, for older backends. */
  waiting: Schema.optional(Schema.Boolean),
  /** Darkroom images: their progress on the mesh. Optional, for older backends. */
  darkroom: Schema.optional(Schema.NullOr(DarkroomInfo)),
  /** Fictional characters and brands the prompt names, as the classifier read it: the image is made, with a note to check the rights. Optional, for older backends. */
  named: Schema.optional(Schema.Array(Schema.String)),
  /**
   * A new image drawn from reference images: the pictures the model got with the prompt, in the order
   * sent ("image 1" first), each with its role (a ReferenceRole in boards.ts, such as `product` or
   * `lighting`) and a few words on what it is. Optional, for older backends.
   */
  references: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct({ url: Schema.String, thumbUrl: Schema.String, role: Schema.String, label: Schema.NullOr(Schema.String) })))),
  /**
   * A finished image checked against what was asked for; null when it was never checked (made before
   * checks, a seed, or not finished). Optional, for older backends.
   */
  check: Schema.optional(Schema.NullOr(ImageCheck)),
  /**
   * Made by a tool from another image, with no prompt: `upscale` (twice the size) or `cutout` (the
   * subject on a transparent background, a PNG), with the creation it was made from (null for a
   * photo) and that image's size. Optional, for older backends.
   */
  tool: Schema.optional(Schema.NullOr(ToolInfo)),
});
export type CreationView = typeof CreationView.Type;

/** The Darkroom page: the visitor's Darkroom images, newest first, and whether the mesh is connected. */
export const DarkroomView = Schema.Struct({
  /** The server has a mesh address and key, so new images can be sent. */
  open: Schema.Boolean,
  /** How long Darkroom waits for an image before it gives up, in seconds. */
  timeoutSeconds: Schema.Number,
  creations: Schema.Array(CreationView),
});
export type DarkroomView = typeof DarkroomView.Type;

/** An old image next to its remake. */
export const ReimagineView = Schema.Struct({
  id: Schema.String,
  featured: Schema.Boolean,
  mine: Schema.Boolean,
  original: Schema.Struct({
    url: Schema.String,
    thumbUrl: Schema.String,
    width: Schema.Number,
    height: Schema.Number,
    prompt: Schema.String,
    source: Schema.String,
    note: Schema.NullOr(Schema.String),
  }),
  after: CreationView,
  createdAt: Schema.String,
});
export type ReimagineView = typeof ReimagineView.Type;

/** One prompt on both models side by side. */
export const LabRunView = Schema.Struct({
  id: Schema.String,
  prompt: Schema.String,
  presetId: Schema.NullOr(Schema.String),
  autoPick: Schema.NullOr(Schema.Struct({ model: Schema.String, reason: Schema.String, source: Schema.String })),
  note: Schema.NullOr(Schema.String),
  featured: Schema.Boolean,
  mine: Schema.Boolean,
  createdAt: Schema.String,
  /** Runs from the 2026-12-04 comparison also carry the image the Dream app made. */
  dream: Schema.NullOr(
    Schema.Struct({ url: Schema.String, thumbUrl: Schema.String, seconds: Schema.String, style: Schema.String, capturedAt: Schema.String }),
  ),
  lanes: Schema.Array(CreationView),
});
export type LabRunView = typeof LabRunView.Type;

export const AlbumSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  count: Schema.Number,
  cover: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  /** With `?creationId=`: whether the album holds that creation. */
  has: Schema.optional(Schema.Boolean),
});
export type AlbumSummary = typeof AlbumSummary.Type;

export const AlbumView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  createdAt: Schema.String,
  items: Schema.Array(CreationView),
});
export type AlbumView = typeof AlbumView.Type;

// ---------- moodboards ----------

/** One pin on a board: an image (made here, or a reference the visitor uploaded) or a written note. */
export const BoardPinView = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(['image', 'note']),
  /** A PinTag for images (boards.ts), `note` for notes. */
  tag: Schema.String,
  /** Images: what it brings to the board, in a sentence. Notes: the text after the first sentence. Null while a reference is being read, or when it could not be. */
  caption: Schema.NullOr(Schema.String),
  /** Notes: the first sentence, shown as the note's title. */
  title: Schema.NullOr(Schema.String),
  /** The pin the agent leans on most. At most one per board. */
  hero: Schema.Boolean,
  image: Schema.NullOr(Schema.Struct({ url: Schema.String, thumbUrl: Schema.String, width: Schema.Number, height: Schema.Number })),
  /** Images made here: the creation, for its page. */
  creationId: Schema.NullOr(Schema.String),
  /** Images made here: the model that made it ("FLUX 3.1 Fast"). */
  model: Schema.NullOr(Schema.String),
  /** A short line under the caption: "16:9 · Realistic", "4:5 · Reference". */
  meta: Schema.NullOr(Schema.String),
  /** A reference the agent is still reading. */
  reading: Schema.Boolean,
  /** Images: what it shows that new images keep (a PinSubject in boards.ts: product, character or place), or null when it lends only its look. Optional, for older backends. */
  subject: Schema.optional(Schema.NullOr(Schema.String)),
  /** Images: one of the few that go to the image model, as references, with each new image in a thread that uses the board. Optional, for older backends. */
  reference: Schema.optional(Schema.Boolean),
  createdAt: Schema.String,
});
export type BoardPinView = typeof BoardPinView.Type;

/** A board in a list: its name, how many pins, and the hero's (or the latest image's) thumbnail. */
export const BoardSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  pins: Schema.Number,
  cover: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
  /** With `?creationId=`: the pin that holds that creation on this board, or null. */
  pinId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type BoardSummary = typeof BoardSummary.Type;

/** A thread on Create that uses a board. */
export const BoardThread = Schema.Struct({ id: Schema.Number, title: Schema.String });
export type BoardThread = typeof BoardThread.Type;

/** A whole board, its pins hero first and then the newest first. */
export const BoardView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  /** No longer shown or used (the Influence and Palette selectors were taken out); still sent so an older page reads it. */
  influence: Schema.Number,
  /** No longer shown or used, like `influence`. */
  paletteLocked: Schema.Boolean,
  /** Up to five colours from the board's images, as #rrggbb, darkest first. */
  palette: Schema.Array(Schema.String),
  pins: Schema.Array(BoardPinView),
  /** The threads that use this board, the latest first. */
  threads: Schema.Array(BoardThread),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type BoardView = typeof BoardView.Type;

/** The board a thread uses, as Create shows it. */
export const ChatBoard = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  palette: Schema.Array(Schema.String),
  /** How many of the board's images go to the image model with each new image. Optional, for older backends. */
  references: Schema.optional(Schema.Number),
});
export type ChatBoard = typeof ChatBoard.Type;

export const ProviderBudget = Schema.Struct({
  spentUsd: Schema.Number,
  capUsd: Schema.Number,
  /** What can still be spent: the daily cap or the total cap, whichever runs out first. */
  leftUsd: Schema.Number,
  totalSpentUsd: Schema.Number,
  totalCapUsd: Schema.Number,
});
export type ProviderBudget = typeof ProviderBudget.Type;

/**
 * fal's budget at the top level, which pays for every image. `photos` repeats it (older pages show
 * it as the photo edit budget), or is null when the server has no fal key.
 * `messages` is Singular's, which pays for the chat calls; optional so a page can read an older backend.
 */
export const Budget = Schema.Struct({
  ...ProviderBudget.fields,
  resetsAt: Schema.String,
  photos: Schema.NullOr(ProviderBudget),
  messages: Schema.optional(ProviderBudget),
});
export type Budget = typeof Budget.Type;

/** The browser asking: whether it can create. */
export const Session = Schema.Struct({ unlocked: Schema.Boolean });
export type Session = typeof Session.Type;

/** What the server is set up with, for pages that explain the limits. */
export const Settings = Schema.Struct({
  /** The server has a fal key, so it can make images and take photos. */
  photos: Schema.Boolean,
  /** Singular's caps (chat calls). */
  dailyCapUsd: Schema.Number,
  totalCapUsd: Schema.Number,
  /** fal's caps (every image). */
  falDailyCapUsd: Schema.Number,
  falTotalCapUsd: Schema.Number,
  hourlyImageLimit: Schema.Number,
  routerModel: Schema.String,
  repoUrl: Schema.String,
});
export type Settings = typeof Settings.Type;

export const Ok = Schema.Struct({ ok: Schema.Boolean });

// ---------- chat ----------

/** The three chips under the chat bar. */
export const ChatChips = Schema.Struct({ styleId: Schema.String, aspect: Schema.String, model: ModelChoice });
export type ChatChips = typeof ChatChips.Type;

/** The one-tap button on an image turn that takes the other reading of the message. */
export const ChatAlternative = Schema.Struct({
  action: Schema.Literals(['create', 'edit']),
  /** "Edit the lighthouse instead" or "Make a new image instead". */
  label: Schema.String,
  /** The visitor's message, sent again. */
  text: Schema.String,
  /** The image to edit, for an edit. */
  targetId: Schema.NullOr(Schema.String),
});
export type ChatAlternative = typeof ChatAlternative.Type;

/** The web search the agent ran before writing a prompt: its query and the first few pages it read. */
export const ChatResearch = Schema.Struct({
  /** As the agent wrote it ("Dune 2021 film visual style"). */
  query: Schema.String,
  sources: Schema.Array(Schema.Struct({ title: Schema.String, url: Schema.String })),
});
export type ChatResearch = typeof ChatResearch.Type;

/** Marks a visitor drew with a message, and the image they are on, for showing them in the bubble. */
export const ChatMarked = Schema.Struct({ image: ImageUrls, width: Schema.Number, height: Schema.Number, marks: Marks });
export type ChatMarked = typeof ChatMarked.Type;

/** One route of a set of directions: its name, the thought behind it, its image, and whether the thread follows it. */
export const ChatDirection = Schema.Struct({
  name: Schema.String,
  idea: Schema.String,
  creation: CreationView,
  picked: Schema.Boolean,
  /** The agent would go with this one. Optional, like the two below, for backends from before them. */
  recommended: Schema.optional(Schema.Boolean),
  /** With `recommended`: why, in one sentence. */
  why: Schema.optional(Schema.String),
  /** The route at a glance: its colours as hex codes, and its light, composition and lettering in a few words each. */
  spec: Schema.optional(
    Schema.Struct({
      palette: Schema.Array(Schema.String),
      light: Schema.String,
      composition: Schema.String,
      type: Schema.String,
    }),
  ),
});
export type ChatDirection = typeof ChatDirection.Type;

/** One message in the visitor's conversation with the image agent. */
export const ChatMessageView = Schema.Struct({
  id: Schema.String,
  role: Schema.Literals(['user', 'agent']),
  text: Schema.String,
  createdAt: Schema.String,
  /** Agent messages: what the agent did. */
  action: Schema.NullOr(Schema.Literals(['create', 'edit', 'settings', 'answer'])),
  /** User messages: the settings the message used, as a short line ("Realistic · 1:1 · Auto"). */
  note: Schema.NullOr(Schema.String),
  /** User messages: the photo sent with it. */
  photo: Schema.NullOr(ImageUrls),
  /** Agent messages: the image it started. */
  creation: Schema.NullOr(CreationView),
  /** Agent messages with an image: one to three words for what it shows ("lighthouse"). */
  subject: Schema.NullOr(Schema.String),
  alternative: Schema.NullOr(ChatAlternative),
  /** Agent messages: the web search behind the prompt, if the agent ran one. Optional, so a backend from before search still fits. */
  research: Schema.optional(Schema.NullOr(ChatResearch)),
  /** User messages: the marks sent with it, on the image they were drawn on. Optional, so a backend from before marks still fits. */
  marked: Schema.optional(Schema.NullOr(ChatMarked)),
  /**
   * Agent messages that explored a brief: the routes, side by side. `action` is "create" for these and
   * `creation` is null. Optional, so a backend from before directions still fits.
   */
  directions: Schema.optional(Schema.NullOr(Schema.Array(ChatDirection))),
  /** With `directions`: the set is takes of one change to an image or a photo, not routes of a brief. Optional, for older backends. */
  takes: Schema.optional(Schema.Boolean),
  /**
   * Agent messages that ask the visitor something before making anything: the answers to tap, each
   * sent as a message as it is. `action` is "answer" for these. Optional, for older backends.
   */
  options: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  /** Agent messages: what the agent did before answering, in short lines ("Looked at the lighthouse image"). Optional, for older backends. */
  steps: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  /**
   * Agent messages of a turn still working: what it is doing now ("Checking the fox image"). The
   * text is empty until it ends; `creation` can show the image while it renders. Optional, for older backends.
   */
  working: Schema.optional(Schema.NullOr(Schema.String)),
});
export type ChatMessageView = typeof ChatMessageView.Type;

/**
 * The visitor's conversation, oldest first, the follow-ups for the latest image (empty before the
 * first) and the chips as the last message left them (null before the first message).
 */
export const ChatView = Schema.Struct({
  messages: Schema.Array(ChatMessageView),
  suggestions: Schema.Array(Schema.String),
  chips: Schema.optional(Schema.NullOr(ChatChips)),
  /** Which of the visitor's threads this is. Optional, so a backend from before threads still fits. */
  thread: Schema.optional(Schema.Number),
  /** The moodboard this thread uses. Optional, so a backend from before boards still fits. */
  board: Schema.optional(Schema.NullOr(ChatBoard)),
});
export type ChatView = typeof ChatView.Type;

/** One of the visitor's threads in the list beside the chat: its first message as the title, and when it last moved. */
export const ChatThread = Schema.Struct({
  id: Schema.Number,
  title: Schema.String,
  updatedAt: Schema.String,
});
export type ChatThread = typeof ChatThread.Type;

/** What sending a message returns: both new messages, the chips to show from now on, and the follow-ups. */
export const ChatSent = Schema.Struct({
  user: ChatMessageView,
  /** The turn's last agent message. */
  agent: ChatMessageView,
  /**
   * Agent messages of the same turn before `agent`, oldest first: the image the agent fixed, when it
   * checked what it made and fixed it. Optional, for backends from before the loop.
   */
  earlier: Schema.optional(Schema.Array(ChatMessageView)),
  creationId: Schema.NullOr(Schema.String),
  chips: ChatChips,
  suggestions: Schema.Array(Schema.String),
  /** The thread the message went to. Optional, so a backend from before threads still fits. */
  thread: Schema.optional(Schema.Number),
  /** The turn is still working (a live send): poll GET /chat/turn with the user message's id until this is gone. */
  working: Schema.optional(Schema.Boolean),
});
export type ChatSent = typeof ChatSent.Type;
