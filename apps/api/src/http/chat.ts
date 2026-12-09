// The chat on the Create screen: threads of conversation with the image agent, kept per browser
// (a thread is a `conversation` number on the visitor's rows). A message is
// checked against every limit before anything is spent, stored, read by the agent (one call), and
// then makes at most one image through the same path as the Create button: createCreation, so
// routing, the classifier's safety check, the caps and Jobs all apply as before. When the agent
// asks for a web search, the server runs one (search.ts) and asks the agent again with the results.
// The one exception to "one image" is a set of directions: two or three routes of one brief, each
// its own creation through the same path, with the limits checked for the whole set first. Going
// with a route (`pick`) renders nothing and calls no model: it is stored on the message, and the
// agent is told the route with every later message in the thread. A set can also be takes of one
// change to an image or a photo, each an edit. The agent can ask the visitor one question first
// (stored as an "ask" message with answers to tap; nothing is made), and it can take a step before
// its final answer: a web search, or a look at one of the visitor's images. The server runs those
// steps in a short loop, at most MAX_STEPS extra agent calls per message, all counted in the caps.
// A new image in a thread is drawn from reference images when it has any (references.ts): an image
// the agent names for it ("reference"), the subjects and look pins of the thread's board, and the
// image of the route the thread follows. The caps count each of them before anything is spent.
// When the answer makes one image on a fast model, the loop goes on after it: the server waits for
// the render, shows it to the agent, and the agent writes the reply from what it saw (check.ts).
// When the image misses the message in a way an edit can fix, the server makes that fix once and
// shows it to the agent too; the fix is a second agent message in the turn, with its own image.
// Every step runs only while the message has time for it (AGENT_DEADLINE_MS) and room under the caps.
// A live send returns as soon as the message is stored, with the agent's message marked as working:
// the turn runs on as a fiber in Jobs and writes each step to that message, and the page polls it
// (GET /chat/turn) until it ends. Without `live` the request waits for the whole turn.
// A tool (Upscale 2x, Cut out) runs on an image with no prompt: tapped on an image (`tool`), it calls
// no agent and its image is the reply; asked for in words, it is the agent's answer ("tool").

import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, max } from 'drizzle-orm';
import { Cause, Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Api, CurrentVisitor, type ChatForm } from '@dream-study/contract/api';
import { closestAspect, isAspect, type AspectId } from '@dream-study/contract/aspect';
import { describeMarks, pointCount, type Marks, type Region } from '@dream-study/contract/marks';
import { anyModel, MAX_REFERENCES, type ImageTool } from '@dream-study/contract/models';
import { getStyle } from '@dream-study/contract/styles';
import type { ChatChips as ChipsView, ChatMessageView, ChatThread, ModelChoice } from '@dream-study/contract/views';
import { createCreation, estimateFor, imagesOff, photosEnabled, spendFor, startTool, type Marked, type ToolSource, type Who } from '../actions';
import {
  agentEstimateUsd,
  AGENT_HISTORY,
  areaOnly,
  CHECK_TYPICAL_MS,
  DIRECTIONS,
  fallbackPlan,
  FIX_MIN_WAIT_MS,
  MAX_STEPS,
  oneOfOffered,
  refusedPlan,
  LIVE_RENDER_WAIT_MS,
  RENDER_WAIT_MS,
  renderWaitMs,
  runAgent,
  stepTimeoutMs,
  subjectFromPrompt,
  type AgentContext,
  type AgentImage,
  type AgentPlan,
  type AgentReference,
  type AgentTurn,
  type ChatChips,
  type DirectionSpec,
  type EditsState,
  type ShownImage,
} from '../agent';
import { boardBrief, boardReferences, chatBoard, getOwnBoard, setThreadBoard, threadBoard, type BoardBrief } from '../boards';
import { budget, checkLimits, checkMessageLimit, checkSpend } from '../budget';
import { CHECK_IMAGE_SIDE, checkEstimateUsd, runCheck, waitForRender, type Check } from '../check';
import { AppConfig } from '../config';
import { query, type Db } from '../db';
import { chatMessages, creations, images as imagesTable, type ChatMessage, type ChatMeta, type ChatSettings, type Creation, type Reference } from '../db/schema';
import { refuse, type Refusal } from '../errors';
import { imageUrls, loadImageBytes, previewUri } from '../images';
import { Jobs } from '../jobs';
import { AFTER_PICK, AFTER_TAKE, reply as replyIn, threadLang, type Lang } from '../lang';
import { getCreation } from '../queries';
import { markedWords } from '../router';
import { blockedMessage, checkPromptRules } from '../safety';
import { endWorking, STALE_TURN_MS, sweepStaleRendersSometimes } from '../startup';
import { ChatBody, decodeBody } from '../schemas';
import { searchState, webSearch, type Research, type SearchState } from '../search';
import { conversationRows, pickConversation, startThread, threadTitles } from '../threads';
import { describeReference, keepsSubject, threadReferences, type Candidate } from '../references';
import { reviewWhenDone, saveAgentCheck } from '../review';
import { readUpload, storeUpload } from '../uploads';
import { annotate, logReport } from '../tracing';
import { creationView } from '../views';
import { appHandlers } from './answer';
import { knownVisitorId, whoAsking } from './visitor';

/** A form field, with an empty one counted as missing. */
const field = (v: string | undefined) => (v === undefined || v === '' ? undefined : v);

const MODEL_WORD = { auto: 'Auto', fast: 'Fast', best: 'Best' } as const;

// ---------- reading the conversation ----------

/** How many threads the list beside the chat shows. */
const THREADS_SHOWN = 30;

/** The visitor's threads with at least one message, the latest first, each titled by its first message. */
const listThreads = Effect.fn('listThreads')(function* (visitorId: string) {
  const said = and(eq(chatMessages.visitorId, visitorId), inArray(chatMessages.role, ['user', 'agent']));
  const latest = max(chatMessages.createdAt);
  const rows = yield* query((db) =>
    db
      .select({ id: chatMessages.conversation, updatedAt: latest })
      .from(chatMessages)
      .where(said)
      .groupBy(chatMessages.conversation)
      .orderBy(desc(latest))
      .limit(THREADS_SHOWN),
  );
  if (rows.length === 0) return [];
  const titles = yield* threadTitles(visitorId, rows.map((r) => r.id));
  return rows.map(
    (r): ChatThread => ({ id: r.id, title: titles.get(r.id) || 'Untitled', updatedAt: (r.updatedAt instanceof Date ? r.updatedAt : new Date(String(r.updatedAt))).toISOString() }),
  );
});

/** The creations a row started: its one image, or the images of its set of directions. */
const startedBy = (r: Pick<ChatMessage, 'creationId' | 'meta'>): string[] => [...(r.creationId ? [r.creationId] : []), ...(r.meta?.directions?.map((d) => d.creationId) ?? [])];

/** One image of a set: a route of a brief, or (`take`) one way to carry out a change. */
type Route = { creationId: string; name: string; idea: string; take?: boolean; spec?: DirectionSpec };

/** An image of one of the conversation's sets, by its creation. */
function routeOf(rows: ChatMessage[], creationId: string): Route | null {
  for (const r of rows) {
    const d = r.role === 'agent' ? r.meta?.directions?.find((x) => x.creationId === creationId) : undefined;
    if (d) return { ...d, take: !!r.meta?.takesOf };
  }
  return null;
}

/** What the visitor's latest pick names: a route or a take, or null. With `routesOnly`, the latest pick of a route. */
function chosenRoute(rows: ChatMessage[], routesOnly = false): Route | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const pick = rows[i].role === 'user' ? rows[i].meta?.pick : undefined;
    const route = pick ? routeOf(rows, pick) : null;
    if (route && !(routesOnly && route.take)) return route;
    if (pick && !routesOnly) return route;
  }
  return null;
}

/** The route the thread follows: the latest one the visitor went with. A take picked since does not end it. */
const followedRoute = (rows: ChatMessage[]) => chosenRoute(rows, true);

/**
 * How many images the visitor wants per request, for the agent: the size of the thread's last
 * request once it has one, "asked" when the agent has put the question, "unasked" before. A set the
 * agent offered on its own says nothing about that: after one, it is "offered" (one image unless
 * the message asks for more), so the thread doesn't make three of everything from then on.
 */
export function countState(rows: ReadonlyArray<Pick<ChatMessage, 'role' | 'action' | 'creationId' | 'meta'>>): number | 'asked' | 'unasked' | 'offered' {
  const last = [...rows].reverse().find((r) => r.role === 'agent' && startedBy(r).length > 0);
  if (last) return last.meta?.offered ? 'offered' : startedBy(last).length;
  return rows.some((r) => r.role === 'agent' && r.action === 'ask') ? 'asked' : 'unasked';
}

/** Whether the thread's latest images are a set of directions with no route picked from it. */
function openSet(rows: ChatMessage[], chosen: Route | null): boolean {
  const last = [...rows].reverse().find((r) => r.role === 'agent' && startedBy(r).length > 0);
  const set = last?.meta?.directions;
  return !!set && set.length > 0 && !set.some((d) => d.creationId === chosen?.creationId);
}

const creationsById = (ids: string[]) =>
  ids.length === 0
    ? Effect.succeed(new Map<string, Creation>())
    : query((db) => db.select().from(creations).where(inArray(creations.id, ids))).pipe(Effect.map((rows) => new Map(rows.map((c) => [c.id, c]))));

