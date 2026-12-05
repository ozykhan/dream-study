'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BoardSummary } from '@dream-study/contract/views';
import { Icon } from './Icon';

/**
 * "Pin to board" for one image: a list of the visitor's boards with a tick on those that hold it,
 * a tap to pin or unpin, and a field for a new board. The list sits over the page (fixed), so a
 * tile's rounded corners or a lightbox can't clip it.
 */
export function PinToBoard({ creationId, variant = 'button', className }: { creationId: string; variant?: 'button' | 'icon'; className?: string }) {
  const [open, setOpen] = useState(false);
  const [boards, setBoards] = useState<BoardSummary[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setError('');
    fetch(`/api/boards?creationId=${encodeURIComponent(creationId)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => setBoards(j.boards ?? []))
      .catch(() => setError('Could not load your boards.'));
    const away = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !button.current?.contains(t)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      setOpen(false);
    };
    const shut = () => setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc, true);
    window.addEventListener('resize', shut);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc, true);
      window.removeEventListener('resize', shut);
    };
  }, [open, creationId]);

  // Under the button, kept inside the window.
  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const b = button.current.getBoundingClientRect();
    const width = 260;
    const height = pop.current?.offsetHeight ?? 220;
    const below = b.bottom + 6 + height < window.innerHeight;
    setAt({ top: below ? b.bottom + 6 : Math.max(8, b.top - 6 - height), left: Math.max(8, Math.min(b.left, window.innerWidth - width - 8)) });
  }, [open, boards]);

  async function toggle(b: BoardSummary) {
    setError('');
    setBusy(b.id);
    try {
      const res = b.pinId
        ? await fetch(`/api/boards/${b.id}/pins/${b.pinId}`, { method: 'DELETE' })
        : await fetch(`/api/boards/${b.id}/pins`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ creationId }) });
      const j = await res.json().catch(() => null);
      if (!res.ok) return setError(j?.message ?? 'That did not work.');
      const pinId = b.pinId ? null : (j?.pin?.id ?? null);
      setBoards((list) => list?.map((x) => (x.id === b.id ? { ...x, pinId, pins: x.pins + (b.pinId ? -1 : 1) } : x)) ?? null);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setBusy(null);
    }
  }

  async function createAndPin(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const res = await fetch('/api/boards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    const j = await res.json().catch(() => null);
    if (!res.ok) return setError(j?.message ?? 'Could not make the board.');
    const board: BoardSummary = { ...j.board, pinId: null };
    setBoards((list) => [board, ...(list ?? [])]);
    setName('');
    await toggle(board);
  }

  const pinned = boards?.some((b) => b.pinId) ?? false;
  return (
    <>
      <button
        ref={button}
        type="button"
        className={`${variant === 'icon' ? 'pin-to-board' : 'btn btn-sm'} ${className ?? ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Pin to a moodboard"
        title="Pin to a moodboard"
        data-pinned={pinned || undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen((o) => !o);
        }}
      >
        <Icon name="pin" size={14} />
        {variant === 'button' && 'Pin to board'}
      </button>
      {open && (
        <div
          ref={pop}
          className="pin-pop card"
          role="dialog"
          aria-label="Pin to a moodboard"
          style={at ? { top: at.top, left: at.left } : { visibility: 'hidden' }}
          onClick={(e) => e.stopPropagation()}
        >
          <span className="pin-pop-label">Pin to a moodboard</span>
          {boards === null && !error && <span className="hint">Loading…</span>}
          {boards?.length === 0 && <span className="hint">No boards yet. Name one:</span>}
          {boards?.map((b) => (
            <button key={b.id} type="button" role="menuitemcheckbox" aria-checked={!!b.pinId} className="menu-item" disabled={busy === b.id} onClick={() => toggle(b)}>
              <span className="check" aria-hidden>
                {b.pinId ? <Icon name="check" size={14} strokeWidth={2.4} /> : null}
              </span>
              <span className="pin-pop-name">{b.name}</span>
              <span className="hint-faint">{b.pins}</span>
            </button>
          ))}
          <form onSubmit={createAndPin} className="pin-pop-new">
            <label className="sr-only" htmlFor={`new-board-${creationId}`}>
              New board name
            </label>
            <input id={`new-board-${creationId}`} className="input" placeholder="New board" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn btn-sm" disabled={!name.trim()}>
              Add
            </button>
          </form>
          {error && <span className="error-text">{error}</span>}
        </div>
      )}
    </>
  );
}
