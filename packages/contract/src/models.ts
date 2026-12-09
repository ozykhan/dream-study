// Image and chat models. Every image, from a prompt or from a photo, is made on fal at fal's
// list prices; fal returns no cost with an image, so these are what the app counts and shows.
// Chat (the agent, the classifier, Enhance, the critic, the eval judge) goes through Singular,
// per million tokens from api.impossi.build/pricing.json. Until 2026-12-04 the text-to-image
// renders went through Singular too; rows from then keep their provider and cost.
// On 2026-12-09 the app moved to newer models after the model eval (npm run eval:models): FLUX 3.1
// Fast, GPT Image 2.6, FLUX 3.1 Fast edit, Nano Banana 3 and RMBG-3. The models before them stay
// listed, so the images they made keep their names and the evals of them still read.

export type ImageModelId = 'flux-3.1-fast' | 'gpt-image-2.6' | 'flux-2-dev' | 'gpt-image-2';
export type EditModelId = 'flux-3.1-fast-edit' | 'nano-banana-3-edit' | 'flux-2-edit' | 'nano-banana-2-edit';
/** Edits of a marked area: the model gets the image and a mask, and paints only inside the mask. */
export type MaskModelId = 'flux-fill-pro' | 'gpt-image-2-mask' | 'flux-erase';
/** Tools that change a finished image with no prompt: a bigger copy, or its subject cut out. */
export type ImageTool = 'upscale' | 'cutout';
export type ToolModelId = 'seedvr-upscale' | 'bria-rmbg-3' | 'bria-rmbg';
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

/** The sizes asked for, and the shapes cropped to: every one at most a megapixel. */
const SIZES: Array<[number, number]> = [
  [1024, 1024],
  [864, 1152],
  [1152, 864],
  [720, 1280],
  [1280, 720],
  [832, 1248],
  [1248, 832],
];

/**
 * Text to image, through fal. Sources: fal.ai/models/blackforestlabs/flux-3.1/fast/text-to-image and
 * fal.ai/models/openai/gpt-image-2.6/sunburst/text-to-image (read 2026-12-09); for the models before
 * them, fal.ai/models/fal-ai/flux-2 and fal.ai/models/openai/gpt-image-2 (read 2026-12-04).
 */
export const IMAGE_MODELS: Record<ImageModelId, ImageModel> = {
  'flux-3.1-fast': {
    id: 'flux-3.1-fast',
    tier: 'fast',
    label: 'FLUX 3.1 Fast',
    maker: 'Black Forest Labs',
    provider: 'fal',
    endpoint: 'blackforestlabs/flux-3.1/fast/text-to-image',
    // "$0.015 per image at 1K", whatever the aspect ratio (half that until 2026-12-17). FLUX 3.1 in
    // its quality mode costs twice as much; in the eval Fast spelled every word of all 16 text prompts right.
    pricePerImageUsd: 0.015,
    pricing: '$0.015 an image at 1K',
    // 22 eval renders on 2026-12-09, timed from a home connection with four models at once (6 to 31 s).
    // Once six renders in the app have finished, it shows their times instead (typicalSeconds in apps/api/src/views.ts).
    measuredSeconds: [8, 25],
    // fal takes an aspect ratio at 1K, not a size: these only pick the ratio, and the app crops to it.
    sizes: SIZES,
    strengths: 'Photos, scenes and text, fast and cheap',
  },
  'gpt-image-2.6': {
    id: 'gpt-image-2.6',
    tier: 'best',
    label: 'GPT Image 2.6',
    maker: 'OpenAI',
    provider: 'fal',
    // Sunburst, the steady one of the two 2.6 variants (Flare is the playful one).
    endpoint: 'openai/gpt-image-2.6/sunburst/text-to-image',
    // fal bills it by tokens and defaults to high quality; the app asks for medium (GPT_IMAGE_QUALITY).
    // The survey of 2026-12-09 found about $0.043 at 1024x1024; the app counts $0.05 to stay on the safe side.
    pricePerImageUsd: 0.05,
    pricing: 'about $0.05 an image at medium quality (fal bills it by tokens)',
    // 9 eval renders on 2026-12-09, timed as FLUX 3.1 Fast's above.
    measuredSeconds: [20, 33],
    // Any width and height in multiples of 16 from 655,360 to 8,294,400 pixels, as GPT Image 2.
    sizes: SIZES,
    strengths: 'Fiddly objects such as instruments, and groups of people, slower and pricier',
  },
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
    // Measured through Singular on 2026-12-04 (22 eval renders).
    measuredSeconds: [10, 22],
    sizes: SIZES,
    strengths: 'Photos, scenes and text, fast and cheap (the fast model until 2026-12-09)',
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
    // Measured through Singular on 2026-12-04 (22 eval renders).
    measuredSeconds: [33, 42],
    // fal takes any width and height in multiples of 16 from 655,360 to 8,294,400 pixels, so
    // GPT Image 2 renders every aspect ratio at these sizes, with no crop.
    sizes: SIZES,
    strengths: 'Fiddly objects such as instruments, and groups of people (the best model until 2026-12-09)',
  },
};

