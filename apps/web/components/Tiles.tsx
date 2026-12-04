import Link from 'next/link';
import { aspectRatio, isAspect } from '@dream-study/contract/aspect';
import { formatSeconds } from '@dream-study/contract/models';
import type { CreationView } from '@dream-study/contract/views';
import { ModelPill } from './CreationCard';

function stateText(c: CreationView): string {
  if (c.status === 'routing' || c.status === 'running') return 'Rendering…';
  if (c.status === 'blocked') return 'Not made';
  return 'Failed';
}

/** Width over height: the image's own, else the ratio it was asked for. */
function ratioOf(c: CreationView): number {
  if (c.image && c.image.width > 0 && c.image.height > 0) return c.image.width / c.image.height;
  return isAspect(c.aspect) ? aspectRatio(c.aspect) : 1;
}

/** Tiles in each image's own shape, uncropped, each with the model that made it and how long it took. */
export function Tiles({ items, badge = true }: { items: ReadonlyArray<CreationView>; badge?: boolean }) {
  return (
    <div className="tile-grid">
      {items.map((c) => (
        <Link key={c.id} href={`/creations/${c.id}`} className="tile-sq" title={c.prompt} style={{ '--r': ratioOf(c).toFixed(4) } as React.CSSProperties}>
          {c.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.image.thumbUrl} alt={c.prompt} loading="lazy" />
          ) : (
            <span className="tile-state">{stateText(c)}</span>
          )}
          {badge && (c.model || c.renderMs != null) && (
            <span className="tile-chips">
              <ModelPill c={c} />
              {c.renderMs != null && <span className="tile-time">{formatSeconds(c.renderMs)}</span>}
            </span>
          )}
        </Link>
      ))}
    </div>
  );
}
