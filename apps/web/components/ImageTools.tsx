'use client';

import { formatUsd, TOOL_MODEL, TOOL_MODELS, toolPriceUsd, toolRefusal, type ImageTool } from '@dream-study/contract/models';
import type { CreationView } from '@dream-study/contract/views';
import { Icon } from './Icon';

export const TOOL_LABEL: Record<ImageTool, string> = { upscale: 'Upscale 2x', cutout: 'Cut out' };
const SHORT: Record<ImageTool, string> = { upscale: 'Upscale', cutout: 'Cut out' };
const ICON = { upscale: 'upscale', cutout: 'scissors' } as const;
const WHAT: Record<ImageTool, string> = {
  upscale: 'Makes a copy at twice the width and height',
  cutout: 'Keeps the main subject on a transparent background, as a PNG',
};

/**
 * The tools that can run on this image now, each with its price: only on the visitor's own finished
 * images, and not where the server would turn it down (a cut-out can't be upscaled or cut out again,
 * and an upscale takes images up to about 2 megapixels).
 */
export function toolsFor(c: CreationView): Array<{ tool: ImageTool; priceUsd: number }> {
  const image = c.image;
  if (c.status !== 'done' || !image || !c.mine) return [];
  const cutout = c.tool?.kind === 'cutout';
  return (['upscale', 'cutout'] as const).filter((tool) => !toolRefusal(tool, image, cutout)).map((tool) => ({ tool, priceUsd: toolPriceUsd(tool, image.width, image.height) }));
}

/** "Upscale 2x on SeedVR2, $0.005. Makes a copy at twice the width and height." */
export const toolTitle = (tool: ImageTool, priceUsd: number) => `${TOOL_LABEL[tool]} on ${TOOL_MODELS[TOOL_MODEL[tool]].label}, ${formatUsd(priceUsd)}. ${WHAT[tool]}.`;

/**
 * Upscale 2x and Cut out for one image. In a chat turn (`turn`) they are small and say their price
 * when pointed at; as buttons (`btn`) the price shows on them, so it is seen before anything runs.
 */
export function ToolButtons({ c, variant, busy = false, onRun }: { c: CreationView; variant: 'turn' | 'btn'; busy?: boolean; onRun: (tool: ImageTool) => void }) {
  const tools = toolsFor(c);
  if (tools.length === 0) return null;
  return (
    <>
      {tools.map(({ tool, priceUsd }) =>
        variant === 'turn' ? (
          <button key={tool} type="button" className="turn-open turn-edit" disabled={busy} title={toolTitle(tool, priceUsd)} onClick={() => onRun(tool)}>
            <Icon name={ICON[tool]} size={12} />
            {SHORT[tool]}
          </button>
        ) : (
          <button key={tool} type="button" className="btn btn-sm" disabled={busy} title={toolTitle(tool, priceUsd)} onClick={() => onRun(tool)}>
            <Icon name={ICON[tool]} size={14} />
            {TOOL_LABEL[tool]}
            <span className="btn-price">{formatUsd(priceUsd)}</span>
          </button>
        ),
      )}
    </>
  );
}

/** A cut-out shows on a checkerboard, so its transparent background reads as transparent. */
export const isCutout = (c: Pick<CreationView, 'tool'>) => c.tool?.kind === 'cutout';
