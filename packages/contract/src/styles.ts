// Styles are prompt templates: the user's prompt goes first, the style's look is added after it.
// Each has a thumbnail in public/styles/<id>.webp once scripts/style-thumbs.ts has run, and a
// gradient until then.

export type Style = {
  id: string;
  name: string;
  suffix: string;
  /** CSS background for the card when there is no thumbnail yet. */
  swatch: string;
};

export const STYLES: Style[] = [
  { id: 'none', name: 'No style', suffix: '', swatch: 'linear-gradient(135deg, #3a3f4b, #23262e)' },
  {
    id: 'realistic',
    name: 'Realistic',
    suffix: 'Photorealistic, natural light, shot on a 35mm lens, sharp focus, true-to-life colour.',
    swatch: 'linear-gradient(135deg, #6b7b8c, #2d3640)',
  },
  {
    id: 'golden-hour',
    name: 'Golden hour',
    suffix: 'Warm golden-hour sunlight, long soft shadows, light haze, cinematic photograph.',
    swatch: 'linear-gradient(135deg, #f4b35e, #b8562f)',
  },
  {
    id: 'anime',
    name: 'Anime',
    suffix: 'Anime illustration, clean line art, cel shading, vivid colours, detailed background.',
    swatch: 'linear-gradient(135deg, #ff8fb1, #6a7cff)',
  },
  {
    id: 'watercolor',
    name: 'Watercolour',
    suffix: 'Loose watercolour painting on textured paper, soft bleeding edges, gentle muted palette.',
    swatch: 'linear-gradient(135deg, #9ad0d8, #e9c6d8)',
  },
  {
    id: 'oil',
    name: 'Oil painting',
    suffix: 'Oil painting with visible impasto brushstrokes, rich colour, classical composition.',
    swatch: 'linear-gradient(135deg, #8c5a2b, #2e3b55)',
  },
  {
    id: 'comic',
    name: 'Comic',
    suffix: 'Comic book art, bold ink outlines, halftone shading, dynamic framing.',
    swatch: 'linear-gradient(135deg, #ffd23f, #ee4266)',
  },
  {
    id: 'pixel',
    name: 'Pixel art',
    suffix: '16-bit pixel art, limited palette, crisp square pixels, no blur.',
    swatch: 'linear-gradient(135deg, #3bceac, #0e7c7b)',
  },
  {
    id: '3d',
    name: '3D render',
    suffix: 'Stylised 3D render, soft global illumination, smooth clay-like materials, studio backdrop.',
    swatch: 'linear-gradient(135deg, #b8c0ff, #8187dc)',
  },
  {
    id: 'line',
    name: 'Line art',
    suffix: 'Minimal black ink line drawing on white paper, even line weight, no shading.',
    swatch: 'linear-gradient(135deg, #f5f5f5, #9a9a9a)',
  },
  {
    id: 'neon',
    name: 'Neon night',
    suffix: 'Neon-lit night scene, saturated magenta and cyan light, reflections on wet surfaces.',
    swatch: 'linear-gradient(135deg, #ff2e97, #2de2e6)',
  },
  {
    id: 'poster',
    name: 'Poster',
    suffix: 'Bold graphic poster design, flat colours, strong shapes, clean layout.',
    swatch: 'linear-gradient(135deg, #ff6b35, #004e89)',
  },
  {
    id: 'isometric',
    name: 'Isometric',
    suffix: 'Isometric illustration, clean geometry, soft pastel colours, miniature diorama feel.',
    swatch: 'linear-gradient(135deg, #a0e7e5, #b4f8c8)',
  },
  {
    id: 'fantasy',
    name: 'Fantasy',
    suffix: 'Epic fantasy painting, dramatic lighting, rich painterly detail, sense of scale.',
    swatch: 'linear-gradient(135deg, #5f0f40, #0f4c5c)',
  },
];

export function getStyle(id: string | null | undefined): Style {
  return STYLES.find((s) => s.id === id) ?? STYLES[0];
}

export function isStyleId(id: unknown): boolean {
  return typeof id === 'string' && STYLES.some((s) => s.id === id);
}

/** The prompt sent to the image model. */
export function applyStyle(prompt: string, styleId: string | null | undefined): string {
  const style = getStyle(styleId);
  const base = prompt.trim();
  if (!style.suffix) return base;
  const joiner = /[.!?]$/.test(base) ? ' ' : '. ';
  return `${base}${joiner}${style.suffix}`;
}
