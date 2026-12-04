// Renders run after the request returns; the page polls for the result. Each job is handed to
// Next's after(), so a host that stops a function once its response is sent (Vercel) keeps it
// running until the job is done, up to the function's max duration. On a long-running server
// (Railway) the process is alive anyway. Renders that never finish are marked failed by
// sweepStaleRenders (see startup.ts).

import { after } from 'next/server';

const g = globalThis as unknown as { __dreamJobs?: Set<Promise<void>> };

function jobs(): Set<Promise<void>> {
  g.__dreamJobs ??= new Set();
  return g.__dreamJobs;
}

export function startJob(name: string, fn: () => Promise<void>): void {
  const p: Promise<void> = Promise.resolve()
    .then(fn)
    .catch((err) => {
      console.error(`[job ${name}]`, err);
    })
    .finally(() => {
      jobs().delete(p);
    });
  jobs().add(p);
  try {
    after(p);
  } catch {
    // Outside a request (tests, scripts) there is no after(); the process outlives the job.
  }
}

/** For tests and scripts: wait until no job is running. */
export async function waitForJobs(): Promise<void> {
  while (jobs().size > 0) await Promise.allSettled([...jobs()]);
}
