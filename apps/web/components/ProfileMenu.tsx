'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { BudgetLines } from './BudgetPill';
import { Icon } from './Icon';

const PAGES = [
  { href: '/reimagine', label: 'Reimagine' },
  { href: '/lab', label: 'Lab' },
  { href: '/evals', label: 'Evals' },
  { href: '/about', label: 'About' },
];

/** The round button on the right of the top bar, with the pages that are not tabs and what is left to spend. */
export function ProfileMenu({ repoUrl }: { repoUrl: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const path = usePathname();
  const router = useRouter();

  /** Starts a new conversation on Create; the old images stay in the gallery. */
  async function newChat() {
    setOpen(false);
    await fetch('/api/chat', { method: 'DELETE' }).catch(() => null);
    if (path !== '/') router.push('/');
    router.refresh();
  }

  /** Forgets the access code on this browser, so the next visit starts at the unlock screen. */
  async function lock() {
    setOpen(false);
    await fetch('/api/unlock', { method: 'DELETE' }).catch(() => null);
    window.location.assign('/unlock');
  }

  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  return (
    <div className="profile" ref={box} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
      <button type="button" className="avatar" aria-label="Open the menu" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((o) => !o)}>
        <Icon name="user" size={18} />
      </button>
      {open && (
        <div className="profile-pop" role="menu">
          <div className="profile-head">Unlocked on this browser</div>
          <BudgetLines />
          <button type="button" role="menuitem" className="profile-item profile-button" onClick={newChat}>
            New chat
          </button>
          {PAGES.map((p) => (
            <Link key={p.href} role="menuitem" href={p.href} className="profile-item" aria-current={path.startsWith(p.href) ? 'page' : undefined}>
              {p.label}
            </Link>
          ))}
          <a role="menuitem" href={repoUrl} className="profile-item">
            Source code
          </a>
          <div className="profile-sep" role="separator" />
          <button type="button" role="menuitem" className="profile-item profile-button" onClick={lock}>
            Lock this browser
          </button>
        </div>
      )}
    </div>
  );
}