/** GPT Image 2.6's and GPT Image 2's quality on fal. */
export const GPT_IMAGE_QUALITY = 'medium';

/**
 * What the text-to-image models cost through Singular, where the 2026-12-04 comparison and eval
 * renders were made (its catalog prices at 1024x1024). The seed data counts these.
 */
export const SINGULAR_IMAGE_PRICES: Record<'flux-2-dev' | 'gpt-image-2', number> = {
  'flux-2-dev': 0.0215333424,
  'gpt-image-2': 0.06914947356,
};

/**
 * Photo edits, through fal. Sources: fal.ai/models/blackforestlabs/flux-3.1/fast/edit-image (read
 * 2026-12-09) and google/nano-banana-3/edit; before them fal.ai/models/fal-ai/flux-2/edit and
 * fal.ai/models/fal-ai/nano-banana-2/edit. On the eval's 8 edits (2026-12-09) FLUX 3.1 Fast edit kept
 * the framing every time, where FLUX.2 [dev] edit redrew two scenes, and Nano Banana 3 matched Nano
 * Banana 2 at about half the price.
 */
export const EDIT_MODELS: Record<EditModelId, EditModel> = {
  'flux-3.1-fast-edit': {
    id: 'flux-3.1-fast-edit',
    tier: 'fast',
    label: 'FLUX 3.1 Fast edit',
    maker: 'Black Forest Labs',
    provider: 'fal',
    endpoint: 'blackforestlabs/flux-3.1/fast/edit-image',
    // "$0.015 per image at 1K", whatever goes in: up to 10 images, each downscaled past 4 MP.
    pricePerImageUsd: 0.015,
    pricing: '$0.015 an image at 1K',
    measuredSeconds: [8, 20], // 8 eval edits on 2026-12-09, from a home connection
    strengths: 'Restyling, backgrounds and lighting, keeping the rest of the photo',
  },
  'nano-banana-3-edit': {
    id: 'nano-banana-3-edit',
    tier: 'best',
    label: 'Nano Banana 3',
    maker: 'Google',
    provider: 'fal',
    endpoint: 'google/nano-banana-3/edit',
    // Google lists $0.034 an image at 1K; fal bills it by tokens, the images going in included, so the app counts $0.045.
    pricePerImageUsd: 0.045,
    pricing: 'about $0.045 an image at 1K (fal bills it by tokens)',
    measuredSeconds: [12, 37], // 8 eval edits on 2026-12-09, from a home connection
    strengths: 'Text, specific objects and groups of people, at three times the price',
  },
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
    strengths: 'Restyling, backgrounds and lighting (the fast edit model until 2026-12-09)',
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
    strengths: 'Text, specific objects and groups of people (the best edit model until 2026-12-09)',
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
 * Tools for a finished image, on fal: Upscale 2x doubles its width and height, and Cut out keeps the
 * main subject on a transparent background (a PNG), or only the thing a few words name. Neither goes
 * through the router: the image they start from was already checked when it was made. Sources:
 * fal.ai/models/fal-ai/seedvr/upscale/image, fal.ai/models/bria/rmbg-3 and, before it,
 * fal.ai/models/fal-ai/bria/background/remove (read 2026-12-09).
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
  'bria-rmbg-3': {
    id: 'bria-rmbg-3',
    tool: 'cutout',
    tier: 'fast',
    label: 'Bria RMBG-3',
    maker: 'Bria',
    provider: 'fal',
    endpoint: 'bria/rmbg-3',
    // "$0.018 per image", with or without a prompt. A prompt changes what is kept ("only the chair");
    // kept areas keep their pixels. In the eval it kept just the woman, the mug or the sign when named.
    pricePerImageUsd: 0.018,
    pricing: '$0.018 an image',
    // Not measured in the app yet: a guess until six have finished.
    measuredSeconds: [5, 20],
    strengths: 'Keeps the main subject, or only the thing named, on a transparent background',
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
    strengths: 'Keeps the main subject on a transparent background (the cut-out model until 2026-12-09)',
  },
};

