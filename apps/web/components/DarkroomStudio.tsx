'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ASPECTS, isAspect, type AspectId } from '@dream-study/contract/aspect';
import { DARKROOM_ASPECTS, shortNode } from '@dream-study/contract/darkroom';
import type { CreationView, DarkroomView } from '@dream-study/contract/views';
import { Icon } from './Icon';
import { CheckNote, isChecking } from './CheckNote';
import { isPending, useTicker } from './useCreation';

const SHAPES = ASPECTS.filter((a) => (DARKROOM_ASPECTS as string[]).includes(a.id));

/** "48 s", "2 min 14 s", "12 min". */
function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return m >= 10 || rest === 0 ? `${m} min` : `${m} min ${rest} s`;
}

/** A running clock: "1:07". */
function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** What a print waiting or developing says, in one line. */
function stageText(c: CreationView): string {
  const d = c.darkroom;
  if (!d || d.stage === 'checking') return 'Checking the prompt';
  if (d.stage === 'developing') return d.nodeId ? `Developing on machine ${shortNode(d.nodeId)}` : 'Developing on a machine';
  if (d.attempts > 0) return 'A machine went quiet. Waiting for another one';
  if (d.queuePosition) return `Waiting for a machine, ${d.queuePosition} ahead`;
  return 'Waiting for a machine';
}

/** The browser's Darkroom images, polled while any of them is still going or being checked. */
function useDarkroom(initial: DarkroomView) {
  const [view, setView] = useState(initial);
  const offset = useRef(0);
  const pending = view.creations.some((c) => isPending(c) || isChecking(c));

  const refresh = useCallback(async () => {
    try {
      const r = await fetch('/api/darkroom', { cache: 'no-store' });
      if (!r.ok) return;
      const next = (await r.json()) as DarkroomView;
      const now = next.creations[0]?.now;
      if (now) offset.current = Date.parse(now) - Date.now();
      setView(next);
    } catch {
      /* try again next tick */
    }
  }, []);

  useEffect(() => {
    const now = initial.creations[0]?.now;
    if (now) offset.current = Date.parse(now) - Date.now();
  }, [initial]);

  useEffect(() => {
    if (!pending) return;
    const t = setInterval(refresh, 3000);
    // Back on the tab after a while away: catch up at once.
    const onVisible = () => document.visibilityState === 'visible' && refresh();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [pending, refresh]);

  return { view, setView, refresh, offset };
}

/** The tab's title says when something is developing, and when it is ready while the tab was in the background. */
function useTabTitle(creations: readonly CreationView[]) {
  const developing = creations.filter(isPending).length;
  const before = useRef(developing);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (developing < before.current && document.visibilityState === 'hidden') setReady(true);
    before.current = developing;
  }, [developing]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && setReady(false);
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  useEffect(() => {
    document.title = ready ? 'Ready · Darkroom' : developing > 0 ? 'Developing · Darkroom' : 'Darkroom · Dream Study';
  }, [ready, developing]);
}

export function DarkroomStudio({ initial }: { initial: DarkroomView }) {
  const { view, setView, refresh, offset } = useDarkroom(initial);
  const [prompt, setPrompt] = useState('');
  const [aspect, setAspect] = useState<AspectId>('1:1');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useTabTitle(view.creations);
  const busy = view.creations.some((c) => c.mine && isPending(c));
  const minutes = Math.round(view.timeoutSeconds / 60);

  const develop = async (text: string, shape: AspectId) => {
    setSending(true);
    setError(null);
    try {
      const r = await fetch('/api/darkroom', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: text, aspect: shape }) });
      const body = (await r.json().catch(() => null)) as { creation?: CreationView | null; message?: string } | null;
      if (!r.ok) {
        setError(body?.message ?? 'Could not send it. Try again.');
        return;
      }
      const created = body?.creation;
      if (created) setView((v) => ({ ...v, creations: [created, ...v.creations.filter((c) => c.id !== created.id)] }));
      setPrompt('');
      await refresh();
    } catch {
      setError('Could not reach the server. Try again.');
    } finally {
      setSending(false);
    }
  };

  const cancel = async (id: string) => {
    const r = await fetch(`/api/darkroom/${id}/cancel`, { method: 'POST' }).catch(() => null);
    if (r && !r.ok) {
      const body = (await r.json().catch(() => null)) as { message?: string } | null;
      setError(body?.message ?? 'Could not cancel it.');
    }
    await refresh();
  };

  return (
    <div className="darkroom">
      <div className="page-head">
        <div>
          <h1>Darkroom</h1>
          <p>
            Slow images, developed on the mesh: a network of ordinary computers that take turns. Each one takes a few minutes, and every finished image carries a receipt signed by the machine that made it.
            You can leave and come back.
          </p>
        </div>
      </div>

      <form
        className="darkroom-compose card"
        onSubmit={(e) => {
          e.preventDefault();
          if (prompt.trim()) void develop(prompt.trim(), aspect);
        }}
      >
        <textarea
          className="textarea darkroom-prompt"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="A lighthouse at dusk, long exposure, the beam sweeping through sea fog"
          maxLength={1000}
          rows={3}
          disabled={!view.open}
          aria-label="Prompt"
        />
        <div className="darkroom-compose-row">
          <div className="chips" role="group" aria-label="Shape">
            {SHAPES.map((a) => (
              <button key={a.id} type="button" className="chip" aria-pressed={aspect === a.id} onClick={() => setAspect(a.id)} disabled={!view.open}>
                <span className="darkroom-shape" style={{ aspectRatio: `${a.w} / ${a.h}` }} aria-hidden />
                {a.id === '1:1' ? 'Square' : a.id}
              </button>
            ))}
          </div>
          <button className="btn btn-primary" type="submit" disabled={!view.open || sending || busy || prompt.trim().length < 3}>
            {sending ? 'Sending' : 'Develop'}
          </button>
        </div>
        {!view.open ? (
          <p className="hint">The darkroom is closed: this server isn&apos;t connected to the mesh yet.</p>
        ) : busy ? (
          <p className="hint">One image at a time. This one is still developing.</p>
        ) : (
          <p className="hint-faint">Usually a few minutes. Darkroom gives up after {minutes} minutes if no machine finishes it.</p>
        )}
        {error && <p className="error-text">{error}</p>}
      </form>

      {view.creations.length === 0 ? (
        <div className="empty card">
          <h2>Nothing developing</h2>
          <p>Write a prompt and press Develop. It waits for a free machine on the mesh, then develops there.</p>
        </div>
      ) : (
        <div className="darkroom-prints">
          {view.creations.map((c) => (
            <Print key={c.id} c={c} offsetMs={offset.current} onCancel={() => cancel(c.id)} onRetry={() => develop(c.prompt, isAspect(c.aspect) ? c.aspect : '1:1')} canRetry={view.open && !busy} />
          ))}
        </div>
      )}
    </div>
  );
}

