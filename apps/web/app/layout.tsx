import type { Metadata, Viewport } from 'next';
import { Inter, Instrument_Serif, Space_Grotesk, Space_Mono } from 'next/font/google';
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

/** Fonts and the page itself. The app's top bar is in (app)/layout.tsx, so the unlock screen stands alone. */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${grotesk.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
