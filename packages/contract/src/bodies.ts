// Request bodies. The server decodes each one with these Schemas, and a body that fails is
// answered with a 400 naming its first problem, so each check carries the message people see.

import { Effect, Schema, SchemaGetter } from 'effect';
import { isAspect, type AspectId } from './aspect';
import { BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, CAPTION_MAX, isPinSubject, isReferenceTag, NOTE_MAX, type PinSubject, type ReferenceTag } from './boards';
import { isDarkroomAspect } from './darkroom';
import { Marks } from './marks';
import { isStyleId } from './styles';

/** Trims a string on the way in. */
const Trimmed = Schema.String.pipe(
  Schema.decodeTo(Schema.String, { decode: SchemaGetter.transform((s: string) => s.trim()), encode: SchemaGetter.transform((s: string) => s) }),
);

/** A string field with a default for when it is missing or undefined, as a form field can be. */
const withDefault = <S extends Schema.Top & { readonly Encoded: string }>(schema: S, fallback: string) =>
  Schema.withDecodingDefault<S>(Effect.succeed(fallback))(schema);

const prompt = Trimmed.pipe(
  Schema.annotate({ message: 'Write a prompt first.' }),
  Schema.check(Schema.isMinLength(3, { message: 'Write a few more words.' }), Schema.isMaxLength(1000, { message: 'Keep the prompt under 1,000 characters.' })),
  Schema.annotateKey({ messageMissingKey: 'Write a prompt first.' }),
);

const aspect = withDefault(Schema.String.pipe(Schema.refine((a: string): a is AspectId => isAspect(a), { message: 'Unknown aspect ratio.' })), '1:1');

const styleId = withDefault(Schema.String.check(Schema.makeFilter((s: string) => isStyleId(s), { message: 'Unknown style.' })), 'none');

export const CreateBody = Schema.Struct({
  prompt,
  styleId,
  aspect,
  model: Schema.Literals(['auto', 'fast', 'best']).pipe(Schema.withDecodingDefault(Effect.succeed('auto' as const))),
});

export const LabBody = Schema.Struct({
  prompt,
  presetId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(40))).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  styleId,
  aspect,
});

/** `aspect` is the shape the image will have, so the rewrite composes for it. Optional, for pages from before it. */
export const EnhanceBody = Schema.Struct({ prompt, aspect: Schema.optional(Schema.String) });

/** A Darkroom image: a prompt and one of the shapes the mesh makes. */
export const DarkroomBody = Schema.Struct({
  prompt,
  aspect: withDefault(Schema.String.check(Schema.makeFilter((a: string) => isDarkroomAspect(a), { message: 'Darkroom makes square, 3:4, 4:3, 9:16 and 16:9 images.' })), '1:1'),
});

/**
 * What the agent did with a message. `settings`, `answer` and `ask` render nothing. "directions" is
 * a set side by side, each its own image: routes of a brief, or takes of one change to an image.
 * "ask" is a question to the visitor, with answers to tap, before anything is made.
 */
export const ChatAction = Schema.Literals(['create', 'edit', 'settings', 'answer', 'directions', 'ask']);
export type ChatAction = typeof ChatAction.Type;

const message = Trimmed.pipe(
  Schema.annotate({ message: 'Write a message first.' }),
  Schema.check(Schema.isMinLength(1, { message: 'Write a message first.' }), Schema.isMaxLength(1000, { message: 'Keep the message under 1,000 characters.' })),
  Schema.annotateKey({ messageMissingKey: 'Write a message first.' }),
);

/**
 * One chat message with the chips as they are. `targetId` is an earlier image the visitor
 * clicked; `action` is set by the one-tap "instead" button, to make the agent take the other reading,
 * or as "directions" to ask for a set: routes of a brief, or with a photo or a clicked image, takes
 * of the change (pages before 2026-12-06 sent it from a Directions switch; the agent now offers
 * routes of an open brief on its own). `pick` goes with one route or take of an earlier set (its image's
 * creation id): nothing is rendered; the thread follows a route from then on, and a take becomes
 * the image later changes apply to.
 */
