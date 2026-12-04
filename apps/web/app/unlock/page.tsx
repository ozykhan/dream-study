import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { UnlockScreen } from '@/components/UnlockScreen';
import { getSession, getSettings } from '@/lib/api';

export const metadata: Metadata = { title: { absolute: 'Dream Study' } };

const HERE = 'https://this.site.invalid';

/**
 * Where to go after unlocking: a page on this site, never another one. Parsed the way a browser
 * would (it drops tabs and turns backslashes into slashes), so "/\evil.example" can't slip out.
 */
function nextPage(raw: string | string[] | undefined): string {
  if (typeof raw !== 'string' || !raw.startsWith('/')) return '/';
  const url = URL.parse(raw, HERE);
  if (!url || url.origin !== HERE || url.pathname.startsWith('/unlock')) return '/';
  return url.pathname + url.search + url.hash;
}

export default async function UnlockPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const next = nextPage((await searchParams).next);
  const [{ unlocked }, { repoUrl }] = await Promise.all([getSession(), getSettings()]);
  if (unlocked) redirect(next);
  return <UnlockScreen next={next} repoUrl={repoUrl} />;
}
