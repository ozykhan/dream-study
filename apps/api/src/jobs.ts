// Renders run after the request returns; the page polls for the result. Each job is a fiber in
// the app runtime's FiberSet, so it outlives the request that started it, and stopping the server
// interrupts it. Renders that never finish are marked failed by sweepStaleRenders (startup.ts).

import { Cause, Context, Effect, FiberSet, Layer } from 'effect';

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
        FiberSet.run(
          set,
          job.pipe(Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logError(`job ${name} failed`, cause)))),
        ).pipe(Effect.asVoid);

      return Jobs.of({ start, idle: FiberSet.awaitEmpty(set) });
    }),
  );
}
