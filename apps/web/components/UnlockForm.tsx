'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export function UnlockForm() {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  return (
    <form
      className="unlock card"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        try {
          const res = await fetch('/api/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
          if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? "That code didn't work.");
          router.push('/');
          router.refresh();
        } finally {
          setBusy(false);
        }
      }}
    >
      <h1>Unlock creating</h1>
      <p className="hint">
        Every image is a paid call to Singular, so creating needs an access code. Browsing the gallery, the Lab and Reimagine is open to everyone.
      </p>
      <label className="field">
        <span className="field-label">Access code</span>
        <input className="input" type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} autoFocus />
      </label>
      {error && <p className="error-text">{error}</p>}
      <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>
        {busy ? 'Checking…' : 'Unlock'}
      </button>
    </form>
  );
}
