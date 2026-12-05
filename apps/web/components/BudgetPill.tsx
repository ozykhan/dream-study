'use client';

import { useEffect, useState } from 'react';

type ProviderBudget = { spentUsd: number; capUsd: number; leftUsd: number; totalSpentUsd: number; totalCapUsd: number };
/** fal's budget (every image) at the top level; `messages` is Singular's (chat calls), missing from older backends. */
type Budget = ProviderBudget & { resetsAt: string; photos: ProviderBudget | null; messages?: ProviderBudget };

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

/** What is left to spend today, on fal (every image) and Singular (the chat model), as lines for the profile menu. */
export function BudgetLines() {
  const b = useBudget();
  if (!b) return null;
  return (
    <div className="menu-budget">
      <span title={`Images and photo edits on fal, across everyone. Today: ${usd(b.spentUsd)} of ${usd(b.capUsd)} (resets 00:00 UTC). In total: ${usd(b.totalSpentUsd)} of ${usd(b.totalCapUsd)}.`}>
        Images left today <strong>{usd(b.leftUsd)}</strong>
      </span>
      {b.messages && (
        <span title={`The chat model on Singular, across everyone. Today: ${usd(b.messages.spentUsd)} of ${usd(b.messages.capUsd)}. In total: ${usd(b.messages.totalSpentUsd)} of ${usd(b.messages.totalCapUsd)}.`}>
          Chat left today <strong>{usd(b.messages.leftUsd)}</strong>
        </span>
      )}
    </div>
  );
}

/** The chip in the top bar: what is left today for images on fal, across everyone. */
export function HeaderBudget() {
  const b = useBudget();
  if (!b) return null;
  return (
    <span
      className="budget-chip"
      title={`Images and photo edits on fal, across everyone. Today: ${usd(b.spentUsd)} of ${usd(b.capUsd)} (resets 00:00 UTC). In total: ${usd(b.totalSpentUsd)} of ${usd(b.totalCapUsd)}.`}
    >
      <strong>{usd(b.leftUsd)}</strong> left today
    </span>
  );
}

export function refreshBudget() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(BUDGET_EVENT));
}
