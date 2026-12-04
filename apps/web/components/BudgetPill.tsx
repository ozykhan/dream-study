'use client';

import { useEffect, useState } from 'react';

type ProviderBudget = { spentUsd: number; capUsd: number; leftUsd: number; totalSpentUsd: number; totalCapUsd: number };
type Budget = ProviderBudget & { resetsAt: string; photos: ProviderBudget | null };

export const BUDGET_EVENT = 'budget:refresh';

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The budget, loaded once and again whenever a page fires BUDGET_EVENT after something that spends. */
export function useBudget(): Budget | null {
  const [b, setB] = useState<Budget | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/budget', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => alive && j && setB(j))
        .catch(() => {});
    load();
    window.addEventListener(BUDGET_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(BUDGET_EVENT, load);
    };
  }, []);
  return b;
}

/** What is left to spend today, on Singular and (for photo edits) fal, as lines for the profile menu. */
export function BudgetLines() {
  const b = useBudget();
  if (!b) return null;
  return (
    <div className="menu-budget">
      <span title={`Singular spend across everyone. Today: ${usd(b.spentUsd)} of ${usd(b.capUsd)} (resets 00:00 UTC). In total: ${usd(b.totalSpentUsd)} of ${usd(b.totalCapUsd)}.`}>
        Images left today <strong>{usd(b.leftUsd)}</strong>
      </span>
      {b.photos && (
        <span title={`Photo edits on fal. Today: ${usd(b.photos.spentUsd)} of ${usd(b.photos.capUsd)}. In total: ${usd(b.photos.totalSpentUsd)} of ${usd(b.photos.totalCapUsd)}.`}>
          Photo edits left today <strong>{usd(b.photos.leftUsd)}</strong>
        </span>
      )}
    </div>
  );
}

export function refreshBudget() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(BUDGET_EVENT));
}