/** What the agent knows about an image. */
function agentImage(c: Creation, subject: string | undefined): AgentImage {
  return {
    id: c.id,
    subject: subject || subjectFromPrompt(c.prompt),
    // A tool sends no prompt: the one its image was made from says what it shows.
    prompt: c.meta?.tool ? c.prompt : c.finalPrompt,
    styleId: c.styleId ?? 'none',
    aspect: c.aspect,
    model: anyModel(c.model)?.label ?? null,
    status: c.status,
    ready: c.status === 'done' && !!c.imageId,
    // An edit of a marked area can be redone on the same marks.
    ...(c.meta?.region ? { marked: { object: c.meta.region.object ?? null, ...(c.meta.region.erase ? { erase: true } : {}) } } : {}),
    // An upscale or a cut-out, and its size, so the agent knows which tool can still run on it.
    ...(c.meta?.tool ? { tool: c.meta.tool.kind, ...(c.meta.tool.keep ? { keep: c.meta.tool.keep } : {}) } : {}),
    ...(c.width && c.height ? { size: { width: c.width, height: c.height } } : {}),
  };
}

/** The size of stored images, by id. */
const imageSizes = (ids: string[]) =>
  ids.length === 0
    ? Effect.succeed(new Map<string, { width: number; height: number }>())
    : query((db) => db.select({ id: imagesTable.id, width: imagesTable.width, height: imagesTable.height }).from(imagesTable).where(inArray(imagesTable.id, ids))).pipe(
        Effect.map((rows) => new Map(rows.map((r) => [r.id, { width: r.width, height: r.height }]))),
      );

/**
 * The photos sent in a conversation, as the agent knows them: "photo-1", "photo-2" in the order
 * they were sent, each with the agent's words for it, so a later message can edit one again.
 * Keyed by the user row that carried it.
 */
const conversationPhotos = Effect.fn('conversationPhotos')(function* (rows: ChatMessage[]) {
  const sent = rows.filter((r) => r.role === 'user' && r.meta?.photoImageId);
  const sizes = yield* imageSizes(sent.map((r) => r.meta!.photoImageId!));
  const out = new Map<string, AgentImage>();
  sent.forEach((r, i) => {
    const imageId = r.meta!.photoImageId!;
    const size = sizes.get(imageId);
    if (!size) return;
    out.set(r.id, {
      id: `photo-${i + 1}`,
      subject: r.meta?.photoSubject || 'photo',
      prompt: '',
      styleId: 'none',
      aspect: closestAspect(size.width, size.height),
      model: null,
      status: 'done',
      ready: true,
      photoImageId: imageId,
      size,
    });
  });
  return out;
});

/**
 * One of the visitor's images as the agent gets to see it: a small copy of a photo they sent or
 * of an image the app made. Null when its bytes are gone or can't be read.
 */
const showImage = Effect.fn('showImage')(function* (image: AgentImage, why: ShownImage['why']) {
  const stored = image.photoImageId ?? (yield* getCreation(image.id))?.imageId ?? null;
  return stored ? yield* showStored(stored, image.id, image.subject, why) : null;
});

/** A small copy of a stored image for the agent, under the id and words the agent knows it by. */
const showStored = Effect.fn('showStored')(function* (imageId: string, id: string, subject: string, why: ShownImage['why']) {
  const bytes = yield* loadImageBytes(imageId);
  if (!bytes) return null;
  const uri = yield* previewUri(bytes).pipe(Effect.orElseSucceed(() => null));
  return uri ? ({ id, subject, uri, why } satisfies ShownImage) : null;
});

/**
 * The image the agent named to draw a new one from, as a reference to send: the photo sent with
 * the message, an earlier photo, or one of the visitor's finished images, with a few words on it.
 * Null when it names none of those.
 */
function namedCandidate(
  ref: AgentReference,
  from: { stored: string | null; photoSubject: string | null; photos: AgentImage[]; byId: Map<string, Creation>; imageFor: Map<string, AgentImage>; visitorId: string },
): Candidate | null {
  const at = (imageId: string | null | undefined, label: string | null): Candidate | null =>
    imageId ? { imageId, role: ref.role, label, ...(keepsSubject(ref.role) ? { key: ref.role } : {}) } : null;
  if (ref.id === 'photo') return at(from.stored, from.photoSubject);
  const photo = from.photos.find((p) => p.id === ref.id);
  if (photo) return at(photo.photoImageId, photo.subject);
  const made = from.byId.get(ref.id);
  if (!made || made.visitorId !== from.visitorId || made.status !== 'done') return null;
  return at(made.imageId, from.imageFor.get(made.id)?.subject ?? null);
}

/** The settings line under a user message, from the reply to it. */
function noteFor(reply: ChatMessage | undefined, subjects: Map<string, string>, marked: boolean): string | null {
  if (!reply?.settings) return null;
  const set = reply.meta?.directions?.length ?? 0;
  if (!reply.creationId && set === 0) return null;
  const style = getStyle(reply.settings.styleId);
  if (set > 0 && reply.meta?.takesOf) {
    const of = reply.meta.takesOf === 'photo' ? 'your photo' : `the ${subjects.get(reply.meta.takesOf) || 'earlier image'}`;
    return `${set} ${set === 1 ? 'take' : 'takes'} of ${of}`;
  }
  if (set > 0) return `${set} ${set === 1 ? 'direction' : 'directions'} · ${style.name} · ${reply.settings.aspect} · ${MODEL_WORD[reply.settings.model] ?? 'Auto'}`;
  if (reply.action === 'edit') {
    const target = reply.meta?.targetId ? `the ${subjects.get(reply.meta.targetId) || 'earlier image'}` : 'your photo';
    if (reply.meta?.tool) return `${reply.meta.tool === 'upscale' ? 'Upscale 2x' : 'Cut-out'} of ${target}`;
    if (marked) return `Edit of ${target} · marked area`;
    return style.id === 'none' ? `Edit of ${target}` : `Edit of ${target} · ${style.name}`;
  }
  return `${style.name} · ${reply.settings.aspect} · ${MODEL_WORD[reply.settings.model] ?? 'Auto'}`;
}

/** The marks a user message carried, on the image they were drawn on. */
function markedView(m: ChatMeta['marked']): ChatMessageView['marked'] {
  const urls = m ? imageUrls(m.imageId) : null;
  return m && urls ? { image: urls, width: m.width, height: m.height, marks: m.marks } : null;
}

/** The pages' view of a conversation. */
const chatViews = Effect.fn('chatViews')(function* (rows: ChatMessage[], visitorId: string) {
  const byId = yield* creationsById(rows.flatMap(startedBy));
  const subjects = new Map<string, string>();
  for (const r of rows) {
    if (r.creationId) subjects.set(r.creationId, r.meta?.subject || subjectFromPrompt(byId.get(r.creationId)?.prompt ?? ''));
    for (const d of r.meta?.directions ?? []) subjects.set(d.creationId, d.name);
  }
  const chosen = chosenRoute(rows);
  const followed = followedRoute(rows);
  const picked = (id: string) => chosen?.creationId === id || followed?.creationId === id;
  // Only the latest question can still be answered with a tap.
  const lastId = rows[rows.length - 1]?.id;
  // A fix is a second answer to the same message; the note under the message is about the first.
  const replies = new Map(rows.filter((r) => r.role === 'agent' && r.meta?.replyTo && !r.meta.fixOf).map((r) => [r.meta!.replyTo!, r]));
  const texts = new Map(rows.filter((r) => r.role === 'user').map((r) => [r.id, r.text]));

  return yield* Effect.forEach(rows, (r) =>
    Effect.gen(function* () {
      const c = r.creationId ? byId.get(r.creationId) : undefined;
      const alt = r.role === 'agent' ? r.meta?.alternative : null;
      const altTarget = r.meta?.alternativeTargetId ?? null;
      const set = r.role === 'agent' ? (r.meta?.directions ?? []) : [];
      const directions = yield* Effect.forEach(set, (d) =>
        Effect.gen(function* () {
          const made = byId.get(d.creationId);
          if (!made) return [];
          const pick = r.meta?.recommended?.creationId === d.creationId ? r.meta.recommended : null;
          return [
            {
              name: d.name,
              idea: d.idea,
              creation: yield* creationView(made, visitorId),
              picked: picked(d.creationId),
              ...(pick ? { recommended: true, ...(pick.why ? { why: pick.why } : {}) } : {}),
              ...(d.spec ? { spec: d.spec } : {}),
            },
          ];
        }),
      ).pipe(Effect.map((list) => list.flat()));
      // To pages from before them, which only know the four actions, a set reads as "create" and a question as "answer".
      const action = r.role === 'agent' ? (r.action === 'directions' ? 'create' : r.action === 'ask' ? 'answer' : (r.action ?? null)) : null;
      return {
        id: r.id,
        role: r.role === 'user' ? 'user' : 'agent',
        text: r.text,
        createdAt: r.createdAt.toISOString(),
        action,
        note: r.role === 'user' ? noteFor(replies.get(r.id), subjects, !!r.meta?.marked) : null,
        photo: r.role === 'user' ? imageUrls(r.meta?.photoImageId ?? null) : null,
        marked: r.role === 'user' ? markedView(r.meta?.marked) : null,
        creation: c ? yield* creationView(c, visitorId) : null,
        subject: c ? (subjects.get(c.id) ?? null) : null,
        research: r.role === 'agent' ? (r.meta?.research ?? null) : null,
        alternative:
          alt && r.meta?.replyTo && texts.has(r.meta.replyTo)
            ? {
                action: alt,
                label: alt === 'edit' ? `Edit the ${(altTarget && subjects.get(altTarget)) || 'last image'} instead` : 'Make a new image instead',
                text: texts.get(r.meta.replyTo)!,
                targetId: alt === 'edit' ? altTarget : null,
              }
            : null,
        directions: directions.length > 0 ? directions : null,
        takes: directions.length > 0 && !!r.meta?.takesOf,
        options: r.role === 'agent' && r.action === 'ask' && r.id === lastId && (r.meta?.options?.length ?? 0) > 0 ? r.meta!.options! : null,
        steps: r.role === 'agent' && (r.meta?.steps?.length ?? 0) > 0 ? r.meta!.steps! : null,
        working: r.role === 'agent' ? (r.meta?.working ?? null) : null,
      } satisfies ChatMessageView;
    }),
  );
});

