'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '/', label: 'Create' },
  { href: '/gallery', label: 'Gallery' },
  { href: '/reimagine', label: 'Reimagine' },
  { href: '/lab', label: 'Lab' },
  { href: '/evals', label: 'Evals' },
  { href: '/about', label: 'About' },
];

export function Nav() {
  const path = usePathname();
  return (
    <nav className="nav" aria-label="Main">
      {LINKS.map((l) => {
        const active = l.href === '/' ? path === '/' : path === l.href || path.startsWith(`${l.href}/`);
        return (
          <Link key={l.href} href={l.href} aria-current={active ? 'page' : undefined}>
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
