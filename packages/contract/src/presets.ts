// The three prompts from the 2026-12-04 comparison. Each has an image saved from the Dream app
// (V4 Models, Realistic v4, 1:1, Enhance off), so the Lab and Reimagine can show Dream's take.

export type Preset = {
  id: string;
  label: string;
  prompt: string;
  why: string;
  dream: { imageId: string; seconds: string; style: string; capturedAt: string };
};

export const PRESETS: Preset[] = [
  {
    id: 'shop-sign',
    label: 'Readable text',
    prompt:
      'A small coffee shop on a rainy Istanbul street at dusk, a hand-painted wooden sign above the door that says OPEN LATE, warm light from the window',
    why: 'Older diffusion models scramble letters.',
    dream: { imageId: 'seed-dream-shop-sign', seconds: '5-8', style: 'Realistic v4', capturedAt: '2026-12-04' },
  },
  {
    id: 'hands',
    label: 'Hands and an oud',
    prompt:
      "Close-up of an old man's hands playing a wooden oud, five fingers on each hand clearly visible, soft window light",
    why: 'Hands were the classic failure, and an oud is easy to draw as a guitar.',
    dream: { imageId: 'seed-dream-hands', seconds: '5-8', style: 'Realistic v4', capturedAt: '2026-12-04' },
  },
  {
    id: 'two-people',
    label: 'Two people',
    prompt:
      'A red-haired woman in a yellow raincoat handing a blue umbrella to a bald man in a grey suit, both smiling, street photo',
    why: 'Older models blend details between two people.',
    dream: { imageId: 'seed-dream-two-people', seconds: '5-8', style: 'Realistic v4', capturedAt: '2026-12-04' },
  },
];

export function getPreset(id: string | null | undefined): Preset | null {
  return PRESETS.find((p) => p.id === id) ?? null;
}

/** Ideas shown under the prompt box on the Create screen. */
export const IDEAS: string[] = [
  'A lighthouse on a cliff during a thunderstorm, waves crashing below',
  'A neon sign in a rainy alley that reads "NOODLES 24H"',
  'A cosy reading nook with a sleeping cat, afternoon sun through lace curtains',
  'A vintage travel poster for Cappadocia with hot air balloons and the title "CAPPADOCIA"',
  'An astronaut tending a vegetable garden on Mars',
  'A street musician playing a saz on the Galata Bridge at sunrise',
];

/** Edits to try on a photo of your own. */
export const PHOTO_IDEAS: string[] = [
  'Make it a watercolor painting',
  'Turn it into a starry night scene',
  'Make it look like a 1970s film photo',
  'Add a hand-painted sign that says "OPEN LATE"',
];