/** The follow-ups for the latest image that has some; empty before the first image. */
function currentSuggestions(rows: ChatMessage[]): string[] {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    // A question waits for its answer: its own answers to tap take the place of the follow-ups.
    if (r.role === 'agent' && r.action === 'ask') return [];
    if (r.role === 'agent' && r.suggestions && r.suggestions.length > 0) return r.suggestions;
  }
  return [];
}

/** The chips as the latest message left them; null before the first. */
function currentChips(rows: ChatMessage[]): ChipsView | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r.role === 'agent' && r.meta?.chips) return r.meta.chips;
    if (r.role === 'user' && r.settings) return r.settings;
  }
  return null;
}

// ---------- checks ----------

/** An earlier image the visitor clicked: theirs, and finished. Anything else is refused before spending. */
const clickedImage = Effect.fn('clickedImage')(function* (id: string, visitorId: string) {
  const c = yield* getCreation(id);
  if (!c || c.visitorId !== visitorId) return yield* refuse(404, 'not_found', 'No such image to change.');
  if (c.status === 'routing' || c.status === 'running') return yield* refuse(409, 'busy', 'Wait for that image to finish first.');
  if (c.status !== 'done' || !c.imageId) return yield* refuse(409, 'invalid', 'That image has nothing to change. Pick one that finished.');
  return c;
});

/** Whether an edit could go ahead now: fal set up, and its budget and the limits leave room for one. */
const editsState = Effect.fn('editsState')(function* (who: Who, model: ChatChips['model'], marked: Marked | null) {
  if (!(yield* photosEnabled)) return 'off' satisfies EditsState;
  return yield* checkLimits({ ...who, spend: { fal: estimateFor(model, true, marked) }, images: 1 }).pipe(
    Effect.as<EditsState>('open'),
    Effect.catchTag('Refusal', () => Effect.succeed<EditsState>('used_up')),
  );
});

/** What `n` renders can cost at most, per provider. */
function times(spend: ReturnType<typeof spendFor>, n: number) {
  return { fal: (spend.fal ?? 0) * n, singular: (spend.singular ?? 0) * n };
}

/**
 * What a message can spend at most before the agent has picked: the agent calls (`agentUsd` each at
 * most), the checks of what it made (`checkUsd` each), and the images it may start, each counted at
 * the dearer of an edit and a new image drawn from `refs` references. A fix is one more image, held
 * when it starts (createCreation), so a message that has room for its image is never turned down for
 * a fix it may not need.
 */
function messageSpend(model: ChatChips['model'], photo: boolean, search: SearchState, marked: Marked | null, agentUsd: number, images = 1, checkUsd = 0, refs = 0) {
  const one = spendFor(model, photo || !!marked, marked);
  const drawn = refs > 0 && !marked ? spendFor(model, false, null, refs) : null;
  const image = times(drawn && (drawn.fal ?? 0) > (one.fal ?? 0) ? drawn : one, images);
  // The agent calls: one, one more after a search, and one more after a look at an image; then a
  // check of the image it made and a check of its fix.
  return { ...image, singular: image.singular + agentUsd * ((search === 'open' ? 2 : 1) + (marked ? 0 : 1)) + checkUsd * 2 };
}

/** The `marks` field of a form, as JSON; missing is null. */
/**
 * The area of an earlier marked edit, to be done again on that edit's own image: the same marks and
 * what they were on. It is a removal when the plan says so, unless the area must now show words.
 */
function redoneRegion(redone: Region, plan: Pick<AgentPlan, 'prompt' | 'erase'>, text: string): Region {
  const words = markedWords(plan.prompt, text, redone.words ?? []);
  return { marks: redone.marks, area: redone.area, object: redone.object, words, ...(plan.erase && words.length === 0 ? { erase: true } : {}) };
}

const readMarksField = (raw: string | undefined) =>
  raw === undefined
    ? Effect.succeed(null)
    : Effect.try({ try: () => JSON.parse(raw) as unknown, catch: () => refuse(400, 'invalid', 'The marks could not be read. Mark the area again.') });

/** How many of the pages a search read the chat links to. */
const SOURCES_SHOWN = 3;

// ---------- the loop after the answer: checking what was made ----------

/** The time and the extra agent calls of one message's loop, which its steps share, and the longest it waits for a render. */
type LoopClock = { started: number; deadline: number; calls: number; renderCap: number };

const elapsedOf = (clock: LoopClock) => Date.now() - clock.started;

/** Room under the Singular caps for one more call of `usd` at most: a step never spends past them, whatever the hold allowed. */
const roomFor = (usd: number) =>
  checkSpend({ singular: usd }).pipe(
    Effect.as(true),
    Effect.catchTag('Refusal', (r) => Effect.logWarning(`agent step skipped: ${r.message}`).pipe(Effect.as(false))),
  );

