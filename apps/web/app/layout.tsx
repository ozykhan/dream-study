import type { Metadata, Viewport } from 'next';
import { Inter, Instrument_Serif, Space_Grotesk, Space_Mono } from 'next/font/google';
import Link from 'next/link';
import { Nav } from '@/components/Nav';
import { ProfileMenu } from '@/components/ProfileMenu';
import { getSession, getSettings } from '@/lib/api';
import './globals.css';

// Downloaded at build time and served with the app, so the browser sends nothing to Google.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const serif = Instrument_Serif({ subsets: ['latin'], weight: '400', style: ['normal', 'italic'], variable: '--font-serif', display: 'swap' });
const grotesk = Space_Grotesk({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-grotesk', display: 'swap' });
const mono = Space_Mono({ subsets: ['latin'], weight: ['400', '700'], variable: '--font-mono', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Dream Study', template: '%s · Dream Study' },
  description: 'An improved take on the Dream app: each prompt goes to the image model that suits it, with the time and cost shown.',
};

export const viewport: Viewport = { themeColor: '#0c0c0e', width: 'device-width', initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [{ unlocked }, { repoUrl }] = await Promise.all([getSession(), getSettings()]);
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${grotesk.variable} ${mono.variable}`}>
      <body>
        <header className="topbar">
          <div className="topbar-inner">
            <Link href="/" className="brand">
              Dream Study
            </Link>
            <Nav />
            <ProfileMenu unlocked={unlocked} repoUrl={repoUrl} />
          </div>
        </header>
        <div className="shell">
          {children}
          <footer className="footer">
            <span>An independent study of the Dream app, not an official Dream product. Images and photo edits are made on fal; the chat model runs on Singular.</span>
            <a href={repoUrl}>Source code</a>
          </footer>
        </div>
      </body>
    </html>
  );
}
