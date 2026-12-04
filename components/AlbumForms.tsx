'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function NewAlbumForm() {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const router = useRouter();
  return (
    <form
      style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}
      onSubmit={async (e) => {
        e.preventDefault();
        setError('');
        const res = await fetch('/api/albums', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name }) });
        if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? 'Could not make the album.');
        setName('');
        router.refresh();
      }}
    >
      <label htmlFor="album-name" className="sr-only">
        Album name
      </label>
      <input id="album-name" className="input" style={{ maxWidth: 260 }} placeholder="New album name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn" disabled={!name.trim()}>
        New album
      </button>
      {error && <span className="error-text">{error}</span>}
    </form>
  );
}

export function AlbumControls({ id, name }: { id: string; name: string }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [error, setError] = useState('');
  const router = useRouter();

  async function rename(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch(`/api/albums/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: value }) });
    if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? 'Could not rename it.');
    setEditing(false);
    router.refresh();
  }

  async function remove() {
    if (!window.confirm(`Delete the album "${name}"? The images stay in your gallery.`)) return;
    const res = await fetch(`/api/albums/${id}`, { method: 'DELETE' });
    if (!res.ok) return setError('Could not delete it.');
    router.push('/gallery?tab=albums');
    router.refresh();
  }

  if (editing) {
    return (
      <form onSubmit={rename} style={{ display: 'flex', gap: 8 }}>
        <label htmlFor="rename" className="sr-only">
          Album name
        </label>
        <input id="rename" className="input" value={value} maxLength={60} onChange={(e) => setValue(e.target.value)} autoFocus />
        <button className="btn" type="submit" disabled={!value.trim()}>
          Save
        </button>
        <button className="btn btn-ghost" type="button" onClick={() => setEditing(false)}>
          Cancel
        </button>
        {error && <span className="error-text">{error}</span>}
      </form>
    );
  }
  return (
    <div className="actions">
      <button className="btn btn-sm" type="button" onClick={() => setEditing(true)}>
        Rename
      </button>
      <button className="btn btn-sm btn-danger" type="button" onClick={remove}>
        Delete album
      </button>
      {error && <span className="error-text">{error}</span>}
    </div>
  );
}

export function RemoveFromAlbum({ albumId, creationId }: { albumId: string; creationId: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="btn btn-sm btn-ghost"
      onClick={async () => {
        await fetch(`/api/albums/${albumId}/items?creationId=${encodeURIComponent(creationId)}`, { method: 'DELETE' });
        router.refresh();
      }}
    >
      Remove
    </button>
  );
}
