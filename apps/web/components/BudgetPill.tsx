'use client';

import { useEffect, useState } from 'react';

type ProviderBudget = { spentUsd: number; capUsd: number; leftUsd: number; totalSpentUsd: number; totalCapUsd: number };
/** fal's budget (every image) at the top level; `messages` is Singular's (chat calls), missing from older backends. */
type Budget = ProviderBudget & { resetsAt: string; photos: ProviderBudget | null; messages?: ProviderBudget };

export const BUDGET_EVENT = 'budget:refresh';

/**
 * The budget, loaded once and again whenever a page fires BUDGET_EVENT after something that spends.
 * No page shows it: the app keeps prices, costs and what is left to spend out of view.
 */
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

export function refreshBudget() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(BUDGET_EVENT));
}
