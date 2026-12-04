// The app's services in one Layer, and the ManagedRuntime that runs Effect programs from Next.js
// route handlers, server components, instrumentation, tests and scripts. Route handlers, pages
// and instrumentation can load this module from different bundles, so the runtime lives on
// globalThis to stay one per process (and with it the database connection and running jobs).

import { ConfigProvider, Effect, Layer, ManagedRuntime } from 'effect';
import { liveEnv } from './config';
import { Db } from './db';
import { Fal } from './fal';
import { Jobs } from './jobs';
import { Singular } from './singular';

export const AppLayer = Layer.mergeAll(Db.layer, Singular.layer, Fal.layer, Jobs.layer).pipe(Layer.provideMerge(ConfigProvider.layer(liveEnv)));

export type AppServices = Layer.Success<typeof AppLayer>;
type AppRuntime = ManagedRuntime.ManagedRuntime<AppServices, Layer.Error<typeof AppLayer>>;

const g = globalThis as unknown as { __dreamRuntime?: AppRuntime };

export function appRuntime(): AppRuntime {
  g.__dreamRuntime ??= ManagedRuntime.make(AppLayer);
  return g.__dreamRuntime;
}

/** Runs an app effect to a promise: the bridge from Next.js (and tests) into Effect. */
export function runApp<A, E>(effect: Effect.Effect<A, E, AppServices>): Promise<A> {
  return appRuntime().runPromise(effect);
}

/** Closes the database and stops running jobs. The next runApp starts a fresh runtime (tests use this). */
export async function disposeApp(): Promise<void> {
  const current = g.__dreamRuntime;
  g.__dreamRuntime = undefined;
  if (current) await current.dispose();
}

/** For tests and scripts: waits until no background job is running. */
export const waitForJobs = (): Promise<void> => runApp(Jobs.use((jobs) => jobs.idle));
