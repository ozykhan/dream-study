'use client';

import { useEffect, useRef, useState } from 'react';
import type { CreationView } from '@dream-study/contract/views';

export const PENDING = new Set(['routing', 'running']);

export function isPending(c: { status: string } | null | undefined): boolean {
  return !!c && PENDING.has(c.status);
}

/** Polls a creation once a second until it is done, failed or blocked. */
export function usePolledCreation(initial: CreationView | null, onSettled?: (c: CreationView) => void) {
  const [creation, setCreation] = useState<CreationView | null>(initial);
  const offset = useRef(0);
  const settled = useRef(onSettled);
  settled.current = onSettled;

  useEffect(() => {
    setCreation(initial);
    if (initial) offset.current = Date.parse(initial.now) - Date.now();
  }, [initial]);

  const id = creation?.id;
  const pending = isPending(creation);
  useEffect(() => {
    if (!id || !pending) return;
    let alive = true;
    const tick = async () => {
      try {
        const r = await fetch(`/api/creations/${id}`, { cache: 'no-store' });
        if (!r.ok || !alive) return;
        const { creation: next } = (await r.json()) as { creation: CreationView };
        offset.current = Date.parse(next.now) - Date.now();
        setCreation(next);
        if (!isPending(next)) settled.current?.(next);
      } catch {
        /* try again next tick */
      }
    };
    const t = setInterval(tick, 1000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [id, pending]);

  return { creation, setCreation, serverOffset: offset };
}

/** Re-renders every 250 ms while active, for elapsed-time displays. */
export function useTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

export function elapsedMs(c: CreationView, now: number, offsetMs: number): number {
  const from = Date.parse(c.startedAt ?? c.createdAt);
  return Math.max(0, now + offsetMs - from);
}
