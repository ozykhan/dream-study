// Renders run after the request returns; the page polls for the result. Each job is a fiber in
// the app runtime's FiberSet, and its promise is handed to Next's after(), so a host that stops a
// function once its response is sent (Vercel) keeps it running until the job is done, up to the
// function's max duration. On a long-running server (Railway) the process is alive anyway.
// Renders that never finish are marked failed by sweepStaleRenders (see startup.ts).

import { after } from 'next/server';
import { Cause, Context, Effect, Fiber, FiberSet, Layer } from 'effect';

/** Hands the job's end to Next's after(). Outside a request (tests, scripts) there is no after(), and the process outlives the job anyway. */
function keepAliveFor(fiber: Fiber.Fiber<void, never>): void {
  try {
    after(new Promise<void>((resolve) => fiber.addObserver(() => resolve())));
  } catch {
    // no request scope
  }
}

export class Jobs extends Context.Service<
  Jobs,
  {
    /** Starts `job` in the background with the caller's services. Its failures are logged, never thrown at the caller. */
    start<R>(name: string, job: Effect.Effect<void, unknown, R>): Effect.Effect<void, never, R>;
    /** For tests and scripts: waits until no job is running. */
    readonly idle: Effect.Effect<void>;
  }
>()('dream-study/Jobs') {
  static readonly layer = Layer.effect(
    Jobs,
    Effect.gen(function* () {
      const set = yield* FiberSet.make<void>();

      const start = <R>(name: string, job: Effect.Effect<void, unknown, R>) =>
        Effect.gen(function* () {
          const fiber = yield* FiberSet.run(
            set,
            job.pipe(
              Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(`job ${name} failed`, cause))),
            ),
          );
          yield* Effect.sync(() => keepAliveFor(fiber));
        });

      return Jobs.of({ start, idle: FiberSet.awaitEmpty(set) });
    }),
  );
}
