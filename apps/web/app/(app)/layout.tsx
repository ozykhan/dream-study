import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Nav } from '@/components/Nav';
import { ProfileMenu } from '@/components/ProfileMenu';
import { getSession, getSettings } from '@/lib/api';

/**
 * Every page of the app, behind the unlock screen. The proxy sends a browser without the access
 * cookie to /unlock before this runs; this catches a cookie whose code was taken out of
 * ACCESS_CODES. The backend refuses each page's data without a valid cookie either way.
 */
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const [{ unlocked }, { repoUrl }] = await Promise.all([getSession(), getSettings()]);
  if (!unlocked) redirect('/unlock');
  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <Link href="/" className="brand">
            Dream Study
          </Link>
          <Nav />
          <ProfileMenu repoUrl={repoUrl} />
        </div>
      </header>
      <div className="shell">
        {children}
        <footer className="footer">
          <span>An independent study of the Dream app, not an official Dream product. Images and photo edits are made on fal; the chat model runs on Singular.</span>
          <a href={repoUrl}>Source code</a>
        </footer>
      </div>
    </>
  );
}
