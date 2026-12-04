'use client';

import { useEffect, useState } from 'react';

type ProviderBudget = { spentUsd: number; capUsd: number; leftUsd: number; totalSpentUsd: number; totalCapUsd: number };
type Budget = ProviderBudget & { resetsAt: string; photos: ProviderBudget | null };

export const BUDGET_EVENT = 'budget:refresh';

const usd = (n: number) => `$${n.toFixed(2)}`;

/** What is left to spend today, on Singular and (for photo edits) fal. Pages fire BUDGET_EVENT after anything that spends. */
export function BudgetPill() {
  const [b, setB] = useState<Budget | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      fetch('/api/budget', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => alive && j && setB(j))
        .catch(() => {});
    load();
    const t = setInterval(load, 30_000);
    window.addEventListener(BUDGET_EVENT, load);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener(BUDGET_EVENT, load);
    };
  }, []);
  if (!b) return null;
  const title = [
    `Singular spend across everyone. Today: ${usd(b.spentUsd)} of ${usd(b.capUsd)} (resets 00:00 UTC). In total: ${usd(b.totalSpentUsd)} of ${usd(b.totalCapUsd)}.`,
    b.photos ? `Photo edits on fal. Today: ${usd(b.photos.spentUsd)} of ${usd(b.photos.capUsd)}. In total: ${usd(b.photos.totalSpentUsd)} of ${usd(b.photos.totalCapUsd)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <span className="pill" title={title}>
      Budget left <strong>{usd(b.leftUsd)}</strong>
      {b.photos && (
        <span className="pill-extra">
          {' '}
          · photos <strong>{usd(b.photos.leftUsd)}</strong>
        </span>
      )}
    </span>
  );
}

export function refreshBudget() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(BUDGET_EVENT));
}
