// Image and chat models. Every image, from a prompt or from a photo, is made on fal at fal's
// list prices; fal returns no cost with an image, so these are what the app counts and shows.
// Chat (the agent, the classifier, Enhance, the critic, the eval judge) goes through Singular,
// per million tokens from api.impossi.build/pricing.json. Until 2026-12-04 the text-to-image
// renders went through Singular too; rows from then keep their provider and cost.

export type ImageModelId = 'flux-2-dev' | 'gpt-image-2';
export type EditModelId = 'flux-2-edit' | 'nano-banana-2-edit';
/** Edits of a marked area: the model gets the image and a mask, and paints only inside the mask. */
export type MaskModelId = 'flux-fill-pro' | 'gpt-image-2-mask' | 'flux-erase';
/** Tools that change a finished image with no prompt: a bigger copy, or its subject cut out. */
export type ImageTool = 'upscale' | 'cutout';
export type ToolModelId = 'seedvr-upscale' | 'bria-rmbg';
export type AnyModelId = ImageModelId | EditModelId | MaskModelId | ToolModelId;
export type Tier = 'fast' | 'best';
export type Provider = 'singular' | 'fal';
/** Who made a creation: the paid providers, or the mesh (Darkroom), which costs no money. */
export type RenderProvider = Provider | 'mesh';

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
  provider: 'fal';
  /** fal's model id. */
  endpoint: string;
  pricing: string;
  /** Sizes requested from fal. Other aspect ratios are cropped from the closest one. */
  sizes: Array<[number, number]>;
};

export type EditModel = ModelBase & {
  id: EditModelId;
  provider: 'fal';
  /** fal's model id. */
  endpoint: string;
  pricing: string;
};

export type MaskModel = ModelBase & {
  id: MaskModelId;
  provider: 'fal';
  /** fal's model id. */
  endpoint: string;
  pricing: string;
};

export type ToolModel = ModelBase & {
  id: ToolModelId;
  tool: ImageTool;
  provider: 'fal';
  /** fal's model id. */
  endpoint: string;
  pricing: string;
};

export type AnyModel = ImageModel | EditModel | MaskModel | ToolModel;

/** Text to image, through fal. Sources: fal.ai/models/fal-ai/flux-2 and fal.ai/models/openai/gpt-image-2 (read 2026-12-04). */
export const IMAGE_MODELS: Record<ImageModelId, ImageModel> = {
  'flux-2-dev': {
    id: 'flux-2-dev',
    tier: 'fast',
    label: 'FLUX.2 [dev]',
    maker: 'Black Forest Labs',
    provider: 'fal',
    endpoint: 'fal-ai/flux-2',
    // $0.012 per megapixel of output, rounded up; every size below is at most 1 MP (1024x1024).
    pricePerImageUsd: 0.012,
    pricing: '$0.012 per megapixel',
    // Measured through Singular on 2026-12-04 (22 eval renders), not yet on fal. Once six renders
    // on fal have finished, the app shows their times instead (typicalSeconds in apps/api/src/views.ts).
    measuredSeconds: [10, 22],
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
    provider: 'fal',
    endpoint: 'openai/gpt-image-2',
    // fal bills it by tokens and defaults to high quality (about $0.21 at 1024x1024). The app asks
    // for medium (GPT_IMAGE_QUALITY): fal's table puts that at $0.06 at 1024x1024 and less at the
    // other sizes below, which all have fewer pixels.
    pricePerImageUsd: 0.06,
    pricing: 'about $0.06 an image at medium quality (fal bills it by tokens)',
    // Measured through Singular on 2026-12-04 (22 eval renders), not yet on fal; see FLUX.2 above.
    measuredSeconds: [33, 42],
    // fal takes any width and height in multiples of 16 from 655,360 to 8,294,400 pixels, so
    // GPT Image 2 renders every aspect ratio at FLUX.2's sizes, with no crop.
    sizes: [
      [1024, 1024],
      [864, 1152],
      [1152, 864],
      [720, 1280],
      [1280, 720],
      [832, 1248],
      [1248, 832],
    ],
    strengths: 'Fiddly objects such as instruments, and groups of people, slower and pricier',
  },
};

