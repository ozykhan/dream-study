// Moodboards: a visitor's boards of pinned images and notes. A board is attached to a thread on
// Create, and the chat agent writes that thread's prompts in the board's look. These are the plain
// values both sides use; the shapes the API sends are in views.ts.

/** What an image pin brings to the board. `generated` is an image made in the app; the rest are references. */
export const PIN_TAGS = ['generated', 'lighting', 'texture', 'color', 'composition', 'mood'] as const;
export type PinTag = (typeof PIN_TAGS)[number];

/** The tags a reference can carry (everything but `generated`). */
export const REFERENCE_TAGS = PIN_TAGS.filter((t) => t !== 'generated') as ReadonlyArray<Exclude<PinTag, 'generated'>>;
export type ReferenceTag = (typeof REFERENCE_TAGS)[number];

export const isPinTag = (t: string): t is PinTag => (PIN_TAGS as ReadonlyArray<string>).includes(t);
export const isReferenceTag = (t: string): t is ReferenceTag => (REFERENCE_TAGS as ReadonlyArray<string>).includes(t);

/**
 * What an image pin shows that new images should show again: a product, a character or a place.
 * It sits next to the look tag: a pin with a subject goes to the image model to be kept as it is,
 * one without lends only its look (its tag says which part of it).
 */
export const PIN_SUBJECTS = ['product', 'character', 'place'] as const;
export type PinSubject = (typeof PIN_SUBJECTS)[number];
export const isPinSubject = (t: string): t is PinSubject => (PIN_SUBJECTS as ReadonlyArray<string>).includes(t);

export const SUBJECT_LABELS: Record<PinSubject, string> = { product: 'Product', character: 'Character', place: 'Place' };

/**
 * The role a reference image plays when it goes to the image model with a prompt: a subject to
 * keep, a part of the look to take (a reference's tag), `look` for an image made here, `series`
 * for the image of the route the thread follows.
 */
export const REFERENCE_ROLES = [...PIN_SUBJECTS, 'lighting', 'texture', 'color', 'composition', 'mood', 'look', 'series'] as const;
export type ReferenceRole = (typeof REFERENCE_ROLES)[number];
export const isReferenceRole = (t: string): t is ReferenceRole => (REFERENCE_ROLES as ReadonlyArray<string>).includes(t);

/** A role as the page names it, under a reference's thumbnail. */
export const ROLE_LABELS: Record<ReferenceRole, string> = {
  product: 'Product',
  character: 'Character',
  place: 'Place',
  lighting: 'Light',
  texture: 'Texture',
  color: 'Colour',
  composition: 'Composition',
  mood: 'Mood',
  look: 'Look',
  series: 'Route',
};

/** The role a board pin plays as a reference: its subject when it has one, else its look tag (`look` for an image made here). */
export function pinRole(tag: string, subject: string | null | undefined): ReferenceRole {
  if (subject && isPinSubject(subject)) return subject;
  return isReferenceTag(tag) ? tag : 'look';
}

/** The filter tabs on a board, in order: one per tag, then the notes. */
export const TAG_LABELS: Record<PinTag | 'note', string> = {
  generated: 'Generated',
  lighting: 'Lighting',
  texture: 'Texture',
  color: 'Colour',
  composition: 'Composition',
  mood: 'Mood',
  note: 'Notes',
};

export const MAX_BOARDS = 30;
export const MAX_PINS = 48;
export const BOARD_NAME_MAX = 60;
export const BOARD_DESCRIPTION_MAX = 240;
export const NOTE_MAX = 500;
export const CAPTION_MAX = 160;
/** Colours worked out from a board's images. */
export const PALETTE_SIZE = 5;
