// Image and chat models. Text-to-image and chat go through Singular, at Singular's catalog
// prices (images at 1024x1024; chat per million tokens from api.impossi.build/pricing.json).
// Photo edits go through fal, because Singular takes no image input; their prices are fal's
// list prices. Neither returns a cost with an image, so these are what the app counts and shows.

export type ImageModelId = 'flux-2-dev' | 'gpt-image-2';
export type EditModelId = 'flux-2-edit' | 'nano-banana-2-edit';
export type AnyModelId = ImageModelId | EditModelId;
export type Tier = 'fast' | 'best';
export type Provider = 'singular' | 'fal';

type ModelBase = {
  tier: Tier;
  label: string;
  maker: string;
  pricePerImageUsd: number;
  /** Seconds per image, measured through the provider (three runs or more each). */
  measuredSeconds: [number, number];
  strengths: string;
};

export type ImageModel = ModelBase & {
  id: ImageModelId;
  provider: 'singular';
  /** Sizes requested from Singular. Other aspect ratios are cropped from the closest one. */
  sizes: Array<[number, number]>;
};

export type EditModel = ModelBase & {
  id: EditModelId;
  provider: 'fal';
  /** fal's model id. */
  endpoint: string;
  pricing: string;
};

export type AnyModel = ImageModel | EditModel;

export const IMAGE_MODELS: Record<ImageModelId, ImageModel> = {
  'flux-2-dev': {
    id: 'flux-2-dev',
    tier: 'fast',
    label: 'FLUX.2 [dev]',
    maker: 'Black Forest Labs',
    provider: 'singular',
    pricePerImageUsd: 0.0215333424,
    measuredSeconds: [10, 22], // 22 eval renders through Singular on 2026-12-04; two more took 29 and 34 s
    sizes: [
      [1024, 1024],
      [864, 1152],
      [1152, 864],
      [720, 1280],
      [1280, 720],
      [832, 1248],
      [1248, 832],
    ],
    strengths: 'Photos, scenes and text, fast and cheap',
  },
  'gpt-image-2': {
    id: 'gpt-image-2',
    tier: 'best',
    label: 'GPT Image 2',
    maker: 'OpenAI',
    provider: 'singular',
    pricePerImageUsd: 0.06914947356,
    measuredSeconds: [33, 42], // 22 eval renders through Singular on 2026-12-04; one earlier render took 102 s
    sizes: [
      [1024, 1024],
      [1024, 1536],
      [1536, 1024],
    ],
    strengths: 'Fiddly objects such as instruments, and groups of people, slower and pricier',
  },
};

/** Photo edits, through fal. Sources: fal.ai/models/fal-ai/flux-2/edit and fal.ai/models/fal-ai/nano-banana-2/edit. */
export const EDIT_MODELS: Record<EditModelId, EditModel> = {
  'flux-2-edit': {
    id: 'flux-2-edit',
    tier: 'fast',
    label: 'FLUX.2 [dev] edit',
    maker: 'Black Forest Labs',
    provider: 'fal',
    endpoint: 'fal-ai/flux-2/edit',
    // $0.012 per megapixel of input (fal resizes it to 1 MP) and of output; outputs here are at most 1 MP.
    pricePerImageUsd: 0.024,
    pricing: '$0.012 per megapixel in and out',
    measuredSeconds: [13, 20], // three edits through fal's queue on 2026-12-04
    strengths: 'Restyling, backgrounds and lighting, at a third of the price',
  },
  'nano-banana-2-edit': {
    id: 'nano-banana-2-edit',
    tier: 'best',
    label: 'Nano Banana 2',
    maker: 'Google',
    provider: 'fal',
    endpoint: 'fal-ai/nano-banana-2/edit',
    pricePerImageUsd: 0.08,
    pricing: '$0.08 an image at 1K',
    measuredSeconds: [13, 15], // three edits through fal's queue on 2026-12-04
    strengths: 'Text, specific objects and groups of people, at about three times the price',
  },
};

export const FAST_MODEL: ImageModelId = 'flux-2-dev';
export const BEST_MODEL: ImageModelId = 'gpt-image-2';
export const FAST_EDIT_MODEL: EditModelId = 'flux-2-edit';
export const BEST_EDIT_MODEL: EditModelId = 'nano-banana-2-edit';

export function modelForTier(tier: Tier): ImageModel {
  return IMAGE_MODELS[tier === 'fast' ? FAST_MODEL : BEST_MODEL];
}

export function editModelForTier(tier: Tier): EditModel {
  return EDIT_MODELS[tier === 'fast' ? FAST_EDIT_MODEL : BEST_EDIT_MODEL];
}

/** A text-to-image model (Singular), or null. */
export function imageModel(id: string | null | undefined): ImageModel | null {
  return id && id in IMAGE_MODELS ? IMAGE_MODELS[id as ImageModelId] : null;
}

/** A photo edit model (fal), or null. */
export function editModel(id: string | null | undefined): EditModel | null {
  return id && id in EDIT_MODELS ? EDIT_MODELS[id as EditModelId] : null;
}

/** Any model the app knows, or null. */
export function anyModel(id: string | null | undefined): AnyModel | null {
  return imageModel(id) ?? editModel(id);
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
