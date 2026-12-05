import Link from 'next/link';
import { formatSeconds } from '@dream-study/contract/models';
import type { CreationView } from '@dream-study/contract/views';
import { ModelPill } from './CreationCard';
import { PinToBoard } from './PinToBoard';
import { shapeOf } from './shape';

function stateText(c: CreationView): string {
  if (c.status === 'routing' || c.status === 'running') return 'Rendering…';
  if (c.status === 'blocked') return 'Not made';
  return 'Failed';
}

/** Tiles in each image's own shape, uncropped, each with the model that made it and how long it took, and a pin to put it on a moodboard. */
export function Tiles({ items, badge = true }: { items: ReadonlyArray<CreationView>; badge?: boolean }) {
  return (
    <div className="tile-grid">
      {items.map((c) => (
        <div key={c.id} className="tile-sq" style={shapeOf(c)}>
          <Link href={`/creations/${c.id}`} className="tile-link" title={c.prompt}>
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
          {c.status === 'done' && c.image && <PinToBoard creationId={c.id} variant="icon" />}
        </div>
      ))}
    </div>
  );
}
