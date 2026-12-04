// The backend's entry point: migrations and seed data on start (on the first query), then the
// API on API_PORT or PORT. Stopping the process (SIGTERM on a redeploy) interrupts running
// renders; the next start marks them failed (startup.ts).

import { createServer } from 'node:http';
import { NodeHttpServer, NodeRuntime } from '@effect/platform-node';
import { Effect, Layer } from 'effect';
import { HttpRouter } from 'effect/http';
import { ServerPort } from './config';
import { Routes } from './http/routes';
import { AppLayer } from './runtime';
import { startup } from './startup';

const Startup = Layer.effectDiscard(startup);

const Server = HttpRouter.serve(Routes, { disableLogger: true }).pipe(
  Layer.provide(Startup),
  Layer.provide(NodeHttpServer.layerConfig(createServer, { port: ServerPort })),
  Layer.provide(AppLayer),
);

NodeRuntime.runMain(Layer.launch(Server).pipe(Effect.tapCause((cause) => Effect.logError('server stopped', cause))));
