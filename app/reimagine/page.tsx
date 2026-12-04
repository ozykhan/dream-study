import { Effect } from 'effect';
import type { Metadata } from 'next';
import { ReimagineCard, ReimagineForm } from '@/components/Reimagine';
import { photosEnabled } from '@/lib/actions';
import { listReimaginings } from '@/lib/queries';
import { getSession } from '@/lib/session';
import { runApp } from '@/lib/runtime';

export const metadata: Metadata = { title: 'Reimagine' };

export default async function ReimaginePage() {
  const { visitorId, unlocked } = await getSession();
  const [items, photos] = await runApp(Effect.all([listReimaginings(visitorId), photosEnabled]));
  const mine = items.filter((r) => r.mine);
  const showcase = items.filter((r) => !r.mine);
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Reimagine</h1>
          <p>
            Old creations, made again with today&apos;s models. Drag across each image to compare. The first three were made in the Dream app on
            2026-12-04, and each card says how its new version was made.
          </p>
        </div>
      </div>
      <div style={{ display: 'grid', gap: 18 }}>
        <ReimagineForm unlocked={unlocked} photos={photos} />
        {mine.length > 0 && (
          <section className="section" aria-label="Yours">
            <h2>Yours</h2>
            {mine.map((r) => (
              <ReimagineCard key={r.id} r={r} />
            ))}
          </section>
        )}
        <section className="section" aria-label="From the Dream app">
          <h2>From the Dream app</h2>
          {showcase.map((r) => (
            <ReimagineCard key={r.id} r={r} />
          ))}
        </section>
      </div>
    </>
  );
}
