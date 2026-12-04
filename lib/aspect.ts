import type { ImageModel } from './models';

export type AspectId = '1:1' | '3:4' | '4:3' | '9:16' | '16:9' | '2:3' | '3:2';

export const ASPECTS: Array<{ id: AspectId; w: number; h: number; label: string }> = [
  { id: '1:1', w: 1, h: 1, label: 'Square' },
  { id: '3:4', w: 3, h: 4, label: 'Portrait' },
  { id: '4:3', w: 4, h: 3, label: 'Landscape' },
  { id: '9:16', w: 9, h: 16, label: 'Phone' },
  { id: '16:9', w: 16, h: 9, label: 'Wide' },
  { id: '2:3', w: 2, h: 3, label: 'Print' },
  { id: '3:2', w: 3, h: 2, label: 'Photo' },
];

export function isAspect(id: unknown): id is AspectId {
  return typeof id === 'string' && ASPECTS.some((a) => a.id === id);
}

export function aspectRatio(id: AspectId): number {
  const a = ASPECTS.find((x) => x.id === id)!;
  return a.w / a.h;
}

export type SizePlan = {
  /** What to send as `size`. */
  size: string;
  width: number;
  height: number;
  /** Set when the model has no size for this ratio: crop the render to this box. */
  crop: { width: number; height: number } | null;
};

/** Picks the model's size with the closest ratio, and a centre crop when it is not exact. */
export function planSize(model: Pick<ImageModel, 'sizes'>, aspect: AspectId): SizePlan {
  const target = aspectRatio(aspect);
  let best = model.sizes[0];
  let bestDistance = Infinity;
  for (const s of model.sizes) {
    const d = Math.abs(Math.log(s[0] / s[1] / target));
    if (d < bestDistance) {
      best = s;
      bestDistance = d;
    }
  }
  const [width, height] = best;
  return { size: `${width}x${height}`, width, height, crop: cropBox(width, height, target) };
}

/** The largest centred box with the target ratio; null when the image is already within 1%. */
export function cropBox(width: number, height: number, target: number): { width: number; height: number } | null {
  const ratio = width / height;
  if (Math.abs(ratio / target - 1) <= 0.01) return null;
  if (ratio > target) return { width: Math.round(height * target), height };
  return { width, height: Math.round(width / target) };
}

/** The listed aspect ratio closest to a width and height. */
export function closestAspect(width: number, height: number): AspectId {
  const r = width / height;
  return ASPECTS.reduce((best, a) => (Math.abs(Math.log(a.w / a.h / r)) < Math.abs(Math.log(best.w / best.h / r)) ? a : best)).id;
}
