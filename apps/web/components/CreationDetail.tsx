'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { formatWhen, namedNote } from '@dream-study/contract/format';
import { formatSeconds, formatUsd } from '@dream-study/contract/models';
import type { CreationView } from '@dream-study/contract/views';
import { AddToAlbum } from './AddToAlbum';
import { PinToBoard } from './PinToBoard';
import { CheckNote } from './CheckNote';
import { References } from './References';
import { ModelChip, SourceChip } from './Chips';
import { shapeOf } from './shape';
import { isPending, usePolledCreation } from './useCreation';

const SOURCE: Record<string, string> = {
  classifier: 'Rules and a small classifier model',
  rules: 'Rules only',
  user: 'Picked by hand',
  lab: 'Lab: both models',
  seed: '2026-12-04 comparison run',
};

export function CreationDetail({ initial }: { initial: CreationView }) {
  const { creation: c } = usePolledCreation(initial);
  const router = useRouter();
  const [error, setError] = useState('');
  if (!c) return null;

  async function remove() {
    if (!c) return;
    setError('');
    const res = await fetch(`/api/creations/${c.id}`, { method: 'DELETE' });
    if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? 'Could not delete it.');
    router.push('/gallery');
    router.refresh();
  }

  const remix = `/?${new URLSearchParams({ prompt: c.prompt, style: c.style.id, aspect: c.aspect }).toString()}`;

  return (
    <div className="detail">
      <div className="detail-image" style={shapeOf(c)}>
        {c.image ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={c.image.url} alt={c.prompt} width={c.image.width} height={c.image.height} />
        ) : (
          <div className="stage-empty" style={{ height: '100%' }}>
            {isPending(c) ? 'Still rendering…' : c.error}
          </div>
        )}
      </div>
      <aside className="detail-side card">
        <div className="meta-row">
          <SourceChip c={c} />
          <ModelChip c={c} />
          {c.featured && <span className="pill">Showcase</span>}
        </div>
        <p className="prompt-quote">{c.prompt}</p>
        <CheckNote c={c} />
        <dl>
          <dt>Why this model</dt>
          <dd>{c.routeReason ?? 'n/a'}</dd>
          {c.fixes && c.fixes.length > 0 && (
            <>
              <dt>Asked to fix</dt>
              <dd>
                <ol className="fix-list">
                  {c.fixes.map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ol>
              </dd>
            </>
          )}
          {c.references && c.references.length > 0 && (
            <>
              <dt>Reference images</dt>
              <dd>
                <References refs={c.references} label="" />
              </dd>
            </>
          )}
          <dt>Decided by</dt>
          <dd>{c.routeSource ? SOURCE[c.routeSource] : 'n/a'}</dd>
          <dt>Time</dt>
          <dd>{c.renderMs != null ? formatSeconds(c.renderMs) : isPending(c) ? 'rendering' : 'n/a'}</dd>
          <dt>Cost</dt>
          <dd>{c.status === 'done' ? `${formatUsd(c.costUsd)} (${c.model?.provider === 'fal' ? "fal's list price" : 'catalog price'})` : formatUsd(c.costUsd)}</dd>
          <dt>Style</dt>
          <dd>{c.style.name}</dd>
          <dt>Aspect</dt>
          <dd>
            {c.aspect}
            {c.image ? `, ${c.image.width}×${c.image.height}` : ''}
          </dd>
          <dt>Made</dt>
          <dd>{formatWhen(c.createdAt)}</dd>
        </dl>
        {c.notes.length > 0 && <p className="hint-faint">{c.notes.join('. ')}.</p>}
        {namedNote(c.named) && <p className="hint-faint">{namedNote(c.named)}</p>}
        {c.finalPrompt !== c.prompt && (
          <details>
            <summary className="hint">Prompt sent to the model</summary>
            <p className="prompt-quote" style={{ marginTop: 8 }}>
              {c.finalPrompt}
            </p>
          </details>
        )}
        <div className="actions">
          <Link className="btn btn-sm" href={remix}>
            Remix
          </Link>
          {c.image && (
            <a className="btn btn-sm" href={`${c.image.url}?download=1`}>
              Download
            </a>
          )}
          {c.status === 'done' && <AddToAlbum creationId={c.id} />}
          {c.status === 'done' && c.image && <PinToBoard creationId={c.id} />}
          {!c.source && (
            <Link className="btn btn-sm" href={`/lab?${new URLSearchParams({ prompt: c.prompt }).toString()}`}>
              Compare in Lab
            </Link>
          )}
          {c.mine && !c.featured && !isPending(c) && (
            <button type="button" className="btn btn-sm btn-danger" onClick={remove}>
              Delete
            </button>
          )}
        </div>
        {error && <p className="error-text">{error}</p>}
      </aside>
    </div>
  );
}
