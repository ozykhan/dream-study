// Image and chat models used through Singular. Prices are Singular's catalog prices
// (images at 1024x1024; chat per million tokens from api.impossi.build/pricing.json).
// Singular returns no cost with an image, so these are what the app counts and shows.

export type ImageModelId = 'flux-2-dev' | 'gpt-image-2';
export type Tier = 'fast' | 'best';

export type ImageModel = {
  id: ImageModelId;
  tier: Tier;
  label: string;
  maker: string;
  pricePerImageUsd: number;
  /** Seconds per image measured through Singular on 2026-12-04, three prompts each. */
  measuredSeconds: [number, number];
  /** Sizes requested from Singular. Other aspect ratios are cropped from the closest one. */
  sizes: Array<[number, number]>;
  strengths: string;
};

export const IMAGE_MODELS: Record<ImageModelId, ImageModel> = {
  'flux-2-dev': {
    id: 'flux-2-dev',
    tier: 'fast',
    label: 'FLUX.2 [dev]',
    maker: 'Black Forest Labs',
    pricePerImageUsd: 0.0215333424,
    measuredSeconds: [14, 19],
    sizes: [
      [1024, 1024],
      [864, 1152],
      [1152, 864],
      [720, 1280],
      [1280, 720],
      [832, 1248],
      [1248, 832],
    ],
    strengths: 'Photos, scenes and short text, fast and cheap',
  },
  'gpt-image-2': {
    id: 'gpt-image-2',
    tier: 'best',
    label: 'GPT Image 2',
    maker: 'OpenAI',
    pricePerImageUsd: 0.06914947356,
    measuredSeconds: [36, 102],
    sizes: [
      [1024, 1024],
      [1024, 1536],
      [1536, 1024],
    ],
    strengths: 'Readable text, specific objects and busy scenes, slower and pricier',
  },
};

export const FAST_MODEL: ImageModelId = 'flux-2-dev';
export const BEST_MODEL: ImageModelId = 'gpt-image-2';

export function modelForTier(tier: Tier): ImageModel {
  return IMAGE_MODELS[tier === 'fast' ? FAST_MODEL : BEST_MODEL];
}

export function imageModel(id: string | null | undefined): ImageModel | null {
  return id && id in IMAGE_MODELS ? IMAGE_MODELS[id as ImageModelId] : null;
}

export type ChatRates = { inPerMillionUsd: number; outPerMillionUsd: number };

export const CHAT_RATES: Record<string, ChatRates> = {
  'anthropic/claude-haiku-5.5': { inPerMillionUsd: 0.09500004, outPerMillionUsd: 0.4750002 },
  'anthropic/claude-haiku-4.5': { inPerMillionUsd: 0.9500004, outPerMillionUsd: 4.750002 },
};

/** Unknown chat models are counted at Haiku 4.5's rate, the higher of the two, so the cap stays safe. */
export function chatCostUsd(model: string, promptTokens: number, completionTokens: number): number {
  const rates = CHAT_RATES[model] ?? CHAT_RATES['anthropic/claude-haiku-4.5'];
  return (promptTokens * rates.inPerMillionUsd + completionTokens * rates.outPerMillionUsd) / 1_000_000;
}

export function formatUsd(n: number): string {
  if (!Number.isFinite(n)) return '$0';
  if (n === 0) return '$0';
  if (n < 0.01) return `$${Number(n.toPrecision(2))}`;
  return `$${Number(n.toPrecision(3))}`;
}

export function formatSeconds(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '';
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`;
}
