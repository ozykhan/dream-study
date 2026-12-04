import type { Metadata, Viewport } from 'next';
import Link from 'next/link';
import { BudgetPill } from '@/components/BudgetPill';
import { Nav } from '@/components/Nav';
import { readConfig } from '@/lib/config';
import { getSession } from '@/lib/session';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Dream Study', template: '%s · Dream Study' },
  description: 'An improved take on the Dream app: each prompt goes to the image model that suits it, with the time and cost shown.',
};

export const viewport: Viewport = { themeColor: '#0c0d11', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const { unlocked } = await getSession();
  const { repoUrl } = readConfig();
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <div className="topbar-inner">
            <Link href="/" className="brand">
              <span className="brand-mark" aria-hidden />
              <span className="brand-name">Dream Study</span>
            </Link>
            <Nav />
            <div className="topbar-right">
              <BudgetPill />
              {unlocked ? (
                <span className="pill pill-ok" title="This browser can create images">Unlocked</span>
              ) : (
                <Link href="/unlock" className="btn btn-sm">
                  Unlock
                </Link>
              )}
            </div>
          </div>
        </header>
        <div className="shell">
          {children}
          <footer className="footer">
            <span>An independent study of the Dream app, not an official Dream product. Images are made through Singular, and photo edits through fal.</span>
            <a href={repoUrl}>Source code</a>
          </footer>
        </div>
      </body>
    </html>
  );
}