/** "the sign reads OPNE" as a sentence: "The sign reads OPNE." */
const sentence = (s: string) => {
  const t = s.trim();
  return t ? `${t.charAt(0).toLocaleUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : '';
};

/** What the check of the made image left for the message. */
type Checked = {
  /** The reply to show with the image, from what the agent saw. */
  reply: string;
  /** Its follow-ups; null keeps the answer's own. */
  suggestions: string[] | null;
  /** The line for the steps under the reply ("Checked the fox image"). */
  step: string;
  /** What the check found, for the trace. */
  check: Check;
  /** The fix, when one was made: its image, the reply and follow-ups that go with it, and its steps. */
  fix: { creationId: string; reply: string; suggestions: string[]; steps: string[]; check: Check | null } | null;
};

type MadeImage = { id: string; subject: string; what: string };

/** How the loop shows its progress while it runs (a live send); nothing for a send that waits for the whole turn. */
type LoopHooks = {
  /** The line for what the turn does now, on its working message. */
  doing: (line: string) => Effect.Effect<void, never, Db>;
  /** The fix has started: the first message is done with this reply, and the fix's own message works on. */
  fixing: (first: Pick<Checked, 'reply' | 'suggestions' | 'step'>, fixCreationId: string) => Effect.Effect<void, never, Db>;
};

const quietHooks: LoopHooks = { doing: () => Effect.void, fixing: () => Effect.void };

/**
 * One check: the image the loop waited for, shown to the agent with the message and what it was
 * made from. Null when there is no time or no room for the call, the image can't be shown, or the
 * call fails; then the reply from before stands, and says nothing about how the image looks.
 */
const lookAtMade = Effect.fn('lookAtMade')(function* (args: { made: Creation; image: MadeImage; text: string; firstReply: string; fix: boolean; clock: LoopClock; agentModel: string }) {
  const { made, clock } = args;
  const timeoutMs = stepTimeoutMs(elapsedOf(clock), clock.deadline);
  if (timeoutMs === null || clock.calls >= MAX_STEPS || !made.imageId) return null;
  if (!(yield* roomFor(checkEstimateUsd(args.agentModel)))) return null;
  const bytes = yield* loadImageBytes(made.imageId);
  const madeUri = bytes ? yield* previewUri(bytes, CHECK_IMAGE_SIDE).pipe(Effect.orElseSucceed(() => null)) : null;
  if (!madeUri) return null;
  // An edit is shown with what it changed; a new image drawn from a product, character or place, with that reference.
  const refs = made.sourceImageId ? [] : (made.meta?.refs ?? []);
  const kept = refs.findIndex((r) => keepsSubject(r.role));
  const source = made.sourceImageId ? yield* loadImageBytes(made.sourceImageId) : kept >= 0 ? yield* loadImageBytes(refs[kept].imageId) : null;
  const beforeUri = source ? yield* previewUri(source).pipe(Effect.orElseSucceed(() => null)) : null;
  const beforeIs = !made.sourceImageId && kept >= 0 ? `the reference it was drawn from (image ${kept + 1}, the ${describeReference(refs[kept])})` : null;
  clock.calls += 1;
  return yield* runCheck(
    {
      text: args.text,
      made: { id: args.image.id, subject: args.image.subject, prompt: made.finalPrompt, model: anyModel(made.model)?.label ?? null, what: args.image.what },
      firstReply: args.firstReply,
      madeUri,
      beforeUri,
      beforeIs,
      fix: args.fix,
      marked: !!made.meta?.region,
    },
    timeoutMs,
  ).pipe(
    Effect.map((c): Check | null => c),
    Effect.catchTags({
      SingularError: (err) => Effect.logWarning('agent check failed', err.code, err.detail.slice(0, 300)).pipe(Effect.as(null)),
      UnreadableAnswer: (err) => Effect.logWarning('agent check unreadable', err.finishReason, err.head).pipe(Effect.as(null)),
    }),
  );
});

/**
 * The loop after an answer that made one image: wait for it while the message has time, show it to
 * the agent, and take its reply from what it saw. When the agent names a fix, make it once (an edit
 * of that image, or the marked area again for an edit of a marked area), wait for it and show it
 * too. Null when nothing was checked: the image was slow, failed, or the time or the caps ran out.
 */
const checkMade = Effect.fn('checkMade')(function* (args: {
  creationId: string;
  image: MadeImage;
  text: string;
  firstReply: string;
  lang: Lang;
  choice: ModelChoice;
  who: Who;
  clock: LoopClock;
  agentModel: string;
  hooks: LoopHooks;
}) {
  const { clock, lang, hooks } = args;
  const wait = renderWaitMs(elapsedOf(clock), clock.deadline, clock.renderCap);
  if (wait === null || clock.calls >= MAX_STEPS) return null;
  const made = yield* waitForRender(args.creationId, wait);
  if (!made || made.status !== 'done' || !made.imageId) return null;
  // A fix needs two more calls (this check and the fix's) and time to wait for its render after this check.
  const canFix = clock.calls + 2 <= MAX_STEPS && (renderWaitMs(elapsedOf(clock) + CHECK_TYPICAL_MS, clock.deadline, clock.renderCap) ?? 0) >= FIX_MIN_WAIT_MS;
  yield* hooks.doing(replyIn('doingCheck', lang).replace('{name}', args.image.subject));
  const check = yield* lookAtMade({ made, image: args.image, text: args.text, firstReply: args.firstReply, fix: canFix, clock, agentModel: args.agentModel });
  if (!check) return null;
  yield* annotate({ 'check.ok': check.ok, 'check.flaw': check.flaw, 'check.fix': check.fix });
  const step = replyIn('checked', lang).replace('{name}', args.image.subject);
  const shown = (c: Check) => c.reply || (c.flaw ? sentence(c.flaw) : args.firstReply);
  if (check.ok || !check.fix || !canFix) {
    return { reply: shown(check), suggestions: check.suggestions.length > 0 ? check.suggestions : null, step, check, fix: null } satisfies Checked;
  }

  // The fix, unless the time ran out during the check or the limits turn it down: then the reply
  // names what is wrong, and the fix is one tap away.
  const notFixed = (why: string): Checked => ({
    reply: `${sentence(check.flaw ?? '')} ${why}`.trim(),
    suggestions: [replyIn('fixIt', lang), ...check.suggestions].slice(0, 3),
    step,
    check,
    fix: null,
  });
  const fixWait = renderWaitMs(elapsedOf(clock), clock.deadline, clock.renderCap);
  if (fixWait === null || fixWait < FIX_MIN_WAIT_MS) return notFixed(replyIn('noTimeToFix', lang));
  // An edit of a marked area is fixed by drawing that area again, so the rest of the image can't change.
  const region = made.meta?.region ? redoneRegion(made.meta.region, { prompt: check.fix, erase: check.erase }, args.text) : null;
  const started = yield* createCreation(
    {
      prompt: region ? areaOnly(check.fix) : check.fix,
      styleId: 'none',
      aspect: isAspect(made.aspect) ? made.aspect : '1:1',
      choice: args.choice,
      sourceImageId: made.imageId,
      region,
      lang,
      // The loop checks its fix too, or hands it to the critic when it can't.
      checkedBy: 'agent',
      fixOf: made.id,
    },
    args.who,
  ).pipe(
    Effect.map((id): string | Refusal => id),
    Effect.catchTag('Refusal', (r) => Effect.succeed(r)),
  );
  if (typeof started !== 'string') return notFixed(started.message);
  const reply = check.reply || `${sentence(check.flaw ?? '')} ${replyIn('fixing', lang)}`.trim();
  yield* hooks.fixing({ reply, suggestions: [], step }, started);
  const fixed = yield* waitForRender(started, fixWait);
  if (fixed?.status === 'done') yield* hooks.doing(replyIn('doingCheckFix', lang));
  const after =
    fixed && fixed.status === 'done'
      ? yield* lookAtMade({
          made: fixed,
          image: { id: started, subject: args.image.subject, what: `a fix of image ${args.image.id}, for: ${check.flaw ?? 'what was wrong'}` },
          text: args.text,
          firstReply: '',
          fix: false,
          clock,
          agentModel: args.agentModel,
        })
      : null;
  return {
    reply,
    suggestions: [],
    step,
    check,
    fix: {
      creationId: started,
      // A fix that failed says so on its own image; one that was not checked says that.
      reply: after ? shown(after) : fixed?.status === 'failed' || fixed?.status === 'blocked' ? '' : replyIn('fixUnchecked', lang),
      suggestions: after?.suggestions ?? [],
      steps: after ? [replyIn('checkedFix', lang)] : [],
      check: after,
    },
  } satisfies Checked;
});

// ---------- a turn: the reply to one message ----------

/**
 * A turn as the page reads it: the visitor's message, the agent's messages in reply (the last one,
 * and any before it, such as the image a fix was made of), and whether it is still working. Null
 * when nothing replies to the message yet.
 */
const turnSent = Effect.fn('turnSent')(function* (visitorId: string, conversation: number, userId: string) {
  const all = yield* conversationRows(visitorId, conversation);
  const replies = all.filter((r) => r.role === 'agent' && r.meta?.replyTo === userId);
  const last = replies.at(-1);
  if (!last || !all.some((r) => r.id === userId)) return null;
  const views = new Map((yield* chatViews(all, visitorId)).map((v) => [v.id, v]));
  const working = replies.some((r) => !!r.meta?.working);
  return {
    user: views.get(userId)!,
    agent: views.get(last.id)!,
    ...(replies.length > 1 ? { earlier: replies.slice(0, -1).map((r) => views.get(r.id)!) } : {}),
    creationId: last.creationId ?? null,
    chips: last.meta?.chips ?? last.settings ?? all.find((r) => r.id === userId)!.settings!,
    suggestions: currentSuggestions(all),
    thread: conversation,
    ...(working ? { working: true } : {}),
  };
});

/** A thread still waiting for the reply to a message takes no other until it ends (or was cut off). */
const notBusy = Effect.fn('notBusy')(function* (visitorId: string, conversation: number) {
  const rows = yield* conversationRows(visitorId, conversation);
  const since = Date.now() - STALE_TURN_MS;
  if (rows.some((r) => r.role === 'agent' && !!r.meta?.working && r.createdAt.getTime() > since)) {
    return yield* refuse(409, 'busy', 'Wait for the reply to your last message first.');
  }
});

// ---------- handlers ----------

export const ChatHandlers = HttpApiBuilder.group(Api, 'chat', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('get', ({ query: q }) =>
        orDie(
          Effect.gen(function* () {
            const visitorId = yield* knownVisitorId;
            if (!visitorId) return { messages: [], suggestions: [], thread: 1 };
            const thread = yield* pickConversation(visitorId, q.thread);
            const rows = yield* conversationRows(visitorId, thread);
            const board = yield* chatBoard(yield* threadBoard(visitorId, thread));
            return { messages: yield* chatViews(rows, visitorId), suggestions: currentSuggestions(rows), chips: currentChips(rows), thread, board };
          }),
        ),
      )
      .handle('threads', () =>
        orDie(
          Effect.gen(function* () {
            const visitorId = yield* knownVisitorId;
            return { threads: visitorId ? yield* listThreads(visitorId) : [] };
          }),
        ),
      )
      /** A turn the page polls after a live send: its messages as they stand, until it stops working. */
      .handle('turn', ({ query: q }) =>
        answer(
          Effect.gen(function* () {
            const visitorId = yield* knownVisitorId;
            yield* sweepStaleRendersSometimes();
            const [row] = visitorId
              ? yield* query((db) =>
                  db
                    .select({ conversation: chatMessages.conversation, role: chatMessages.role })
                    .from(chatMessages)
                    .where(and(eq(chatMessages.id, q.id), eq(chatMessages.visitorId, visitorId)))
                    .limit(1),
                )
              : [];
            const sent = visitorId && row?.role === 'user' ? yield* turnSent(visitorId, row.conversation, q.id) : null;
            return sent ?? (yield* refuse(404, 'not_found', 'No reply to that message yet.'));
          }),
        ),
      )
      .handle('reset', () =>
        orDie(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            if (visitor.isNew) return { ok: true };
            yield* startThread(visitor.id);
            return { ok: true };
          }),
        ),
      )
      /** The board a thread uses: one of the visitor's boards, or none. */
      .handle('board', ({ payload }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const board = payload.boardId ? yield* getOwnBoard(payload.boardId, visitor.id) : null;
            if (payload.boardId && !board) return yield* refuse(404, 'not_found', 'No such board.');
            const thread = yield* pickConversation(visitor.id, payload.thread);
            yield* setThreadBoard(visitor.id, thread, board?.id ?? null);
            return { board: yield* chatBoard(board) };
          }),
        ),
      )
      /** JSON for a message; a multipart form with an `image` edits that photo (through fal). */
      .handle('send', ({ payload, request }) =>
        answer(
          Effect.gen(function* () {
            const who = yield* whoAsking;
            const form = (request.headers['content-type'] ?? '').includes('multipart/form-data') ? (payload as typeof ChatForm.Type) : null;
            const body = form
              ? yield* decodeBody(ChatBody)({
                  text: field(form.text) ?? '',
                  styleId: field(form.styleId),
                  aspect: field(form.aspect),
                  model: field(form.model),
                  targetId: field(form.targetId) ?? null,
                  action: field(form.action) ?? null,
                  pick: null,
                  thread: field(form.thread) ?? null,
                  marks: yield* readMarksField(field(form.marks)),
                  live: field(form.live) === '1' || field(form.live) === 'true',
                })
              : (payload as typeof ChatBody.Type);
            const marks: Marks | null = body.marks && body.marks.length > 0 ? body.marks : null;
            const chips: ChatChips = { styleId: body.styleId, aspect: body.aspect, model: body.model };
            const photoBytes = form ? yield* readUpload(form.image) : null;
            const photo = !!photoBytes && photoBytes.length > 0;
            if (!(yield* photosEnabled)) return yield* imagesOff(photo);

            if (marks && !photo && !body.targetId) return yield* refuse(400, 'invalid', 'Pick the image the marks are on.');
            const marked: Marked | null = marks ? { segments: pointCount(marks) } : null;

            // 1. Every limit first, counting the images the message might start, so a refused message spends nothing.
            yield* checkMessageLimit(who.visitorId);

            // Going with a route: no model is called and nothing is rendered.
            if (body.pick && !photo) {
              const conversation = yield* pickConversation(who.visitorId, body.thread);
              yield* notBusy(who.visitorId, conversation);
              const before = yield* conversationRows(who.visitorId, conversation);
              const route = routeOf(before, body.pick);
              if (!route) return yield* refuse(404, 'not_found', 'No such direction to go with.');
              const lang = threadLang('', before.filter((r) => r.role === 'user' && !r.meta?.pick).map((r) => r.text));
              const userRow = {
                id: randomUUID(),
                visitorId: who.visitorId,
                conversation,
                role: 'user' as const,
                text: `Go with "${route.name}"`,
                settings: chips satisfies ChatSettings,
                meta: { pick: route.creationId } satisfies ChatMeta,
              };
              const agentRow = {
                id: randomUUID(),
                visitorId: who.visitorId,
                conversation,
                role: 'agent' as const,
                text: replyIn(route.take ? 'goingWithTake' : 'goingWith', lang).replace('{name}', route.name),
                action: 'answer' as const,
                creationId: null,
                settings: chips satisfies ChatSettings,
                suggestions: (route.take ? AFTER_TAKE : AFTER_PICK)[lang],
                meta: { replyTo: userRow.id, chips } satisfies ChatMeta,
              };
              yield* query((db) => db.insert(chatMessages).values(userRow));
              yield* query((db) => db.insert(chatMessages).values(agentRow));
              yield* annotate({
                'visitor.id': who.visitorId,
                'chat.thread': conversation,
                'chat.user_message_id': userRow.id,
                'chat.agent_message_id': agentRow.id,
                'chat.text': userRow.text,
                'chat.action': 'pick',
                'chat.picked': route.creationId,
              });
              yield* logReport(`chat ${conversation} pick`, false, [route.creationId]);
              const all = yield* conversationRows(who.visitorId, conversation);
              const views = yield* chatViews(all, who.visitorId);
              return {
                user: views.find((v) => v.id === userRow.id)!,
                agent: views.find((v) => v.id === agentRow.id)!,
                creationId: null,
                chips,
                suggestions: currentSuggestions(all),
                thread: conversation,
              };
            }

            // A tool tapped on an image: no agent call; the image it makes is the reply.
            if (body.tool && !photo) {
              if (!body.targetId) return yield* refuse(400, 'invalid', 'Pick the image to work on.');
              const conversation = yield* pickConversation(who.visitorId, body.thread);
              yield* notBusy(who.visitorId, conversation);
              const source = yield* clickedImage(body.targetId, who.visitorId);
              const before = yield* conversationRows(who.visitorId, conversation);
              const lang = threadLang(body.text, before.filter((r) => r.role === 'user' && !r.meta?.pick).map((r) => r.text));
              // Every limit is checked here, before anything is stored: a refusal is the answer, and the thread stays as it was.
              const creationId = yield* startTool({ tool: body.tool, source: { creation: source }, lang }, who);
              const named = before.find((r) => r.creationId === source.id)?.meta?.subject ?? before.flatMap((r) => r.meta?.directions ?? []).find((d) => d.creationId === source.id)?.name;
              const userRow = {
                id: randomUUID(),
                visitorId: who.visitorId,
                conversation,
                role: 'user' as const,
                text: body.text,
                settings: chips satisfies ChatSettings,
                meta: {} satisfies ChatMeta,
              };
              const agentRow = {
                id: randomUUID(),
                visitorId: who.visitorId,
                conversation,
                role: 'agent' as const,
                text: replyIn(body.tool === 'upscale' ? 'doingUpscale' : 'doingCutout', lang),
                action: 'edit' as const,
                creationId,
                settings: chips satisfies ChatSettings,
                suggestions: [],
                meta: { replyTo: userRow.id, chips, subject: named || subjectFromPrompt(source.prompt), targetId: source.id, tool: body.tool } satisfies ChatMeta,
              };
              yield* query((db) => db.insert(chatMessages).values(userRow));
              yield* query((db) => db.insert(chatMessages).values(agentRow));
              yield* annotate({
                'visitor.id': who.visitorId,
                'chat.thread': conversation,
                'chat.user_message_id': userRow.id,
                'chat.agent_message_id': agentRow.id,
                'chat.text': userRow.text,
                'chat.action': 'tool',
                'chat.tool': body.tool,
                'chat.target_id': source.id,
                'chat.creation_ids': creationId,
              });
              yield* logReport(`chat ${conversation} ${body.tool}`, false, [source.id, creationId]);
              const all = yield* conversationRows(who.visitorId, conversation);
              const views = yield* chatViews(all, who.visitorId);
              return {
                user: views.find((v) => v.id === userRow.id)!,
                agent: views.find((v) => v.id === agentRow.id)!,
                creationId,
                chips,
                suggestions: currentSuggestions(all),
                thread: conversation,
              };
            }

            const clicked = body.targetId && !photo ? yield* clickedImage(body.targetId, who.visitorId) : null;
            const search = yield* searchState(who.visitorId);
            // A set asked for with the switch (older pages had a Directions switch; it still works) is counted whole before the agent is called: routes of a brief, or takes of a change.
            const asked = body.action === 'directions' && !marks ? DIRECTIONS : 1;
            const { agentModel, agentDeadlineMs, liveDeadlineMs } = yield* AppConfig.pipe(Effect.orDie);
            // The thread the message goes to, its board, and the images a new image in it may be drawn
            // from: the board's, the route it follows, and one the agent may name. Each one is paid for.
            const conversation = yield* pickConversation(who.visitorId, body.thread);
            const earlier = yield* conversationRows(who.visitorId, conversation);
            const linked = yield* threadBoard(who.visitorId, conversation);
            const boardRefs: Candidate[] = linked && !marks ? yield* boardReferences(linked) : [];
            // The agent may also name one of the visitor's own images; that is counted when one came with the message.
            const nameable = photo || !!clicked;
            const mayRefs = marks ? 0 : Math.min(MAX_REFERENCES, Math.min(boardRefs.length, MAX_REFERENCES) + (followedRoute(earlier) ? 1 : 0) + (nameable ? 1 : 0));
            yield* checkLimits({
              ...who,
              spend: messageSpend(chips.model, photo || (asked > 1 && !!clicked), search, marked, agentEstimateUsd(agentModel), asked, checkEstimateUsd(agentModel), mayRefs),
              images: asked,
            });
            // The thread takes no new message while a reply in it is still working.
            yield* notBusy(who.visitorId, conversation);
            const stored = photo ? yield* storeUpload(photoBytes, 'photo') : null;
            // The image the marks are on, with its size.
            const markedOn = marks
              ? stored
                ? { imageId: stored.imageId, width: stored.width, height: stored.height }
                : clicked?.imageId && clicked.width && clicked.height
                  ? { imageId: clicked.imageId, width: clicked.width, height: clicked.height }
                  : null
              : null;
            if (marks && !markedOn) return yield* refuse(409, 'invalid', 'That image has nothing to mark. Pick one that finished.');

            // 2. The user message, in the thread it was sent from.
            const userRow = {
              id: randomUUID(),
              visitorId: who.visitorId,
              conversation,
              role: 'user' as const,
              text: body.text,
              settings: chips satisfies ChatSettings,
              meta: {
                ...(stored ? { photoImageId: stored.imageId } : {}),
                ...(marks && markedOn ? { marked: { ...markedOn, marks } } : {}),
              } satisfies ChatMeta,
            };
            yield* query((db) => db.insert(chatMessages).values(userRow));

            const rows = yield* conversationRows(who.visitorId, conversation);
            // A short message ("Gece mavisine çevir") takes the language of the visitor's earlier ones.
            const lang = threadLang(
              body.text,
              rows.filter((r) => r.role === 'user' && r.id !== userRow.id).map((r) => r.text),
            );
            // The agent's messages in reply: the first one, and the fix's when the loop makes one. A
            // live send stores the first now, as working, and returns; the page polls it while the turn runs.
            const live = !!body.live;
            const turnId = randomUUID();
            const fixId = randomUUID();
            /** Stores one of the turn's messages, or ends it when a live turn stored it as working. */
            const saveTurnRow = (row: typeof chatMessages.$inferInsert) =>
              query((db) =>
                db
                  .insert(chatMessages)
                  .values(row)
                  .onConflictDoUpdate({
                    target: chatMessages.id,
                    set: { text: row.text, action: row.action, creationId: row.creationId, settings: row.settings, suggestions: row.suggestions, meta: row.meta },
                  }),
              );

            // 3. The agent, unless the word rules turn the message down first (then nothing is spent),
            // then 4. what its answer makes and 5. its messages: the turn, on its own span.
            const turn = Effect.gen(function* () {
              const byId = yield* creationsById([...rows.flatMap(startedBy), ...(clicked ? [clicked.id] : [])]);
              // The route the thread follows, and whether the latest images are a set still waiting for a pick.
              const chosen = chosenRoute(rows);
              const followed = followedRoute(rows);
              const waiting = openSet(rows, chosen);
              // Photos sent before this message; the one sent with it is the photo being edited.
              const photoOf = yield* conversationPhotos(rows.filter((r) => r.id !== userRow.id));
              const listed = rows.flatMap((r) => {
                const p = photoOf.get(r.id);
                if (p) return [p];
                const c = r.creationId ? byId.get(r.creationId) : undefined;
                if (c) return c.visitorId === who.visitorId ? [agentImage(c, r.meta?.subject)] : [];
                // A set's images, with the route the visitor went with last, so "the latest image" is that one.
                const set = [...(r.meta?.directions ?? [])].sort((a, b) => Number(a.creationId === chosen?.creationId) - Number(b.creationId === chosen?.creationId));
                return set.flatMap((d) => {
                  const made = byId.get(d.creationId);
                  return made && made.visitorId === who.visitorId ? [agentImage(made, d.name)] : [];
                });
              });
              // A route picked after the thread's last image is the latest one again: "make it night" then means it.
              const lastPick = rows.findLastIndex((r) => r.role === 'user' && !!r.meta?.pick);
              const lastImage = rows.findLastIndex((r) => r.role === 'agent' && startedBy(r).length > 0);
              const again = chosen && lastPick > lastImage ? listed.find((i) => i.id === chosen.creationId) : undefined;
              const images = again ? [...listed.filter((i) => i !== again), again] : listed;
              const imageFor = new Map(images.map((i) => [i.id, i]));
              const clickedView = clicked ? (imageFor.get(clicked.id) ?? agentImage(clicked, undefined)) : null;

              let plan: AgentPlan;
              let research: ChatMeta['research'] | null = null;
              // The loop's time and extra calls, from the first agent call on; null when the agent was not called.
              let clock: LoopClock | null = null;
              // What the agent did before its final answer, for the chat to show.
              const steps: string[] = [];
              // A live turn's working message (the first, then the fix's once it starts) and what it shows so far.
              let current = turnId;
              let liveMeta: ChatMeta = { replyTo: userRow.id, chips };
              const showLive = (set: Partial<Pick<ChatMessage, 'creationId' | 'action' | 'settings'>>, line: string) =>
                live
                  ? query((db) =>
                      db
                        .update(chatMessages)
                        .set({ ...set, meta: { ...liveMeta, ...(current === turnId && steps.length > 0 ? { steps: [...steps] } : {}), working: line } })
                        .where(eq(chatMessages.id, current)),
                    ).pipe(
                      Effect.asVoid,
                      Effect.catch((err) => Effect.logWarning('chat turn progress not saved', err)),
                    )
                  : Effect.void;
              // The board the thread uses, as the agent is briefed on it; its colours go with each new image it starts.
              let brief: BoardBrief | null = null;
              const rules = checkPromptRules(body.text);
              if (rules.blocked) {
                plan = refusedPlan(blockedMessage(rules.reason));
              } else {
                const history: AgentTurn[] = rows
                  .filter((r) => r.id !== userRow.id)
                  .slice(-AGENT_HISTORY)
                  .map((r) =>
                    r.role === 'user'
                      ? { role: 'user', text: r.text, photo: !!r.meta?.photoImageId, photoImage: photoOf.get(r.id) ?? null }
                      : {
                          role: 'agent',
                          text: r.text,
                          action: r.action ?? null,
                          image: r.creationId ? (imageFor.get(r.creationId) ?? null) : null,
                          routes: (r.meta?.directions ?? []).map((d) => ({ name: d.name, id: d.creationId })),
                        },
                  );
                const hasEditable = images.some((i) => i.ready) || !!clickedView;
                brief = linked ? yield* boardBrief(linked) : null;
                // The agent's last message was a question about a message with a photo: it sees that photo again with the answer.
                const before = rows.filter((r) => r.id !== userRow.id);
                const lastAgent = before[before.length - 1];
                const askedAbout = lastAgent?.role === 'agent' && lastAgent.action === 'ask' && lastAgent.meta?.replyTo ? (photoOf.get(lastAgent.meta.replyTo) ?? null) : null;
                const pending = askedAbout && !photo ? yield* showImage(askedAbout, 'asked_about') : null;
                let ctx: AgentContext = {
                  text: body.text,
                  chips,
                  photo,
                  // The agent sees the photo, as the classifier does; without it, it would guess (2026-12-05: it took a screenshot for the cats drawn before).
                  photoUri: photoBytes && photo ? yield* previewUri(photoBytes).pipe(Effect.orElseSucceed(() => null)) : null,
                  lang,
                  clicked: clickedView,
                  images,
                  history,
                  edits: photo ? 'open' : hasEditable ? yield* editsState(who, chips.model, marked) : 'open',
                  forced: body.action ?? null,
                  leftUsd: (yield* budget()).leftUsd,
                  model: agentModel,
                  // A marked edit makes its own prompt from the marks; a web search would not help it.
                  search: marks ? 'off' : search,
                  research: null,
                  board: brief,
                  direction: followed ? { name: followed.name, idea: followed.idea, prompt: byId.get(followed.creationId)?.prompt ?? '' } : null,
                  openSet: waiting && !clicked,
                  marks: marks && markedOn ? { described: describeMarks(marks, markedOn.width / markedOn.height), points: pointCount(marks) } : null,
                  // How many images per request, for the agent's rule 13.
                  count: marks ? undefined : countState(before),
                  shown: pending ? [pending] : [],
                  canLook: !marks && images.some((i) => i.ready),
                  // A new image can be drawn from the photo sent, the clicked image or an earlier one of theirs.
                  canReference: !marks && (photo || !!clickedView || images.some((i) => i.ready)),
                  // The agent's last message was a question: the request it was about, and the answers it offered.
                  asked:
                    lastAgent?.role === 'agent' && lastAgent.action === 'ask' && lastAgent.meta?.replyTo
                      ? { text: before.find((r) => r.id === lastAgent.meta?.replyTo)?.text ?? '', options: lastAgent.meta.options ?? [] }
                      : null,
                };
                // A live turn answers no request, so it has longer: it can wait out a slow render and still check it.
                const loop: LoopClock = live
                  ? { started: Date.now(), deadline: liveDeadlineMs, calls: 0, renderCap: LIVE_RENDER_WAIT_MS }
                  : { started: Date.now(), deadline: agentDeadlineMs, calls: 0, renderCap: RENDER_WAIT_MS };
                clock = loop;
                plan = yield* runAgent(ctx).pipe(
                  Effect.catchTags({
                    SingularError: (err) => Effect.logWarning('agent call failed', err.code, err.detail.slice(0, 300)).pipe(Effect.as(fallbackPlan(ctx))),
                    UnreadableAnswer: (err) => Effect.logWarning('agent answer unreadable', err.finishReason, err.head).pipe(Effect.as(fallbackPlan(ctx))),
                  }),
                );

                // 3b. Steps before the final answer: a web search, a look at an image, each counted in
                // MAX_STEPS with the checks after it. The server runs the step and asks the agent again with
                // what it gave. If the step or the call after it fails, the answer before it stands, so a
                // step can only make the answer better. A step starts only while the message has time for
                // another call (stepTimeoutMs) and the caps have room for it.
                const again = (next: AgentContext, what: string, timeoutMs: number) =>
                  runAgent(next, timeoutMs, `after ${what}`).pipe(
                    Effect.map((p): AgentPlan | null => p),
                    Effect.catchTags({
                      SingularError: (err) => Effect.logWarning(`agent call after ${what} failed`, err.code, err.detail.slice(0, 300)).pipe(Effect.as(null)),
                      UnreadableAnswer: (err) => Effect.logWarning(`agent answer after ${what} unreadable`, err.finishReason, err.head).pipe(Effect.as(null)),
                    }),
                  );
                while (loop.calls < MAX_STEPS && (plan.search || plan.look)) {
                  const first: AgentPlan = plan;
                  const elapsed = elapsedOf(loop);
                  const timeoutMs = stepTimeoutMs(elapsed, loop.deadline);
                  if (timeoutMs === null) {
                    yield* Effect.logWarning(`agent step skipped: the agent calls took ${elapsed} ms already`);
                    break;
                  }
                  if (!(yield* roomFor(agentEstimateUsd(agentModel)))) break;
                  if (first.search) {
                    const asked = first.search;
                    yield* showLive({}, replyIn('doingSearch', lang).replace('{name}', asked));
                    const found = yield* webSearch(who.visitorId, asked).pipe(
                      Effect.map((r): Research | null => r),
                      Effect.catchTag('SearchError', (err) => Effect.logWarning('web search failed', err.code, err.detail.slice(0, 200)).pipe(Effect.as(null))),
                    );
                    if (!found) {
                      plan = { ...first, search: null };
                      continue;
                    }
                    ctx = { ...ctx, research: found };
                    loop.calls += 1;
                    const second = yield* again(ctx, 'search', timeoutMs);
                    plan = second ?? { ...first, search: null, look: null };
                    if (second) research = { query: asked, sources: found.hits.slice(0, SOURCES_SHOWN).map((h) => ({ title: h.title, url: h.url })) };
                  } else {
                    const wanted = images.find((i) => i.id === first.look) ?? null;
                    if (wanted) yield* showLive({}, replyIn('doingLook', lang).replace('{name}', wanted.subject));
                    const seen = wanted ? yield* showImage(wanted, 'looked') : null;
                    if (!seen) {
                      plan = { ...first, look: null };
                      continue;
                    }
                    // An edit is shown with the image it was made from, so the agent can say what changed.
                    const sourceId = byId.get(wanted!.id)?.sourceImageId ?? null;
                    const from = sourceId ? (images.find((i) => i.photoImageId === sourceId) ?? images.find((i) => !i.photoImageId && byId.get(i.id)?.imageId === sourceId) ?? null) : null;
                    const source = sourceId ? yield* showStored(sourceId, from?.id ?? `${seen.id}-source`, from?.subject ?? 'earlier image', 'before') : null;
                    // One look per message: the next call can't ask for another.
                    ctx = { ...ctx, shown: [...(ctx.shown ?? []), seen, ...(source ? [source] : [])], canLook: false };
                    loop.calls += 1;
                    const second = yield* again(ctx, 'look', timeoutMs);
                    plan = second ?? { ...first, look: null };
                    if (second) steps.push(replyIn(source ? 'comparedWith' : 'lookedAt', second.lang ?? lang).replace('{name}', seen.subject));
                  }
                }
                plan = { ...plan, search: null, look: null };
              }

              // The agent's words for the photo, so a later message can point back at it.
              if (stored && plan.photoSubject) {
                const meta: ChatMeta = { ...userRow.meta, photoSubject: plan.photoSubject };
                yield* query((db) => db.update(chatMessages).set({ meta }).where(eq(chatMessages.id, userRow.id)));
              }

              // The images a new image is drawn from: the one the agent named, the board's subjects, the route
              // the thread follows, then the board's look pins (threadReferences). An edit or takes get none.
              const named = plan.reference ? namedCandidate(plan.reference, { stored: stored?.imageId ?? null, photoSubject: plan.photoSubject, photos: [...photoOf.values()], byId, imageFor, visitorId: who.visitorId }) : null;
              const followedMade = followed ? byId.get(followed.creationId) : undefined;
              const series: Candidate | null = followedMade?.status === 'done' && followedMade.imageId ? { imageId: followedMade.imageId, role: 'series', label: followed!.name, key: 'series' } : null;
              const refs: Reference[] = plan.action === 'create' || (plan.action === 'directions' && !plan.takes) ? yield* threadReferences({ named, series, board: boardRefs }) : [];

              // A set the agent offered on its own, that the limits leave no room for, is one image of the route it
              // would go with: nobody asked for three, so one is still an answer to the message.
              if (plan.action === 'directions' && plan.offered) {
                const room = yield* checkLimits({ ...who, spend: times(spendFor({ ...chips, ...plan.named }.model, false, null, refs.length), plan.directions.length), images: plan.directions.length }).pipe(
                  Effect.as(true),
                  Effect.catchTag('Refusal', () => Effect.succeed(false)),
                );
                if (!room) plan = oneOfOffered(plan);
              }

              // 4. At most one image, through the same path as the Create button.
              let action = plan.action;
              // What the one image is, for the check that may follow: a new image, or an edit of what.
              let madeAs: 'new' | 'marked' | 'photo' | 'image' | 'earlier photo' | null = null;
              let reply = plan.reply;
              let creationId: string | null = null;
              const used: ChatSettings = { ...chips, ...plan.named };
              const target = plan.targetId ? (byId.get(plan.targetId) ?? null) : null;
              // An earlier photo the agent chose to edit again.
              const photoTarget = plan.targetId ? ([...photoOf.values()].find((p) => p.id === plan.targetId) ?? null) : null;
              // A marked edit redoes only the marked area: no style, and the image keeps its shape.
              // A redo does the marked area of an earlier marked edit again, on that edit's own image: the same
              // marks, and what they were on. Only that area can change, where a whole-image edit redraws it all.
              const redone = plan.redo && action === 'edit' && !marks && target?.imageId && target.width && target.height ? (target.meta?.region ?? null) : null;
              const region =
                plan.region && marks && action === 'edit'
                  ? { marks, area: plan.region.area, object: plan.region.object, words: plan.region.words, ...(plan.region.erase ? { erase: true } : {}) }
                  : redone
                    ? redoneRegion(redone, plan, body.text)
                    : null;
              if (region) used.styleId = 'none';
              // What an edit, or takes of one, would change: the photo sent, one of the visitor's images, or an earlier photo.
              const editSource = stored?.imageId ?? target?.imageId ?? photoTarget?.photoImageId ?? null;
              // An edit keeps the shape of what it edits unless the message names a ratio.
              const kept = stored?.aspect ?? (target && isAspect(target.aspect) ? target.aspect : photoTarget && isAspect(photoTarget.aspect) ? photoTarget.aspect : chips.aspect);
              // 4a. A tool the agent asked for (Upscale 2x, Cut out) on the image or photo the change is
              // about: no prompt and no check, and a photo is screened by the classifier first (startTool).
              const toolSource: ToolSource | null =
                action === 'edit' && plan.tool && !region
                  ? target?.imageId
                    ? { creation: target }
                    : stored
                      ? { photo: { imageId: stored.imageId, width: stored.width, height: stored.height, text: body.text } }
                      : photoTarget?.photoImageId && photoTarget.size
                        ? { photo: { imageId: photoTarget.photoImageId, width: photoTarget.size.width, height: photoTarget.size.height, text: body.text } }
                        : null
                  : null;
              let toolUsed: ImageTool | null = null;
              if (toolSource && plan.tool) {
                const tool = plan.tool;
                const started = yield* startTool({ tool, source: toolSource, lang: plan.lang ?? lang, keep: plan.keep ?? null }, who).pipe(
                  Effect.map((id): string | Refusal => id),
                  // A refusal (too big to upscale, a cut-out already, a limit) becomes the reply.
                  Effect.catchTag('Refusal', (r) => (r.status === 400 ? Effect.fail(r) : Effect.succeed(r))),
                );
                if (typeof started === 'string') {
                  creationId = started;
                  toolUsed = tool;
                  if (!reply) reply = replyIn(tool === 'upscale' ? 'doingUpscale' : 'doingCutout', plan.lang ?? lang);
                  liveMeta = { ...liveMeta, subject: plan.subject, targetId: target?.id ?? null, tool };
                  yield* showLive({ creationId: started, action, settings: used }, replyIn('doingMake', plan.lang ?? lang));
                } else {
                  action = 'answer';
                  reply = started.message;
                }
              } else if (action === 'create' || action === 'edit') {
                const sourceImageId = action === 'edit' ? editSource : null;
                if (action === 'edit' && !sourceImageId) action = 'create';
                const aspect: AspectId = action === 'edit' ? (plan.named.aspect ?? kept) : (used.aspect as AspectId);
                used.aspect = aspect;
                const started = yield* createCreation(
                  {
                    prompt: plan.prompt,
                    styleId: used.styleId,
                    aspect,
                    choice: used.model,
                    sourceImageId: action === 'edit' ? sourceImageId : null,
                    region: action === 'edit' ? region : null,
                    lang: plan.lang ?? lang,
                    palette: action === 'create' ? (brief?.colours ?? null) : null,
                    // A new image is drawn from the thread's references; an edit changes only what it is given.
                    refs: action === 'create' ? refs : null,
                    // The loop below checks it; an answer made without the agent is left to the critic.
                    checkedBy: clock && !plan.fallback ? 'agent' : 'critic',
                  },
                  who,
                ).pipe(
                  Effect.map((id): string | Refusal => id),
                  // A refusal now (the rewritten prompt hit the word rules, or a limit ran out meanwhile) becomes the reply.
                  Effect.catchTag('Refusal', (r) => (r.status === 400 ? Effect.fail(r) : Effect.succeed(r))),
                );
                if (typeof started === 'string') {
                  creationId = started;
                  madeAs = action === 'edit' ? (region ? 'marked' : stored ? 'photo' : target ? 'image' : 'earlier photo') : 'new';
                  // A live turn shows the image while it renders and the loop waits for it.
                  liveMeta = { ...liveMeta, subject: plan.subject, targetId: action === 'edit' ? (target?.id ?? null) : null };
                  yield* showLive({ creationId: started, action, settings: used }, replyIn('doingMake', plan.lang ?? lang));
                  // The visitor's message shows the area being redone, as a marked message does.
                  if (redone && action === 'edit' && target?.imageId && target.width && target.height) {
                    const meta: ChatMeta = { ...userRow.meta, marked: { imageId: target.imageId, width: target.width, height: target.height, marks: redone.marks } };
                    yield* query((db) => db.update(chatMessages).set({ meta }).where(eq(chatMessages.id, userRow.id)));
                  }
                } else {
                  action = 'answer';
                  reply = started.message;
                }
              }

              // 4b. A set: each route, or each take of a change, is its own image through the same path. The
              // limits are checked for the whole set first, so a set never starts in part because a cap ran out midway.
              const routes: Route[] = [];
              // The agent's pick, kept by the image it started, so a route that was turned down can't shift it.
              let favoured: { creationId: string; why: string } | null = null;
              // Takes are edits of one image; a set of takes with nothing to change can't start.
              const takes = action === 'directions' && plan.takes;
              if (action === 'directions') {
                const aspect: AspectId = plan.named.aspect ?? (takes ? kept : chips.aspect);
                used.aspect = aspect;
                const full =
                  takes && !editSource
                    ? refuse(409, 'invalid', replyIn('noRoom', plan.lang ?? lang))
                    : yield* checkLimits({ ...who, spend: times(spendFor(used.model, takes, null, takes ? 0 : refs.length), plan.directions.length), images: plan.directions.length }).pipe(
                        Effect.as<Refusal | null>(null),
                        Effect.catchTag('Refusal', (r) => Effect.succeed<Refusal | null>(r)),
                      );
                let refused: Refusal | null = full;
                if (!full) {
                  const started = yield* Effect.forEach(plan.directions, (d) =>
                    createCreation(
                      {
                        prompt: d.prompt,
                        styleId: used.styleId,
                        aspect,
                        choice: used.model,
                        lang: plan.lang ?? lang,
                        sourceImageId: takes ? editSource : null,
                        palette: takes ? null : (brief?.colours ?? null),
                        refs: takes ? null : refs,
                      },
                      who,
                    ).pipe(
                      Effect.map((id): Route | Refusal => ({ creationId: id, name: d.name, idea: d.idea, ...(d.spec ? { spec: d.spec } : {}) })),
                      // A route the word rules or a limit turn down is left out; the others still render.
                      Effect.catchTag('Refusal', (r) => Effect.succeed<Route | Refusal>(r)),
                    ),
                  );
                  for (const [i, s] of started.entries()) {
                    if ('creationId' in s) {
                      routes.push(s);
                      if (plan.recommended?.index === i) favoured = { creationId: s.creationId, why: plan.recommended.why };
                    } else refused = s;
                  }
                }
                if (routes.length === 0) {
                  action = 'answer';
                  reply = refused?.message ?? replyIn('noRoom', plan.lang ?? lang);
                }
              }

              // 5. The agent's messages: the first, and a second for the fix when the loop makes one.
              const chipsAfter: ChipsView = { ...chips, ...plan.named };
              const renders = !!creationId || routes.length > 0;
              const alternative = renders && plan.alternative ? { alternative: plan.alternative.action, alternativeTargetId: plan.alternative.targetId } : {};
              const madeAt = new Date();
              const firstRow = (checked: Pick<Checked, 'reply' | 'suggestions' | 'step'> | null, fixed: boolean) => {
                const shownSteps = [...steps, ...(checked ? [checked.step] : [])];
                return {
                  id: turnId,
                  visitorId: who.visitorId,
                  conversation,
                  role: 'agent' as const,
                  text: checked ? checked.reply : reply,
                  action,
                  creationId,
                  settings: used,
                  suggestions: renders ? (checked?.suggestions ?? plan.suggestions) : [],
                  meta: {
                    replyTo: userRow.id,
                    chips: chipsAfter,
                    ...(creationId ? { subject: plan.subject, targetId: action === 'edit' ? (target?.id ?? null) : null } : {}),
                    ...(toolUsed ? { tool: toolUsed } : {}),
                    ...(routes.length > 0 ? { directions: routes } : {}),
                    ...(routes.length > 0 && favoured ? { recommended: favoured } : {}),
                    ...(routes.length > 0 && takes ? { takesOf: target?.id ?? 'photo' } : {}),
                    ...(routes.length > 0 && plan.offered ? { offered: true } : {}),
                    ...(action === 'ask' && plan.options.length > 0 ? { options: plan.options } : {}),
                    ...(shownSteps.length > 0 ? { steps: shownSteps } : {}),
                    // The other reading goes with the turn's last message, where the chat offers it.
                    ...(fixed ? {} : alternative),
                    ...(plan.fallback ? { fallback: true } : {}),
                    ...(research ? { research } : {}),
                  } satisfies ChatMeta,
                  createdAt: madeAt,
                };
              };
              // The fix: an edit of the first image, as its own message right after it. A live turn
              // stores it as working when the fix starts, and the page shows it rendering.
              const fixRow = (fix: Pick<NonNullable<Checked['fix']>, 'creationId' | 'reply' | 'suggestions' | 'steps'>, working: string | null) => ({
                id: fixId,
                visitorId: who.visitorId,
                conversation,
                role: 'agent' as const,
                text: fix.reply,
                action: 'edit' as const,
                creationId: fix.creationId,
                settings: { ...used, styleId: 'none' },
                suggestions: fix.suggestions.length > 0 ? fix.suggestions : plan.suggestions,
                meta: {
                  replyTo: userRow.id,
                  chips: chipsAfter,
                  subject: plan.subject,
                  targetId: creationId,
                  fixOf: creationId ?? undefined,
                  ...(fix.steps.length > 0 ? { steps: fix.steps } : {}),
                  ...(working ? { working } : alternative),
                } satisfies ChatMeta,
                createdAt: new Date(madeAt.getTime() + 1),
              });
              const hooks: LoopHooks = live
                ? {
                    doing: (line) => showLive({}, line),
                    fixing: (first, fixCreationId) =>
                      Effect.gen(function* () {
                        yield* saveTurnRow(firstRow(first, true));
                        const row = fixRow({ creationId: fixCreationId, reply: '', suggestions: [], steps: [] }, replyIn('doingFix', plan.lang ?? lang));
                        yield* saveTurnRow(row);
                        current = fixId;
                        liveMeta = { ...row.meta, working: undefined };
                      }).pipe(Effect.catch((err) => Effect.logWarning('chat turn progress not saved', err))),
                  }
                : quietHooks;

              // 4c. One image on a fast model: the loop waits for it, the agent looks at it and writes
              // the reply from what it saw, and fixes it once when it misses the message. A fallback
              // answer is not checked: the agent could not be used for it.
              const checked =
                creationId && madeAs && clock && !plan.fallback
                  ? yield* checkMade({
                      creationId,
                      image: {
                        id: creationId,
                        subject: plan.subject || 'image',
                        what:
                          madeAs === 'new'
                            ? refs.length > 0
                              ? `a new image drawn from ${refs.length === 1 ? 'a reference image' : `${refs.length} reference images`}: ${refs.map((r, i) => `image ${i + 1} the ${describeReference(r)}`).join('; ')}`
                              : 'a new image'
                            : madeAs === 'marked'
                              ? 'an edit of only the area the visitor marked'
                              : madeAs === 'photo'
                                ? 'an edit of the photo the visitor sent with the message'
                                : madeAs === 'earlier photo'
                                  ? `an edit of photo ${photoTarget?.id ?? ''}, which the visitor sent earlier`
                                  : `an edit of image ${target?.id ?? ''} ("${target ? (imageFor.get(target.id)?.subject ?? 'earlier image') : 'earlier image'}")`,
                      },
                      text: body.text,
                      firstReply: reply,
                      lang: plan.lang ?? lang,
                      choice: used.model,
                      who,
                      clock,
                      agentModel,
                      hooks,
                    })
                  : null;
              const fix = checked?.fix ?? null;
              // What the agent saw goes onto the images, so they show it wherever they are seen. An image it
              // never got to look at (too slow, no time or room left) is checked by the critic once it is done.
              if (creationId && clock && !plan.fallback && !toolUsed) {
                yield* checked ? saveAgentCheck(creationId, checked.check, fix?.creationId ?? null) : reviewWhenDone(creationId);
                if (fix) yield* fix.check ? saveAgentCheck(fix.creationId, fix.check) : reviewWhenDone(fix.creationId);
              }

              // The turn's messages as they end. A live turn's are there already, working: this ends them.
              yield* saveTurnRow(firstRow(checked, !!fix));
              if (fix) yield* saveTurnRow(fixRow(fix, null));
              // The turn on its span, and one log line, so it can be read back from the trace.
              const started = [creationId, ...routes.map((r) => r.creationId), fix?.creationId].filter((id): id is string => !!id);
              const shownSteps = [...steps, ...(checked ? [checked.step] : [])];
              yield* annotate({
                'visitor.id': who.visitorId,
                'chat.thread': conversation,
                'chat.user_message_id': userRow.id,
                'chat.agent_message_id': turnId,
                'chat.live': live || undefined,
                'chat.text': body.text,
                'chat.photo_image_id': stored?.imageId,
                'chat.target_id': body.targetId,
                'chat.marks': marks,
                'chat.forced': body.action,
                'chat.action': action,
                'chat.offered': routes.length > 0 && plan.offered ? true : undefined,
                'chat.tool': toolUsed ?? undefined,
                'chat.reply': reply,
                'chat.creation_ids': started.join(','),
                'chat.refs': refs.length > 0 ? refs.map((r) => describeReference(r)) : null,
                'chat.fallback': plan.fallback,
                'chat.steps': shownSteps.length > 0 ? shownSteps : null,
                'chat.research': research,
                'chat.agent_calls': clock ? clock.calls + 1 : 0,
                'chat.check': checked ? { ok: checked.check.ok, flaw: checked.check.flaw, fix: checked.check.fix } : null,
                'chat.fix_id': fix?.creationId,
                'chat.fix_message_id': fix ? fixId : undefined,
                'chat.fix_check': fix?.check ? { ok: fix.check.ok, flaw: fix.check.flaw } : null,
              });
              yield* logReport(`chat ${conversation} ${action}`, !!plan.fallback, [
                plan.fallback ? 'fallback answer' : null,
                live ? 'live' : null,
                checked ? (checked.check.ok ? 'checked ok' : `checked: ${checked.check.flaw ?? 'not ok'}`) : null,
                fix ? `fixed as ${fix.creationId}` : null,
                ...started,
              ]);
            }).pipe(Effect.withSpan('chatTurn'));

            if (live) {
              yield* query((db) =>
                db.insert(chatMessages).values({
                  id: turnId,
                  visitorId: who.visitorId,
                  conversation,
                  role: 'agent',
                  text: '',
                  action: null,
                  creationId: null,
                  settings: chips,
                  suggestions: [],
                  meta: { replyTo: userRow.id, chips, working: replyIn('doingThink', lang) } satisfies ChatMeta,
                }),
              );
              // A turn that fails or is stopped ends its working messages with a line that says so.
              const ended = (text: string) => endWorking(text, { ids: [turnId, fixId] }).pipe(Effect.catch((err) => Effect.logWarning('chat turn not ended', err)));
              const jobs = yield* Jobs;
              yield* jobs.start(
                'chat turn',
                turn.pipe(
                  Effect.catchTag('Refusal', (r) => ended(r.message)),
                  Effect.catchCause((cause) =>
                    Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logError('chat turn failed', cause).pipe(Effect.andThen(ended(replyIn('turnFailed', lang)))),
                  ),
                  Effect.onInterrupt(() => ended(replyIn('turnStopped', lang))),
                ),
              );
            } else {
              yield* turn;
            }
            const sent = yield* turnSent(who.visitorId, conversation, userRow.id);
            return sent ?? (yield* Effect.die(new Error('the turn left no reply')));
          }),
        ),
      ),
  ),
);
