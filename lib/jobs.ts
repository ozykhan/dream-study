// Renders run in the server process after the request returns; the page polls for the result.
// One Railway instance runs the app, so an in-process queue is enough. Work that was running
// when the process stopped is marked failed on the next start (see instrumentation.ts).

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
}

/** For tests and scripts: wait until no job is running. */
export async function waitForJobs(): Promise<void> {
  while (jobs().size > 0) await Promise.allSettled([...jobs()]);
}
