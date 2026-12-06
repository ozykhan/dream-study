'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** `short` is the label on phones, where four full labels and the wordmark don't fit one row. */
const LINKS: Array<{ href: string; label: string; short?: string }> = [
  { href: '/', label: 'Create' },
  { href: '/boards', label: 'Moodboard', short: 'Boards' },
  { href: '/darkroom', label: 'Darkroom' },
  { href: '/gallery', label: 'Gallery' },
];

export function Nav() {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      {LINKS.map((l) => {
        const active = l.href === '/' ? path === '/' : path === l.href || path.startsWith(`${l.href}/`);
        return (
          <Link key={l.href} href={l.href} aria-current={active ? 'page' : undefined}>
            {l.short ? (
              <>
                <span className="nav-long">{l.label}</span>
                <span className="nav-short">{l.short}</span>
              </>
            ) : (
              l.label
            )}
          </Link>
        );
      })}
    </nav>
  );
}
