// Runs a script as an Effect program on Node. Loads .env first, provides the Singular and fal
// clients, prints a failure as one line and exits 1. A script that finished and wrote its report
// with some items failed ends with SomeFailed, which exits 2 without printing anything more.

import { NodeRuntime } from '@effect/platform-node';
import { Cause, ConfigProvider, Effect, Layer, Runtime, Schema } from 'effect';
import { liveEnv } from '../lib/config';
import { Fal } from '../lib/fal';
import { Singular } from '../lib/singular';
import { isSet, loadEnv } from './env';

export const ScriptLayer = Layer.mergeAll(Singular.layer, Fal.layer).pipe(Layer.provideMerge(ConfigProvider.layer(liveEnv)));
export type ScriptServices = Layer.Success<typeof ScriptLayer>;

/** The script stopped with a message for the console (exit code 1). */
export class ScriptError extends Schema.TaggedError<ScriptError>()('ScriptError', { message: Schema.String }) {}

/** The script finished and wrote what it had, but some items failed (exit code 2). */
export class SomeFailed extends Schema.TaggedError<SomeFailed>()('SomeFailed', {}) {
  readonly [Runtime.errorExitCode] = 2;
}

/** Fails with ScriptError unless the variable is set, without reading its value out. */
export const requireSet = (name: string, why = '') =>
  Effect.suspend(() => (isSet(name) ? Effect.void : Effect.fail(new ScriptError({ message: `${name} is not set in .env${why}` }))));

const messageOf = (err: unknown) => String((err as Error)?.message ?? err);

export function runScript<E>(program: Effect.Effect<void, E, ScriptServices>): void {
  loadEnv();
  NodeRuntime.runMain(
    program.pipe(
      Effect.tapCause((cause) => {
        if (Cause.hasInterruptsOnly(cause)) return Effect.void;
        const err = Cause.squash(cause);
        return err instanceof SomeFailed ? Effect.void : Effect.sync(() => console.error(messageOf(err)));
      }),
      Effect.provide(ScriptLayer),
    ),
    { disableErrorReporting: true },
  );
}
