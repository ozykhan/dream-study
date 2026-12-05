// Prompts the app writes for the image models.

import type { MaskModelId } from '@dream-study/contract/models';
import type { Critique } from './critic';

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

/**
 * The prompt for an edit of a marked area. The agent writes what the area should show; FLUX.1 Fill
 * [pro] takes that as a description of the fill, GPT Image 2 as an instruction about the mask.
 */
export function maskEditPrompt(model: MaskModelId, area: string): string {
  const what = area.trim().replace(/[.\s]+$/, '');
  if (model === 'flux-fill-pro') return `${what}. Match the surrounding image: the same style, light, colours and perspective.`;
  return `Change only the masked area so it shows: ${what}. Keep anything new, and all of its words, fully inside the masked area. Match the rest of the image in style, light, colours and perspective, and leave everything outside the mask exactly as it is.`;
}
