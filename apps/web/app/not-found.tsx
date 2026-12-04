import Link from 'next/link';

/** A URL no page answers. It stands alone, like the unlock screen; pages in the app use (app)/not-found.tsx. */
export default function NotFound() {
  return (
    <main className="gate">
      <section className="gate-card" aria-labelledby="gate-title">
        <h1 id="gate-title" className="gate-brand">
          Dream Study
        </h1>
        <p className="gate-lede">There is no page at this address.</p>
        <Link className="gate-btn" href="/">
          Back to Create
        </Link>
      </section>
    </main>
  );
}
