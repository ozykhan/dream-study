// Prompts the app writes for the image models.

import type { ReferenceRole } from '@dream-study/contract/boards';
import { isFluxModel, type EditModelId, type ImageModelId, type MaskModelId } from '@dream-study/contract/models';
import { applyStyle, getStyle } from '@dream-study/contract/styles';
import type { Critique } from './critic';

/** A colour of the thread's moodboard: its name as the agent read it ("deep navy") and its hex code. */
export type PaletteColour = { name: string; hex: string };

/**
 * Where the first sentence of a prompt ends: after a full stop, ! or ? that is outside double
 * quotes and followed by a new sentence. -1 when the prompt is one sentence.
 */
function firstSentenceEnd(prompt: string): number {
  let quoted = false;
  for (let i = 0; i < prompt.length - 2; i++) {
    const ch = prompt[i];
    if (ch === '"' || ch === '“' || ch === '”') quoted = ch === '“' ? true : ch === '”' ? false : !quoted;
    else if (!quoted && (ch === '.' || ch === '!' || ch === '?') && /\s/.test(prompt[i + 1]) && /^\s+[\p{Lu}"“]/u.test(prompt.slice(i + 1))) return i + 1;
  }
  return -1;
}

const escapeRe = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The first mention of each palette colour gets its hex code: "deep navy" becomes "deep navy (color #0b1f3a)". */
export function withHexCodes(prompt: string, palette: ReadonlyArray<PaletteColour>): string {
  const hexOf = new Map<string, string>();
  for (const c of palette) {
    const name = c.name.trim().toLowerCase();
    if (name && /^#[0-9a-f]{6}$/i.test(c.hex) && !hexOf.has(name)) hexOf.set(name, c.hex.toLowerCase());
  }
  if (hexOf.size === 0) return prompt;
  // Longest names first, so "deep navy" is taken before "navy".
  const names = [...hexOf.keys()].sort((a, b) => b.length - a.length).map(escapeRe);
  const used = new Set<string>();
  const find = new RegExp(`(?<![\\p{L}#])(${names.join('|')})(?![\\p{L}])(?! \\((?:color|hex) #)`, 'giu');
  // Words in quotes are what the image must show, letter for letter, so they are left as they are.
  return prompt
    .split(/("[^"]*"|“[^”]*”)/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(find, (m) => {
            const key = m.toLowerCase();
            if (used.has(key)) return m;
            used.add(key);
            return `${m} (color ${hexOf.get(key)})`;
          }),
    )
    .join('');
}

/**
 * The prompt for a new image, shaped for the model routing picked. The agent writes one prompt
 * before the model is known, so anything that holds for one model only is done here, in code, with
 * no extra model call.
 *
 * FLUX (FLUX 3.1 Fast, and FLUX.2 [dev] before it), from Black Forest Labs' prompting guide (read 2026-12-06): earlier words weigh
 * more and the order is subject, action, style, context, so the style sentence goes right after
 * the first sentence instead of last; and it follows hex codes that sit next to the thing they
 * colour, so the moodboard's colours the prompt names get their codes.
 * GPT Image has no such guidance: the style stays last and colours stay as words.
 */
export function promptForModel(model: ImageModelId, prompt: string, styleId: string | null | undefined, palette?: ReadonlyArray<PaletteColour> | null): string {
  if (!isFluxModel(model)) return applyStyle(prompt, styleId);
  const base = palette && palette.length > 0 ? withHexCodes(prompt.trim(), palette) : prompt.trim();
  const suffix = getStyle(styleId).suffix;
  if (!suffix) return base;
  const end = firstSentenceEnd(base);
  if (end < 0) return applyStyle(base, styleId);
  return `${base.slice(0, end)} ${suffix} ${base.slice(end).trim()}`;
}

/**
 * The edit prompt for Reimagine when the old image itself goes to the model. With the critic's
 * list it names each fix; without one (the critic failed or found nothing) it asks in general
 * terms. An app badge on the old image is left out, since the remake is not that app's render.
 */
export function reimagineEditPrompt(originalPrompt: string, critique?: Critique | null): string {
  const parts = ["Make this picture again with today's image quality. Keep its composition, framing, subjects, poses, colours and mood."];
  const fixes = critique?.fixes ?? [];
  if (fixes.length > 0) {
    parts.push(`Fix these problems: ${fixes.map((f, i) => `${i + 1}. ${f.replace(/[.\s]+$/, '')}.`).join(' ')}`);
  } else {
    parts.push('Redraw anything garbled or malformed, such as hands, faces, objects and lettering.');
  }
  if (critique?.watermark === 'app') parts.push("Leave out the app's watermark badge.");
  parts.push(`It should match this description, with any words in it spelled exactly as written: ${originalPrompt.trim()}`);
  return parts.join(' ');
}

/** Shown as the prompt sent for a removal: FLUX Erase gets none. */
export const ERASE_NOTE = 'No prompt: FLUX Erase works from the image and the marked area alone.';

/**
 * The prompt for an edit of a marked area. The agent writes what the area should show; FLUX.1 Fill
 * [pro] takes that as a description of the fill, GPT Image 2 as an instruction about the mask.
 */
export function maskEditPrompt(model: MaskModelId, area: string): string {
  if (model === 'flux-erase') return ERASE_NOTE;
  const what = area.trim().replace(/[.\s]+$/, '');
  if (model === 'flux-fill-pro') return `${what}. Match the surrounding image: the same style, light, colours and perspective.`;
  return `Change only the masked area so it shows: ${what}. Keep anything new, and all of its words, fully inside the masked area. Match the rest of the image in style, light, colours and perspective, and leave everything outside the mask exactly as it is.`;
}

/**
 * What each reference image is for, as the line that names it: a subject to keep as it is, or the
 * one part of the look to take from it. Black Forest Labs' guide names inputs "image 1", "image 2" by
 * their order and says what to take from each (docs.bfl.ai, multi-image compositing, read 2026-12-09);
 * DeerFlow's ad template opens with such a map, and ComfyArt sends a mode with every reference.
 */
const ROLE_LINES: Record<ReferenceRole, string> = {
  product: 'is the product: keep its shape, label, colours and materials exactly as they are',
  character: 'is the character: keep the same face, hair, build and clothing',
  place: 'is the place: keep its layout, architecture and landmarks',
  lighting: 'sets the light: take its direction, colour and softness, not its subject',
  texture: 'sets the textures and materials, not the subject',
  color: 'sets the palette, not the subject',
  composition: 'sets the framing and composition, not the subject',
  mood: 'sets the mood, not the subject',
  look: 'sets the look: its rendering style, palette and light, not its subject',
  series: 'is an earlier picture in this series: keep its rendering style, palette, light and materials, and keep any product or character it shows looking the same',
};

/** "Image 1 is the product: keep its shape...": one line per reference, in the order the model gets them. */
export function roleLines(refs: ReadonlyArray<{ role: ReferenceRole }>): string[] {
  return refs.map((r, i) => `Image ${i + 1} ${ROLE_LINES[r.role] ?? ROLE_LINES.look}.`);
}

/**
 * The prompt for a new image drawn from reference images. The role lines open it, so the model reads
 * what each image is for before what to draw; then the picture, shaped as for a model of the same
 * family (FLUX edit models as FLUX: the style after the first sentence and the board's colours with
 * their codes; Nano Banana as GPT Image: the style last, colours in words). It ends
 * by telling the model to take nothing else, since an edit model's habit is to change the first image.
 * `written` is a prompt written for this creation by hand, which is kept as it is.
 */
export function referencedPrompt(
  model: EditModelId,
  args: { prompt: string; styleId: string | null | undefined; palette?: ReadonlyArray<PaletteColour> | null; written?: string | null },
  refs: ReadonlyArray<{ role: ReferenceRole }>,
): string {
  const picture = (args.written ?? promptForModel(isFluxModel(model) ? 'flux-3.1-fast' : 'gpt-image-2.6', args.prompt, args.styleId, args.palette)).trim().replace(/\s*[.]+$/, '');
  const keeps = refs.some((r) => r.role === 'product' || r.role === 'character' || r.role === 'place' || r.role === 'series');
  return [
    ...roleLines(refs),
    `Make a new picture: ${picture}.`,
    keeps ? 'Take nothing else from the reference images.' : 'Show only what this description names: take no subject from the reference images.',
  ].join(' ');
}
