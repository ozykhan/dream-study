'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { formatSeconds, formatUsd } from '@dream-study/contract/models';
import type { ReimagineView } from '@dream-study/contract/views';
import { BeforeAfter } from './BeforeAfter';
import { refreshBudget } from './BudgetPill';
import { ModelChip } from './CreationStage';
import { shrinkPhoto } from './shrinkPhoto';
import { elapsedMs, isPending, usePolledCreation, useTicker } from './useCreation';

export function ReimagineCard({ r }: { r: ReimagineView }) {
  const settle = useCallback(() => refreshBudget(), []);
  const { creation: after, serverOffset } = usePolledCreation(r.after, settle);
  const now = useTicker(isPending(after));
  if (!after) return null;
  const ratio = `${r.original.width} / ${r.original.height}`;
  const beforeLabel = r.original.source === 'dream' ? 'Dream' : 'Before';

  return (
    <article className="pair-card card">
      {after.status === 'done' && after.image ? (
        <BeforeAfter before={r.original.url} after={after.image.url} beforeLabel={beforeLabel} afterLabel={after.model?.label ?? 'After'} ratio={ratio} alt={r.original.prompt} />
      ) : (
        <div className="side-by-side">
          <div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={r.original.thumbUrl} alt={`Before: ${r.original.prompt}`} style={{ borderRadius: 10, aspectRatio: ratio, objectFit: 'cover', width: '100%' }} />
            <p className="cap">{beforeLabel}</p>
          </div>
          <div className="lane-frame" style={{ aspectRatio: ratio }}>
            {isPending(after) && <div className="shimmer" />}
            <span className="tile-state">
              {isPending(after)
                ? `${after.status === 'routing' ? (after.source ? 'Looking at the old image' : 'Choosing a model') : `${after.source ? 'Remaking' : 'Rendering'} with ${after.model?.label}`} · ${formatSeconds(elapsedMs(after, now, serverOffset.current))}`
                : after.error}
            </span>
          </div>
        </div>
      )}
      <div className="pair-info">
        <p className="prompt-quote">{r.original.prompt}</p>
        {r.original.note && <p className="hint">{r.original.note}</p>}
        <p className="hint-faint">
          {!after.source
            ? 'Made from its prompt alone.'
            : after.fixes?.length
              ? 'Made from the old image itself. A small model listed what it got wrong, and the edit model was asked to fix that.'
              : 'Made from the old image itself, with its prompt as the guide.'}
        </p>
        {after.fixes && after.fixes.length > 0 && (
          <details>
            <summary className="hint">
              Asked to fix {after.fixes.length} {after.fixes.length === 1 ? 'thing' : 'things'}
            </summary>
            <ol className="fix-list">
              {after.fixes.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ol>
          </details>
        )}
        {after.status === 'done' && after.notes.length > 0 && <p className="hint-faint">{after.notes.join('. ')}.</p>}
        <div className="meta-row">
          <ModelChip c={after} />
          {after.routeReason && <span className="reason">{after.routeReason}</span>}
        </div>
        {after.status === 'done' && (
          <div className="facts">
            <span>
              Time <b>{formatSeconds(after.renderMs)}</b>
            </span>
            <span>
              Cost <b>{formatUsd(after.costUsd)}</b>
            </span>
            {r.original.source === 'dream' && (
              <span>
                Dream <b>5-8 s, free style</b>
              </span>
            )}
          </div>
        )}
        <div className="actions">
          {after.status === 'done' && (
            <Link className="btn btn-sm" href={`/creations/${after.id}`}>
              Open the new image
            </Link>
          )}
          {r.featured && r.original.source === 'dream' && (
            <Link className="btn btn-sm" href={`/lab`}>
              See all three in the Lab
            </Link>
          )}
        </div>
      </div>
    </article>
  );
}

export function ReimagineForm({ unlocked, photos }: { unlocked: boolean; photos: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();

  if (!unlocked) {
    return (
      <div className="notice">
        Re-rendering your own old images needs the access code. <Link href="/unlock">Unlock</Link>
      </div>
    );
  }

  return (
    <form
      className="card lab-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!file) return setError('Pick the old image first.');
        setBusy(true);
        setError('');
        const form = new FormData();
        form.set('image', await shrinkPhoto(file), file.name);
        form.set('prompt', prompt);
        form.set('note', note);
        try {
          const res = await fetch('/api/reimagine', { method: 'POST', body: form });
          const j = await res.json().catch(() => null);
          if (!res.ok) return setError(j?.message ?? 'That did not work.');
          setFile(null);
          setPreview(null);
          setPrompt('');
          setNote('');
          refreshBudget();
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>Reimagine one of yours</h2>
      <p className="hint">
        {photos
          ? "Upload an old creation and the prompt you used. A small model looks at it and lists what it got wrong, then today's model remakes the old image with those things fixed, and you get the two side by side."
          : "Upload an old creation and the prompt you used. It is re-rendered with today's model for that prompt, and you get the two side by side. Image input is off on this server, so the prompt drives the new render."}
      </p>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-start' }}>
        <label className="album-cover" style={{ width: 140, cursor: 'pointer', aspectRatio: '1' }}>
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview} alt="The image you picked" />
          ) : (
            <span className="hint" style={{ padding: 10, textAlign: 'center' }}>
              Pick an image (JPEG, PNG or WebP, up to 8 MB)
            </span>
          )}
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0] ?? null;
              setFile(f);
              setPreview(f ? URL.createObjectURL(f) : null);
            }}
          />
        </label>
        <div style={{ flex: 1, minWidth: 240, display: 'grid', gap: 10 }}>
          <label className="field">
            <span className="field-label">Its prompt</span>
            <textarea className="textarea" rows={3} maxLength={1000} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="The prompt you used, or a description of the image" />
          </label>
          <label className="field">
            <span className="field-label">
              Note <span>optional</span>
            </span>
            <input className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="For example: made in Dream in 2022, Synthwave style" />
          </label>
        </div>
      </div>
      {error && <p className="error-text">{error}</p>}
      <div>
        <button type="submit" className="btn btn-primary" disabled={busy || !file || prompt.trim().length < 3}>
          {busy ? 'Uploading…' : 'Reimagine it'}
        </button>
      </div>
    </form>
  );
}