/** The model each tool runs on. */
export const TOOL_MODEL: Record<ImageTool, ToolModelId> = { upscale: 'seedvr-upscale', cutout: 'bria-rmbg-3' };

/** The longest description of what a cut-out keeps ("only the white mug"), in characters. */
export const CUTOUT_KEEP_MAX = 80;

/** What a cut-out keeps, as the agent wrote it: one line of a few words, or null for the main subject. */
export function cleanKeep(keep: string | null | undefined): string | null {
  const one = (keep ?? '').replace(/\s+/g, ' ').replace(/^["“”'\s]+|["“”'.\s]+$/g, '').trim();
  return one.length >= 2 ? one.slice(0, CUTOUT_KEEP_MAX) : null;
}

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
  if (tool === 'cutout') return TOOL_MODELS[TOOL_MODEL.cutout].pricePerImageUsd;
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
 * makes a new picture from them. FLUX 3.1 Fast edit reads ten, and FLUX.2 [dev] edit, before it, four
 * ("A maximum of 4 images are allowed", fal.ai/models/fal-ai/flux-2/edit, read 2026-12-09); three leaves
 * the prompt room to name each one, as ViMax's reference picker keeps to a few.
 */
export const MAX_REFERENCES = 3;

/**
 * What a new image drawn from `refs` reference images costs on an edit model. FLUX 3.1 Fast edit costs
 * the same whatever goes in, and so do the Nano Bananas. FLUX.2 [dev] edit, before it, billed $0.012 per
 * megapixel in and out and resized every input to 1 MP ("Requests cost $0.012 per megapixel of input
 * and output. Input images will be resized to 1MP.", read 2026-12-09), so each reference added $0.012.
 */
export function referencedPriceUsd(model: EditModelId, refs: number): number {
  if (model === 'flux-2-edit') return Number((0.012 * (Math.max(1, refs) + 1)).toFixed(4));
  return EDIT_MODELS[model].pricePerImageUsd;
}

export const FAST_MODEL: ImageModelId = 'flux-3.1-fast';
export const BEST_MODEL: ImageModelId = 'gpt-image-2.6';
export const FAST_EDIT_MODEL: EditModelId = 'flux-3.1-fast-edit';
export const BEST_EDIT_MODEL: EditModelId = 'nano-banana-3-edit';

/** Black Forest Labs' models, whose prompting guide puts the style early and colours as hex codes (promptForModel). */
export function isFluxModel(id: string): boolean {
  return id.startsWith('flux-');
}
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
