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
