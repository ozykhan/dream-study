'use client';

import Link from 'next/link';
import { formatSeconds, formatUsd } from '@dream-study/contract/models';
import type { CreationView } from '@dream-study/contract/views';
import { AddToAlbum } from './AddToAlbum';
import { elapsedMs, isPending, useTicker } from './useCreation';

function ratioOf(aspect: string): string {
  const [w, h] = aspect.split(':');
  return `${w} / ${h}`;
}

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

function statusText(c: CreationView): string {
  if (c.status === 'routing') return c.source ? 'Checking the photo and prompt, and choosing a model' : 'Checking the prompt and choosing a model';
  if (c.status === 'running') return `${c.source ? 'Editing' : 'Rendering'} with ${c.model?.label ?? 'the model'}`;
  return '';
}

/** The photo an edit started from, small, next to the model. */
export function SourceChip({ c }: { c: Pick<CreationView, 'source' | 'kind'> }) {
  if (!c.source) return null;
  return (
    <a className="source-chip" href={c.source.url} target="_blank" rel="noreferrer" title="Open the photo it started from">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={c.source.thumbUrl} alt="" />
      {c.kind === 'reimagine' ? 'From the old image' : 'From your photo'}
    </a>
  );
}

export function CreationStage({
  c,
  serverOffset,
  onRetry,
  onSwitchFast,
}: {
  c: CreationView;
  serverOffset: number;
  onRetry?: () => void;
  onSwitchFast?: () => void;
}) {
  const pending = isPending(c);
  const now = useTicker(pending);
  const elapsed = elapsedMs(c, now, serverOffset);
  const hi = c.expectedSeconds?.[1] ?? 30;
  const progress = c.status === 'running' ? Math.min(0.95, elapsed / (hi * 1000)) : 0.04;
  const slow = c.status === 'running' && c.model?.tier === 'best' && c.model.provider === 'singular';

  return (
    <div className="stage card" aria-live="polite">
      <div className="stage-frame" style={{ aspectRatio: ratioOf(c.aspect), maxWidth: c.aspect === '9:16' || c.aspect === '2:3' ? 420 : 640 }}>
        {c.status === 'done' && c.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.image.url} alt={c.prompt} width={c.image.width} height={c.image.height} />
        ) : (
          <>
            {pending && <div className="shimmer" />}
            {pending && (
              <div className="progress-overlay">
                <div className="status-line">
                  <strong>{statusText(c)}</strong>
                  <span>{formatSeconds(elapsed)}</span>
                </div>
                <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                  <div style={{ width: `${Math.round(progress * 100)}%` }} />
                </div>
                {c.status === 'running' && c.expectedSeconds && (
                  <span className="hint">
                    {elapsed > hi * 1000 ? 'Taking longer than usual. ' : ''}
                    {c.model?.label} usually takes {c.expectedSeconds[0]} to {c.expectedSeconds[1]} s.
                  </span>
                )}
              </div>
            )}
            {!pending && (
              <div className="tile-state">
                <div className="stage-empty">
                  <strong>{c.status === 'blocked' ? 'Not made' : 'This render failed'}</strong>
                  <span>{c.error}</span>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      <div className="meta-row">
        <SourceChip c={c} />
        <ModelChip c={c} />
        {c.routeReason && <span className="reason">{c.routeReason}</span>}
      </div>
      {c.status === 'done' && <Facts c={c} />}
      {c.notes.length > 0 && <p className="hint-faint">{c.notes.join('. ')}.</p>}

      {slow && onSwitchFast && (
        <div className="notice">
          GPT Image 2 is slower, and it is used here because it gets text and fiddly objects right.{' '}
          <button type="button" className="btn btn-sm" onClick={onSwitchFast}>
            Also try FLUX.2 (about 15 s)
          </button>
        </div>
      )}

      {c.status === 'done' && c.image && (
        <div className="actions">
          <Link className="btn btn-sm" href={`/creations/${c.id}`}>
            Open
          </Link>
          <a className="btn btn-sm" href={`${c.image.url}?download=1`}>
            Download
          </a>
          <AddToAlbum creationId={c.id} />
        </div>
      )}
      {(c.status === 'failed' || c.status === 'blocked') && onRetry && (
        <div className="actions">
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}
