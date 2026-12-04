'use client';

import { useEffect, useState } from 'react';

type Budget = { spentUsd: number; capUsd: number; leftUsd: number; resetsAt: string; totalSpentUsd: number; totalCapUsd: number };

export const BUDGET_EVENT = 'budget:refresh';

/** Today's Singular spend against the cap. Pages fire BUDGET_EVENT after anything that spends. */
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
  return (
    <span
      className="pill"
      title={`Singular spend across everyone. Today: $${b.spentUsd.toFixed(2)} of $${b.capUsd.toFixed(2)} (resets 00:00 UTC). In total: $${b.totalSpentUsd.toFixed(2)} of $${b.totalCapUsd.toFixed(2)}.`}
    >
      Budget left <strong>${b.leftUsd.toFixed(2)}</strong>
    </span>
  );
}

export function refreshBudget() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(BUDGET_EVENT));
}
