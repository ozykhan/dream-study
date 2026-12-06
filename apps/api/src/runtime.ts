// The app's services in one Layer. The server (server.ts) provides it to the routes; tests run
// Effects on it through one ManagedRuntime, and call the API on the same services (test/helpers).

import { ConfigProvider, Effect, Layer, ManagedRuntime } from 'effect';
import { liveEnv } from './config';
import { Db } from './db';
import { Fal } from './fal';
import { Jobs } from './jobs';
import { Mesh } from './mesh';
import { Search } from './search';
import { Singular } from './singular';
import { TracingLayer } from './tracing';

// TracingLayer sends spans out when an OTLP endpoint is set (tracing.ts); without one it does nothing.
export const AppLayer = Layer.mergeAll(Db.layer, Singular.layer, Fal.layer, Mesh.layer, Jobs.layer, Search.layer, TracingLayer).pipe(Layer.provideMerge(ConfigProvider.layer(liveEnv)));

export type AppServices = Layer.Success<typeof AppLayer>;
type AppRuntime = ManagedRuntime.ManagedRuntime<AppServices, Layer.Error<typeof AppLayer>>;

const g = globalThis as unknown as { __dreamRuntime?: AppRuntime };

export function appRuntime(): AppRuntime {
  g.__dreamRuntime ??= ManagedRuntime.make(AppLayer);
  return g.__dreamRuntime;
}

/** Runs an app effect to a promise (tests use this to set up and check rows). */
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
