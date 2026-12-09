'use client';

import { formatSeconds, formatUsd } from '@dream-study/contract/models';
import type { CreationView } from '@dream-study/contract/views';

export function ModelChip({ c }: { c: Pick<CreationView, 'model'> }) {
  if (!c.model) return null;
  return (
    <span className="model-chip" title={`${c.model.label} by ${c.model.maker}, through ${c.model.provider === 'fal' ? 'fal' : 'Singular'}`}>
      <span className="tier-dot" data-tier={c.model.tier} aria-hidden />
      {c.model.label}
    </span>
  );
}

export function Facts({ c }: { c: CreationView }) {
  return (
    <div className="facts">
      {c.renderMs != null && (
        <span>
          Time <b>{formatSeconds(c.renderMs)}</b>
        </span>
      )}
      {c.status === 'done' && (
        <span title={c.model?.provider === 'fal' ? "fal's list price; fal returns no cost with an image" : "Singular's catalog price; Singular returns no cost with an image"}>
          Cost <b>{formatUsd(c.costUsd)}</b>
        </span>
      )}
      <span>
        Aspect <b>{c.aspect}</b>
      </span>
      {c.style.id !== 'none' && (
        <span>
          Style <b>{c.style.name}</b>
        </span>
      )}
    </div>
  );
}

/** The photo an edit started from, small, next to the model. */
export function SourceChip({ c }: { c: Pick<CreationView, 'source' | 'kind' | 'tool'> }) {
  if (!c.source) return null;
  const from = c.kind === 'reimagine' ? 'From the old image' : c.tool?.of ? 'From the image' : 'From your photo';
  return (
    <a className="source-chip" href={c.source.url} target="_blank" rel="noreferrer" title={`Open the ${c.tool?.of ? 'image' : 'photo'} it started from`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={c.source.thumbUrl} alt="" />
      {from}
    </a>
  );
}
