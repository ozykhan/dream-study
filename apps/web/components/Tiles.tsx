import Link from 'next/link';
import type { CreationView } from '@dream-study/contract/views';

function stateText(c: CreationView): string {
  if (c.status === 'routing' || c.status === 'running') return 'Rendering…';
  if (c.status === 'blocked') return 'Not made';
  return 'Failed';
}

/** A masonry grid of creations; each tile keeps its image's shape. */
export function Tiles({ items, badge = true }: { items: ReadonlyArray<CreationView>; badge?: boolean }) {
  return (
    <div className="masonry">
      {items.map((c) => (
        <Link key={c.id} href={`/creations/${c.id}`} className="tile" title={c.prompt}>
          {c.image ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={c.image.thumbUrl} alt={c.prompt} width={c.image.width} height={c.image.height} loading="lazy" />
          ) : (
            <div style={{ aspectRatio: c.aspect.replace(':', ' / '), position: 'relative' }}>
              <span className="tile-state">{stateText(c)}</span>
            </div>
          )}
          {badge && c.model && <span className="tile-badge">{c.model.label}</span>}
        </Link>
      ))}
    </div>
  );
}
