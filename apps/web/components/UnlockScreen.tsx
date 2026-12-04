'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Icon } from './Icon';

/** Images we made (style thumbnails and eval renders), drifting behind the card. */
const WALL = [
  ['styles/oil', 'evals/2026-12-04/fox.flux-2-dev', 'styles/neon', 'evals/2026-12-04/cake.flux-2-dev'],
  ['evals/2026-12-04/lighthouse.flux-2-dev', 'styles/watercolor', 'evals/2026-12-04/oud.gpt-image-2', 'styles/pixel'],
  ['styles/anime', 'evals/2026-12-04/travel-poster.flux-2-dev', 'styles/3d', 'evals/2026-12-04/ramen.flux-2-dev'],
  ['evals/2026-12-04/neon-noodles.flux-2-dev', 'styles/golden-hour', 'evals/2026-12-04/chess.gpt-image-2', 'styles/comic'],
  ['styles/fantasy', 'evals/2026-12-04/bakery-sign.flux-2-dev', 'styles/isometric', 'evals/2026-12-04/bicycle.gpt-image-2'],
];

/**
 * The first thing a browser sees: the whole app sits behind the access code. POST /api/unlock
 * sets the cookie, then the visitor goes on to the page they asked for.
 */
export function UnlockScreen({ next, repoUrl }: { next: string; repoUrl: string }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();

  async function unlock(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !code.trim()) return;
    setBusy(true);
    setError('');
    const res = await fetch('/api/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).catch(() => null);
    if (res?.ok) {
      router.replace(next);
      router.refresh();
      return;
    }
    setBusy(false);
    setError(res ? ((await res.json().catch(() => null))?.message ?? "That code didn't work.") : 'Could not reach the server. Try again.');
  }

  return (
    <main className="gate">
      <div className="gate-wall" aria-hidden>
        {WALL.map((column, i) => (
          <div key={i} className="gate-column">
            {/* Twice over, so the drift loops without a seam. */}
            {[...column, ...column].map((src, j) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={j} src={`/${src}.webp`} alt="" width={512} height={512} decoding="async" fetchPriority="low" />
            ))}
          </div>
        ))}
      </div>

      <section className="gate-card" aria-labelledby="gate-title">
        <h1 id="gate-title" className="gate-brand">
          Dream Study
        </h1>
        <p className="gate-lede">Each prompt goes to the image model that suits it, and every image shows why, how long it took and what it cost.</p>
        <form className="gate-form" onSubmit={unlock}>
          <label className="gate-label" htmlFor="gate-code">
            Access code
          </label>
          <input
            id="gate-code"
            className="gate-input"
            type="password"
            autoComplete="current-password"
            autoFocus
            placeholder="Enter your access code"
            aria-invalid={!!error}
            aria-describedby={error ? 'gate-error' : undefined}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
          {error && (
            <p id="gate-error" className="gate-error" role="alert">
              {error}
            </p>
          )}
          <button type="submit" className="gate-btn" disabled={busy || !code.trim()}>
            <Icon name="lock" size={16} />
            {busy ? 'Checking…' : 'Unlock'}
          </button>
        </form>
        <p className="gate-fine">A private study build. Every image is a paid call, so it opens with a code.</p>
      </section>

      <footer className="gate-foot">
        <span>An independent study of the Dream app, not an official Dream product.</span>
        <a href={repoUrl}>Source code</a>
      </footer>
    </main>
  );
}
