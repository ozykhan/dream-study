import Link from 'next/link';
import { redirect } from 'next/navigation';
import { HeaderBudget } from '@/components/BudgetPill';
import { Nav } from '@/components/Nav';
import { ProfileMenu } from '@/components/ProfileMenu';
import { RailToggle } from '@/components/ThreadRail';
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
          <div className="topbar-left">
            <RailToggle />
            <Link href="/" className="brand">
              Dream Study
            </Link>
          </div>
          <Nav />
          <div className="topbar-right">
            <HeaderBudget />
            <ProfileMenu repoUrl={repoUrl} />
          </div>
        </div>
      </header>
      <div className="shell">
        {children}
        <footer className="footer">
          <span>An independent study of the Dream app, not an official Dream product. Images and photo edits are made on fal, Darkroom images on the mesh; the chat model runs on Singular.</span>
          <a href={repoUrl}>Source code</a>
        </footer>
      </div>
    </>
  );
}