export const ChatBody = Schema.Struct({
  text: message,
  styleId,
  aspect,
  model: Schema.Literals(['auto', 'fast', 'best']).pipe(Schema.withDecodingDefault(Effect.succeed('auto' as const))),
  targetId: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(80)))),
  action: Schema.optional(Schema.NullOr(Schema.Literals(['create', 'edit', 'directions']))),
  pick: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(80)))),
  /** The thread the message goes to (a ChatView's `thread`, as text); the visitor's latest thread when missing. */
  thread: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(12)))),
  /** Marks on the clicked image or the attached photo: the change goes only there. */
  marks: Schema.optional(Schema.NullOr(Marks)),
  /**
   * Return at once with the agent's turn still working, and poll it (GET /chat/turn) to see each
   * step as it happens. Without it the request waits for the whole turn, as before.
   */
  live: Schema.optional(Schema.Boolean),
  /**
   * Run a tool on the image in `targetId` instead of asking the agent: `upscale` (2x) or `cutout`
   * (the subject on a transparent background). The new image joins the thread as the reply.
   */
  tool: Schema.optional(Schema.NullOr(Schema.Literals(['upscale', 'cutout']))),
});
export const UnlockBody = Schema.Struct({ code: Trimmed.check(Schema.isMinLength(1), Schema.isMaxLength(200)) });
export const AlbumBody = Schema.Struct({
  name: Trimmed.check(Schema.isMinLength(1, { message: 'Name the album.' }), Schema.isMaxLength(60, { message: 'Keep the name under 60 characters.' })),
});
export const AlbumItemBody = Schema.Struct({ creationId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)) });

// ---------- moodboards ----------

const boardName = Trimmed.check(
  Schema.isMinLength(1, { message: 'Name the board.' }),
  Schema.isMaxLength(BOARD_NAME_MAX, { message: `Keep the name under ${BOARD_NAME_MAX} characters.` }),
);
const boardDescription = Schema.NullOr(Trimmed.check(Schema.isMaxLength(BOARD_DESCRIPTION_MAX, { message: `Keep the description under ${BOARD_DESCRIPTION_MAX} characters.` })));

export const BoardBody = Schema.Struct({ name: boardName, description: Schema.optional(boardDescription) });

/** A change to a board: its name, its description or both. */
export const BoardPatchBody = Schema.Struct({
  name: Schema.optional(boardName),
  description: Schema.optional(boardDescription),
});

/** A pin from JSON: one of the visitor's images (`creationId`) or a written note (`note`). A reference image comes as a form instead (PinForm). */
export const PinBody = Schema.Struct({
  creationId: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
  note: Schema.optional(
    Trimmed.check(Schema.isMinLength(1, { message: 'Write the note first.' }), Schema.isMaxLength(NOTE_MAX, { message: `Keep the note under ${NOTE_MAX} characters.` })),
  ),
});

/** A change to a pin: make it the hero (or not), rewrite its caption or tag, or say what it shows (null: only its look). */
export const PinPatchBody = Schema.Struct({
  hero: Schema.optional(Schema.Boolean),
  caption: Schema.optional(Trimmed.check(Schema.isMaxLength(CAPTION_MAX, { message: `Keep the caption under ${CAPTION_MAX} characters.` }))),
  tag: Schema.optional(Schema.String.pipe(Schema.refine((t: string): t is ReferenceTag => isReferenceTag(t), { message: 'Unknown tag.' }))),
  subject: Schema.optional(Schema.NullOr(Schema.String.pipe(Schema.refine((t: string): t is PinSubject => isPinSubject(t), { message: 'Unknown role.' })))),
});

/** The board a thread on Create uses (null for none). `thread` is a ChatView's `thread`, as text; the current thread when missing. */
export const ChatBoardBody = Schema.Struct({
  thread: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(12)))),
  boardId: Schema.NullOr(Schema.String.check(Schema.isMaxLength(80))),
});
