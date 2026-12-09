'use client';

import Link from 'next/link';
import { FAST_MODEL, formatSeconds, IMAGE_MODELS } from '@dream-study/contract/models';
import type { CreationView } from '@dream-study/contract/views';
import { CheckNote } from './CheckNote';
import { elapsedMs, isPending, useTicker } from './useCreation';

function statusText(c: CreationView, elapsed: number): string {
  if (c.status === 'routing') return c.tool ? 'Starting' : c.source ? 'Checking the photo and choosing a model' : 'Choosing a model';
  if (c.waiting) return `Waiting for the model to start, ${formatSeconds(elapsed)} so far`;
  const doing = c.tool ? (c.tool.kind === 'upscale' ? 'Upscaling' : 'Cutting out') : c.source ? 'Editing' : 'Rendering';
  return `${doing}, ${formatSeconds(elapsed)} so far`;
}

/** A model name as a small coloured pill: purple for the fast model, orange for the best one. */
export function ModelPill({ c }: { c: Pick<CreationView, 'model'> }) {
  if (!c.model) return null;
  return (
    <span className="model-pill" data-tier={c.model.tier} title={`${c.model.label} by ${c.model.maker}, through ${c.model.provider === 'fal' ? 'fal' : 'Singular'}`}>
      {c.model.label}
    </span>
  );
}

/**
 * One image in the Your Creations grid. While it renders it shows the model, the time so far and
 * how long that model usually takes; once done, the image with its time on top.
 */
export function CreationCard({
  c,
  serverOffset = 0,
  onRetry,
  onSwitchFast,
}: {
  c: CreationView;
  serverOffset?: number;
  onRetry?: () => void;
  onSwitchFast?: () => void;
}) {
  const pending = isPending(c);
  const now = useTicker(pending);
  const elapsed = elapsedMs(c, now, serverOffset);
  const hi = c.expectedSeconds?.[1] ?? 30;
  const progress = c.status === 'running' && !c.waiting ? Math.min(0.95, elapsed / (hi * 1000)) : 0.04;

  return (
    <article className="ccard" aria-live={pending ? 'polite' : undefined}>
      {c.status === 'done' && c.image ? (
        <Link href={`/creations/${c.id}`} className="ccard-frame">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={c.image.thumbUrl} alt={c.prompt} loading="lazy" data-cutout={c.tool?.kind === 'cutout' || undefined} />
          <span className="ccard-facts">
            {c.renderMs != null && formatSeconds(c.renderMs)}
          </span>
          {c.source && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="ccard-source" src={c.source.thumbUrl} alt="The photo it started from" />
          )}
        </Link>
      ) : (
        <div className="ccard-frame ccard-waiting">
          {pending ? (
            <>
              <span className="spinner" aria-hidden />
              <strong>{statusText(c, elapsed)}</strong>
              {c.status === 'running' && c.expectedSeconds && (
                <span className="ccard-hint">
                  {elapsed > hi * 1000 ? 'Taking longer than usual. ' : ''}
                  {c.model?.label} usually takes {c.expectedSeconds[0]} to {c.expectedSeconds[1]} s
                </span>
              )}
              <span className="ccard-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                <span style={{ width: `${Math.round(progress * 100)}%` }} />
              </span>
              {onSwitchFast && (
                <button type="button" className="mini-btn" onClick={onSwitchFast}>
                  Also try {IMAGE_MODELS[FAST_MODEL].label} (about {Math.round((IMAGE_MODELS[FAST_MODEL].measuredSeconds[0] + IMAGE_MODELS[FAST_MODEL].measuredSeconds[1]) / 2)} s)
                </button>
              )}
            </>
          ) : (
            <>
              <strong>{c.status === 'blocked' ? 'Not made' : 'This render failed'}</strong>
              {c.error && <span className="ccard-hint">{c.error}</span>}
              {onRetry && (
                <button type="button" className="mini-btn" onClick={onRetry}>
                  Try again
                </button>
              )}
            </>
          )}
        </div>
      )}
      <div className="ccard-prompt" title={c.prompt}>
        {c.prompt}
      </div>
      <CheckNote c={c} />
      <div className="ccard-meta">
        <ModelPill c={c} />
        {c.routeReason && (
          <span className="ccard-why" title={c.routeReason}>
            {c.routeReason}
          </span>
        )}
      </div>
    </article>
  );
}
