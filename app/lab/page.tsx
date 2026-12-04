import type { Metadata } from 'next';
import { LabForm, LabRunCard } from '@/components/Lab';
import { listLabRuns } from '@/lib/queries';
import { getSession } from '@/lib/session';
import { runApp } from '@/lib/runtime';

export const metadata: Metadata = { title: 'Lab' };

export default async function LabPage({ searchParams }: { searchParams: Promise<{ prompt?: string }> }) {
  const { prompt } = await searchParams;
  const { visitorId, unlocked } = await getSession();
  const runs = await runApp(listLabRuns(visitorId));
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Lab</h1>
          <p>
            One prompt on both models side by side, with time and cost, and what the router would have picked. Runs from the 2026-12-04
            comparison also show the image the Dream app made for the same prompt.
          </p>
        </div>
      </div>
      <div style={{ display: 'grid', gap: 18 }}>
        <LabForm unlocked={unlocked} initialPrompt={typeof prompt === 'string' ? prompt.slice(0, 1000) : ''} />
        <section className="section" aria-label="Earlier runs">
          <h2>Earlier runs</h2>
          {runs.map((r) => (
            <LabRunCard key={r.id} initial={r} />
          ))}
        </section>
      </div>
    </>
  );
}
