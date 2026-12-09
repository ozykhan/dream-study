'use client';

import { isReferenceRole, ROLE_LABELS } from '@dream-study/contract/boards';
import type { CreationView } from '@dream-study/contract/views';

type Refs = CreationView['references'];

/** A reference's role as the page names it: Product, Light, Route. */
export const roleLabel = (role: string) => (isReferenceRole(role) ? ROLE_LABELS[role] : 'Reference');

/**
 * The images a new image was drawn from, small and in the order the model got them ("image 1"
 * first), each with its role under it. Each opens the full image.
 */
export function References({ refs, label = 'Drawn from' }: { refs: Refs; label?: string }) {
  if (!refs || refs.length === 0) return null;
  return (
    <div className="refs">
      <span className="refs-label">{label}</span>
      <ul className="refs-list">
        {refs.map((r, i) => (
          <li key={`${r.url}-${i}`}>
            <a className="ref" href={r.url} target="_blank" rel="noreferrer" title={`Image ${i + 1}: ${roleLabel(r.role)}${r.label ? `, ${r.label}` : ''}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={r.thumbUrl} alt={r.label ?? `Reference ${i + 1}`} width={32} height={32} loading="lazy" />
              <span className="ref-role">{roleLabel(r.role)}</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
