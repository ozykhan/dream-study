'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { CreationView, ImageCheck } from '@dream-study/contract/views';
import { refreshBudget } from './BudgetPill';
import { Icon } from './Icon';

/** "the sign reads OPNE" as a sentence: "The sign reads OPNE." */
function sentence(s: string): string {
  const t = s.trim();
  return t ? `${t.charAt(0).toLocaleUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? '' : '.'}` : '';
}

const WHY: Record<NonNullable<ImageCheck['why']>, string> = {
  failed: "The check of this image didn't answer.",
  budget: "Today's budget for the chat model is used up, so this image wasn't checked.",
  stale: "The check of this image never answered.",
};

/** Still being checked, or not, once the image is in: the page keeps asking until the check is in too. */
export function isChecking(c: Pick<CreationView, 'check'> | null | undefined): boolean {
  return c?.check?.state === 'checking';
}

/**
 * What the check of a finished image found, on the image: nothing when it is clean, otherwise what
 * is wrong with a way to fix it, or that it was not checked. In a set (`set`) a clean image says so
 * too, and one being checked says that, so the routes can be told apart. `onFix` makes the fix some
 * other way (the chat sends it as a message); without it, the fix is an edit made here, and the page
 * moves to it.
 */
export function CheckNote({ c, set = false, onFix, busy = false }: { c: CreationView; set?: boolean; onFix?: () => void; busy?: boolean }) {
  const router = useRouter();
  const [fixing, setFixing] = useState(false);
  const [error, setError] = useState('');
  const check = c.check;
  if (!check) return null;

  async function fixHere() {
    setFixing(true);
    setError('');
    const res = await fetch(`/api/creations/${c.id}/fix`, { method: 'POST' }).catch(() => null);
    const j = (await res?.json().catch(() => null)) as { id?: string; message?: string } | null;
    if (!res?.ok || !j?.id) {
      setFixing(false);
      return setError(j?.message ?? 'Could not start the fix.');
    }
    refreshBudget();
    router.push(`/creations/${j.id}`);
  }

  if (check.state === 'checking') {
    return set ? (
      <span className="check-note" data-state="checking">
        <span className="spinner" aria-hidden />
        Checking
      </span>
    ) : null;
  }
  if (check.state === 'clean') {
    return set ? (
      <span className="check-note" data-state="clean" title="Checked against what was asked for: nothing wrong found">
        <Icon name="check" size={12} strokeWidth={2.4} />
        Looks right
      </span>
    ) : null;
  }
  if (check.state === 'unchecked') {
    return (
      <span className="check-note" data-state="unchecked" title={check.why ? WHY[check.why] : undefined}>
        Not checked
      </span>
    );
  }
  return (
    <div className="check-note" data-state="flawed" role="note">
      <Icon name="alert" size={13} />
      <span className="check-flaw">{sentence(check.flaw ?? 'Something does not match what was asked for')}</span>
      {check.fixedBy ? (
        <Link href={`/creations/${check.fixedBy}`} className="check-fix">
          See the fix
        </Link>
      ) : check.canFix ? (
        <button type="button" className="check-fix" disabled={busy || fixing} onClick={onFix ?? fixHere}>
          {fixing ? 'Fixing…' : 'Fix it'}
        </button>
      ) : null}
      {error && <span className="check-error">{error}</span>}
    </div>
  );
}
