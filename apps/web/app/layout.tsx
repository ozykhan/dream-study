import type { Metadata, Viewport } from 'next';
import { Inter, Instrument_Serif, JetBrains_Mono } from 'next/font/google';
import './globals.css';

// Downloaded at build time and served with the app, so the browser sends nothing to Google.
const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const serif = Instrument_Serif({ subsets: ['latin'], weight: '400', style: ['normal', 'italic'], variable: '--font-serif', display: 'swap' });
const mono = JetBrains_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-mono', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'Dream Study', template: '%s · Dream Study' },
  description: 'An improved take on the Dream app: each prompt goes to the image model that suits it, with the time and cost shown.',
};

export const viewport: Viewport = { themeColor: '#030003', width: 'device-width', initialScale: 1 };

/** Fonts and the page itself. The app's top bar is in (app)/layout.tsx, so the unlock screen stands alone. */
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${serif.variable} ${mono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
