import type React from 'react';
import { aspectRatio, isAspect } from '@dream-study/contract/aspect';
import type { CreationView } from '@dream-study/contract/views';

/** Width over height: the image's own, else the ratio it was asked for. */
export function ratioOf(c: CreationView): number {
  if (c.image && c.image.width > 0 && c.image.height > 0) return c.image.width / c.image.height;
  return isAspect(c.aspect) ? aspectRatio(c.aspect) : 1;
}

/** The `--r` variable the CSS sizes an image box by, so it keeps the image's shape. */
export const shapeOf = (c: CreationView) => ({ '--r': ratioOf(c).toFixed(4) }) as React.CSSProperties;
