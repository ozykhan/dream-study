// The backend's entry point: migrations and seed data on start (on the first query), then the
// API on API_PORT or PORT, and the loop that polls the mesh for Darkroom images. Stopping the
// process (SIGTERM on a redeploy) interrupts running renders; the next start marks them failed
// (startup.ts). Darkroom images wait on the mesh instead, and the next start polls them again.

import { createServer } from 'node:http';
import { NodeHttpServer, NodeRuntime } from '@effect/platform-node';
import { Effect, Layer } from 'effect';
import { HttpRouter } from 'effect/http';
import { ServerPort } from './config';
import { darkroomLoop } from './darkroom';
import { Routes } from './http/routes';
import { AppLayer } from './runtime';
import { startup } from './startup';

const Startup = Layer.effectDiscard(startup);

/** Polls the mesh for Darkroom images while the server runs; stopping the server stops it. */
const DarkroomPolling = Layer.effectDiscard(Effect.forkScoped(darkroomLoop));

const Server = HttpRouter.serve(Routes, { disableLogger: true }).pipe(
  Layer.provide(Startup),
  Layer.provide(DarkroomPolling),
  Layer.provide(NodeHttpServer.layerConfig(createServer, { port: ServerPort })),
  Layer.provide(AppLayer),
);

NodeRuntime.runMain(Layer.launch(Server).pipe(Effect.tapCause((cause) => Effect.logError('server stopped', cause))));
