'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { STYLES } from '@dream-study/contract/styles';
import type { ChatThread } from '@dream-study/contract/views';
import { Icon } from './Icon';

// The list of threads beside the chat on Create. On a wide screen it sits on the left and the
// button in the top bar folds it away (remembered on this browser); on a phone it is a drawer
// that the same button opens. Both states live on <html> as data attributes, so the top bar and
// the page can share them without a context.

const NARROW = '(max-width: 900px)';
const STORE = 'dream-study:rail';
const CHANGE = 'rail:change';

function isOpen(): boolean {
  const el = document.documentElement;
  return window.matchMedia(NARROW).matches ? 'railOpen' in el.dataset : !('railClosed' in el.dataset);
}

function setOpen(open: boolean) {
  const el = document.documentElement;
  if (window.matchMedia(NARROW).matches) {
    if (open) el.dataset.railOpen = '';
    else delete el.dataset.railOpen;
  } else if (open) {
    delete el.dataset.railClosed;
    localStorage.removeItem(STORE);
  } else {
    el.dataset.railClosed = '';
    localStorage.setItem(STORE, 'closed');
  }
  window.dispatchEvent(new Event(CHANGE));
}

/** Closes the phone drawer (after picking a thread); a wide screen's rail stays as it is. */
export function closeDrawer() {
  delete document.documentElement.dataset.railOpen;
  window.dispatchEvent(new Event(CHANGE));
}

/** The button at the left of the top bar that shows or hides the threads. Only on Create. */
export function RailToggle() {
  const path = usePathname();
  const [open, setOpenState] = useState(true);
  useEffect(() => {
    if (localStorage.getItem(STORE) === 'closed') document.documentElement.dataset.railClosed = '';
    const sync = () => setOpenState(isOpen());
    sync();
    const narrow = window.matchMedia(NARROW);
    window.addEventListener(CHANGE, sync);
    narrow.addEventListener('change', sync);
    return () => {
      window.removeEventListener(CHANGE, sync);
      narrow.removeEventListener('change', sync);
    };
  }, []);
  if (path !== '/') return null;
  return (
    <button
      type="button"
      className="rail-toggle"
      aria-label={open ? 'Hide the threads' : 'Show the threads'}
      aria-controls="thread-rail"
      aria-expanded={open}
      onClick={() => setOpen(!isOpen())}
    >
      <Icon name="sidebar" size={16} strokeWidth={1.75} />
    </button>
  );
}

/** "2m", "1h", "3d" since a time. */
function ago(iso: string, now: number): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

export function ThreadRail({ threads, current, chips }: { threads: ReadonlyArray<ChatThread>; current: number | null; chips: { styleId: string; aspect: string } }) {
  const router = useRouter();
  // Times are worked out in the browser after it loads, so the server and the browser draw the same first page.
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(tick);
  }, []);

  async function newThread() {
    closeDrawer();
    await fetch('/api/chat', { method: 'DELETE' }).catch(() => null);
    router.push('/');
    router.refresh();
  }

  const style = STYLES.find((s) => s.id === chips.styleId) ?? STYLES[0];
  return (
    <>
      <aside className="rail" id="thread-rail" aria-label="Threads">
        <button type="button" className="rail-new" onClick={newThread}>
          <span>New thread</span>
          <Icon name="plus" size={14} strokeWidth={1.75} />
        </button>
        {threads.length > 0 && (
          <nav className="rail-section" aria-label="Recent threads">
            <div className="rail-label">Recent</div>
            <ul className="rail-list">
              {threads.map((t) => (
                <li key={t.id}>
                  <Link href={`/?thread=${t.id}`} className="rail-item" aria-current={t.id === current ? 'page' : undefined} title={t.title} onClick={closeDrawer}>
                    <span className="rail-title">{t.title}</span>
                    <span className="rail-meta">{now ? ago(t.updatedAt, now) : ''}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="rail-footer">
          <div className="rail-stat">
            <span>Active style</span>
            <span>{style.name}</span>
          </div>
          <div className="rail-stat">
            <span>Active ratio</span>
            <span>{chips.aspect}</span>
          </div>
        </div>
      </aside>
      <div className="rail-backdrop" onClick={closeDrawer} aria-hidden />
    </>
  );
}