function Print({ c, offsetMs, onCancel, onRetry, canRetry }: { c: CreationView; offsetMs: number; onCancel: () => void; onRetry: () => void; canRetry: boolean }) {
  const pending = isPending(c);
  const now = useTicker(pending);
  const d = c.darkroom;
  const shape = ASPECTS.find((a) => a.id === c.aspect) ?? ASPECTS[0];
  const elapsed = now + offsetMs - Date.parse(c.createdAt);
  const stage = d?.stage ?? (pending ? 'checking' : c.status === 'done' ? 'done' : 'failed');

  return (
    <article className="print card" data-stage={stage}>
      {/* A print that never developed keeps a short strip instead of its full shape. */}
      <div className={c.image || pending ? 'print-frame' : 'print-frame print-frame-short'} style={c.image || pending ? { aspectRatio: `${c.image?.width ?? shape.w} / ${c.image?.height ?? shape.h}` } : undefined}>
        {c.image ? (
          <a href={c.image.url} target="_blank" rel="noreferrer" aria-label="Open the full image">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={c.image.thumbUrl} alt={c.prompt} loading="lazy" />
          </a>
        ) : pending ? (
          <div className="print-safelight" aria-live="polite">
            <span className="print-stage">{stageText(c)}</span>
            <span className="print-clock">{clock(elapsed)}</span>
          </div>
        ) : (
          <div className="print-empty">
            <Icon name="alert" size={20} />
          </div>
        )}
      </div>
      <div className="print-body">
        <p className="print-prompt">{c.prompt}</p>
        {pending && (
          <div className="print-actions">
            <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
              Cancel
            </button>
          </div>
        )}
        {c.status === 'done' && d && <Receipt c={c} />}
        <CheckNote c={c} />
        {!pending && c.status !== 'done' && (
          <>
            <p className={stage === 'cancelled' ? 'hint' : 'error-text'}>{c.error ?? 'It was not made.'}</p>
            {canRetry && c.status !== 'blocked' && (
              <div className="print-actions">
                <button type="button" className="btn btn-sm" onClick={onRetry}>
                  Try again
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </article>
  );
}

/** Where and how it was made, and whether the machine's signature checked out. */
function Receipt({ c }: { c: CreationView }) {
  const d = c.darkroom!;
  const r = d.receipt;
  const details = [d.model && d.model !== 'echo' ? d.model : d.task === 'echo' ? 'echo test' : null, d.seed !== null ? `seed ${d.seed}` : null, d.nodeMs ? `${duration(d.nodeMs)} on the machine` : null].filter(Boolean);
  return (
    <div className="receipt">
      <p>
        Developed{r ? <> on machine <code title={r.nodeId}>{shortNode(r.nodeId)}</code></> : null} in {duration(c.renderMs ?? 0)}
        {d.attempts > 1 ? `, after ${d.attempts - 1} ${d.attempts === 2 ? 'machine' : 'machines'} went quiet` : ''}
      </p>
      {details.length > 0 && <p className="receipt-details">{details.join(' · ')}</p>}
      {r?.verified && (
        <p className="receipt-check">
          <Icon name="check" size={13} strokeWidth={2.5} /> Signature checked
        </p>
      )}
    </div>
  );
}