/** GPT Image 2's quality on fal. */
export const GPT_IMAGE_QUALITY = 'medium';

/**
 * What the text-to-image models cost through Singular, where the 2026-12-04 comparison and eval
 * renders were made (its catalog prices at 1024x1024). The seed data counts these.
 */
export const SINGULAR_IMAGE_PRICES: Record<ImageModelId, number> = {
  'flux-2-dev': 0.0215333424,
  'gpt-image-2': 0.06914947356,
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

/**
 * Edits of a marked area, through fal. The server sends a crop around the marks (at most 1 MP) and
 * a mask of them, then pastes the result back inside the marks only. Sources:
 * fal.ai/models/fal-ai/flux-pro/v1/fill and fal.ai/models/openai/gpt-image-2/edit (read 2026-12-05).
 */
export const MASK_MODELS: Record<MaskModelId, MaskModel> = {
  'flux-fill-pro': {
    id: 'flux-fill-pro',
    tier: 'fast',
    label: 'FLUX.1 Fill [pro]',
    maker: 'Black Forest Labs',
    provider: 'fal',
    endpoint: 'fal-ai/flux-pro/v1/fill',
    // $0.05 per megapixel, rounded up; the crop sent is at most 1 MP.
    pricePerImageUsd: 0.05,
    pricing: '$0.05 per megapixel',
    // Not measured yet: a guess until six renders have finished (typicalSeconds in apps/api/src/views.ts).
    measuredSeconds: [8, 20],
    strengths: 'Paints only inside the marked area and blends its edge',
  },
  'gpt-image-2-mask': {
    id: 'gpt-image-2-mask',
    tier: 'best',
    label: 'GPT Image 2 edit',
    maker: 'OpenAI',
    provider: 'fal',
    endpoint: 'openai/gpt-image-2/edit',
    // Token-billed: medium quality is about $0.06 at 1 MP out, plus the image and mask going in.
    pricePerImageUsd: 0.08,
    pricing: 'about $0.08 an edit at medium quality (fal bills it by tokens)',
    // Not measured yet: GPT Image 2 took 30 to 42 s from a prompt, so edits are guessed alike.
    measuredSeconds: [30, 45],
    strengths: 'Text and fiddly objects inside the marked area, slower and pricier',
  },
  // A removal model: it takes the crop and the mask and no prompt, and rebuilds what was behind the
  // marked thing. Source: fal.ai/models/fal-ai/flux-pro/v1/erase (read 2026-12-06). On the removal
  // of 2026-12-06 it left plain paper in 7 s where FLUX.1 Fill [pro] drew a new leaf (probe:erase).
  'flux-erase': {
    id: 'flux-erase',
    tier: 'fast',
    label: 'FLUX Erase',
    maker: 'Black Forest Labs',
    provider: 'fal',
    endpoint: 'fal-ai/flux-pro/v1/erase',
    // $0.03 for the first megapixel; the crop sent is at most 1 MP.
    pricePerImageUsd: 0.03,
    pricing: '$0.03 for the first megapixel',
    // One real run took 7 s (2026-12-06): a guess until six have finished.
    measuredSeconds: [5, 12],
    strengths: 'Removes what is marked and rebuilds what was behind it, with no prompt',
  },
};

/** Picks out the object under a tapped point, so the edit covers that thing and not a circle. Source: fal.ai/models/fal-ai/sam-3/image (read 2026-12-05). */
export const SEGMENT_MODEL = { label: 'SAM 3', maker: 'Meta', endpoint: 'fal-ai/sam-3/image', pricePerCallUsd: 0.005 } as const;

/**
 * Tools for a finished image, on fal, with no prompt: Upscale 2x doubles its width and height, and
 * Cut out keeps the main subject on a transparent background (a PNG). Neither goes through the
 * router: the image they start from was already checked when it was made. Sources:
 * fal.ai/models/fal-ai/seedvr/upscale/image and fal.ai/models/fal-ai/bria/background/remove (read 2026-12-09).
 */
export const TOOL_MODELS: Record<ToolModelId, ToolModel> = {
  'seedvr-upscale': {
    id: 'seedvr-upscale',
    tool: 'upscale',
    tier: 'fast',
    label: 'SeedVR2',
    maker: 'ByteDance',
    provider: 'fal',
    endpoint: 'fal-ai/seedvr/upscale/image',
    // "$0.001 per megapixels"; fal doesn't say whether in or out, so the app counts the megapixels
    // out, rounded up (toolPriceUsd): $0.005 for a 1024x1024 image made 2048x2048 (4.2 MP).
    pricePerImageUsd: 0.005,
    pricing: '$0.001 per megapixel',
    // Not measured yet: a guess until six have finished (typicalSeconds in apps/api/src/views.ts).
    measuredSeconds: [5, 20],
    strengths: 'Doubles the size and sharpens detail, for print and big screens',
  },
  'bria-rmbg': {
    id: 'bria-rmbg',
    tool: 'cutout',
    tier: 'fast',
    label: 'Bria RMBG 2.0',
    maker: 'Bria',
    provider: 'fal',
    endpoint: 'fal-ai/bria/background/remove',
    // "$0.018 per image without a prompt"; the app never sends one.
    pricePerImageUsd: 0.018,
    pricing: '$0.018 an image',
    // Not measured yet: a guess until six have finished.
    measuredSeconds: [3, 10],
    strengths: 'Keeps the main subject on a transparent background',
  },
};

/** The model each tool runs on. */
export const TOOL_MODEL: Record<ImageTool, ToolModelId> = { upscale: 'seedvr-upscale', cutout: 'bria-rmbg' };

/** How much Upscale makes an image bigger, on each side. 2x only: a 4x PNG of a 1 MP image would be tens of MB in the database. */
export const UPSCALE_FACTOR = 2;
/**
 * The largest image Upscale takes: a little over 2 megapixels and 2048 px on its longer side, so the
 * result is at most about 8.4 MP and 4096 px. Every image the app makes is at most 1 MP; an upscale
 * of an upscale is too big already.
 */
export const UPSCALE_MAX_PIXELS = 2_200_000;
export const UPSCALE_MAX_SIDE = 2048;

/** What a tool costs on an image of this size: Upscale by the megapixels out, rounded up; Cut out by the image. */
export function toolPriceUsd(tool: ImageTool, width: number, height: number): number {
  if (tool === 'cutout') return TOOL_MODELS['bria-rmbg'].pricePerImageUsd;
  const outMp = Math.ceil((width * UPSCALE_FACTOR * height * UPSCALE_FACTOR) / 1_000_000);
  return Number((0.001 * Math.max(1, outMp)).toFixed(4));
}

/**
 * Why a tool can't run on an image, or null when it can: an upscale needs an image of at most about
 * 2 megapixels, and a cut-out can't be upscaled (the upscaler drops the transparency) or cut out again.
 */
export function toolRefusal(tool: ImageTool, image: { width: number; height: number }, cutout: boolean): string | null {
  if (cutout) return tool === 'cutout' ? 'This image is a cut-out already.' : "A cut-out can't be upscaled: the upscaler drops its transparent background. Upscale the image first, then cut it out.";
  if (tool === 'upscale' && (image.width * image.height > UPSCALE_MAX_PIXELS || Math.max(image.width, image.height) > UPSCALE_MAX_SIDE)) {
    return `This image is ${image.width}×${image.height} already. Upscale 2x takes images up to about 2 megapixels.`;
  }
  return null;
}

/**
 * A new image can be drawn from reference images (a board's pictures, the route a thread follows,
 * an image the visitor names): the prompt and up to this many images go to an edit model, which
 * makes a new picture from them. FLUX.2 [dev] edit reads four images at most ("A maximum of 4 images
 * are allowed", fal.ai/models/fal-ai/flux-2/edit, read 2026-12-09); three leaves the prompt room to
 * name each one, as ViMax's reference picker keeps to a few.
 */
export const MAX_REFERENCES = 3;

/**
 * What a new image drawn from `refs` reference images costs on an edit model. FLUX.2 [dev] edit bills
 * $0.012 per megapixel in and out and resizes every input to 1 MP ("Requests cost $0.012 per megapixel
 * of input and output. Input images will be resized to 1MP.", read 2026-12-09), so each reference adds
 * $0.012 to the $0.012 of the image out. Nano Banana 2 costs $0.08 an image at 1K whatever goes in.
 */
export function referencedPriceUsd(model: EditModelId, refs: number): number {
  if (model === 'flux-2-edit') return Number((0.012 * (Math.max(1, refs) + 1)).toFixed(4));
  return EDIT_MODELS[model].pricePerImageUsd;
}

export const FAST_MODEL: ImageModelId = 'flux-2-dev';
export const BEST_MODEL: ImageModelId = 'gpt-image-2';
export const FAST_EDIT_MODEL: EditModelId = 'flux-2-edit';
export const BEST_EDIT_MODEL: EditModelId = 'nano-banana-2-edit';
export const FAST_MASK_MODEL: MaskModelId = 'flux-fill-pro';
export const BEST_MASK_MODEL: MaskModelId = 'gpt-image-2-mask';
/** For a marked edit that only removes what is marked. */
export const ERASE_MASK_MODEL: MaskModelId = 'flux-erase';

export function modelForTier(tier: Tier): ImageModel {
  return IMAGE_MODELS[tier === 'fast' ? FAST_MODEL : BEST_MODEL];
}

export function editModelForTier(tier: Tier): EditModel {
  return EDIT_MODELS[tier === 'fast' ? FAST_EDIT_MODEL : BEST_EDIT_MODEL];
}

export function maskModelForTier(tier: Tier): MaskModel {
  return MASK_MODELS[tier === 'fast' ? FAST_MASK_MODEL : BEST_MASK_MODEL];
}

/** A text-to-image model (fal), or null. */
export function imageModel(id: string | null | undefined): ImageModel | null {
  return id && id in IMAGE_MODELS ? IMAGE_MODELS[id as ImageModelId] : null;
}

/** A photo edit model (fal), or null. */
export function editModel(id: string | null | undefined): EditModel | null {
  return id && id in EDIT_MODELS ? EDIT_MODELS[id as EditModelId] : null;
}

/** A marked-area edit model (fal), or null. */
export function maskModel(id: string | null | undefined): MaskModel | null {
  return id && id in MASK_MODELS ? MASK_MODELS[id as MaskModelId] : null;
}

/** A tool's model (fal), or null. */
export function toolModel(id: string | null | undefined): ToolModel | null {
  return id && id in TOOL_MODELS ? TOOL_MODELS[id as ToolModelId] : null;
}

/** Any model the app knows, or null. */
export function anyModel(id: string | null | undefined): AnyModel | null {
  return imageModel(id) ?? editModel(id) ?? maskModel(id) ?? toolModel(id);
}

export type ChatRates = { inPerMillionUsd: number; outPerMillionUsd: number };

export const CHAT_RATES: Record<string, ChatRates> = {
  'anthropic/claude-haiku-5.5': { inPerMillionUsd: 0.09500004, outPerMillionUsd: 0.4750002 },
  'anthropic/claude-haiku-4.5': { inPerMillionUsd: 0.9500004, outPerMillionUsd: 4.750002 },
  /** The chat agent's model since 2026-12-07: twenty times Haiku 5.5's rate. */
  'anthropic/claude-sonnet-5.5': { inPerMillionUsd: 1.9000008, outPerMillionUsd: 9.500004 },
};

/** The dearest Claude on Singular (Fable 5 and 5.1, 2026-12-07), for a model not in the table. */
const UNKNOWN_CHAT_RATES: ChatRates = { inPerMillionUsd: 9.500004, outPerMillionUsd: 47.50002 };

/** Unknown chat models are counted at the dearest Claude's rate, so a model set by name can't spend past the caps unseen. */
export function chatCostUsd(model: string, promptTokens: number, completionTokens: number): number {
  const rates = CHAT_RATES[model] ?? UNKNOWN_CHAT_RATES;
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
