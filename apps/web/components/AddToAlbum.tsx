'use client';

import { useEffect, useRef, useState } from 'react';

type Album = { id: string; name: string; count: number; has?: boolean };

export function AddToAlbum({ creationId }: { creationId: string }) {
  const [open, setOpen] = useState(false);
  const [albums, setAlbums] = useState<Album[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    fetch(`/api/albums?creationId=${encodeURIComponent(creationId)}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => setAlbums(j.albums ?? []))
      .catch(() => setError('Could not load albums.'));
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open, creationId]);

  async function toggle(a: Album) {
    setError('');
    const res = a.has
      ? await fetch(`/api/albums/${a.id}/items?creationId=${encodeURIComponent(creationId)}`, { method: 'DELETE' })
      : await fetch(`/api/albums/${a.id}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ creationId }) });
    if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? 'That did not work.');
    setAlbums((list) => list?.map((x) => (x.id === a.id ? { ...x, has: !a.has, count: x.count + (a.has ? -1 : 1) } : x)) ?? null);
  }

  async function createAndAdd(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const res = await fetch('/api/albums', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
    const j = await res.json().catch(() => null);
    if (!res.ok) return setError(j?.message ?? 'Could not make the album.');
    const album: Album = { ...j.album, has: false };
    setAlbums((list) => [album, ...(list ?? [])]);
    setName('');
    await toggle(album);
  }

  return (
    <div className="menu" ref={box}>
      <button type="button" className="btn btn-sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Add to album
      </button>
      {open && (
        <div className="menu-pop card" role="menu">
          {albums === null && <span className="hint">Loading…</span>}
          {albums?.length === 0 && <span className="hint">No albums yet. Make one:</span>}
          {albums?.map((a) => (
            <button key={a.id} type="button" role="menuitemcheckbox" aria-checked={!!a.has} className="menu-item" onClick={() => toggle(a)}>
              <span className="check" aria-hidden>
                {a.has ? '✓' : ''}
              </span>
              {a.name}
              <span className="hint-faint" style={{ marginLeft: 'auto' }}>
                {a.count}
              </span>
            </button>
          ))}
          <form onSubmit={createAndAdd} style={{ display: 'flex', gap: 6, marginTop: 4 }}>
            <label className="sr-only" htmlFor={`new-album-${creationId}`}>
              New album name
            </label>
            <input id={`new-album-${creationId}`} className="input" style={{ padding: '6px 9px' }} placeholder="New album" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            <button type="submit" className="btn btn-sm" disabled={!name.trim()}>
              Add
            </button>
          </form>
          {error && <span className="error-text">{error}</span>}
        </div>
      )}
    </div>
  );
}
