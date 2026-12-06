// Every route the backend serves: the HttpApi from the contract with its handlers and middleware,
// its OpenAPI description at /api/openapi.json, a reference page at /api/docs, and, for a browser
// that opens the backend's own URL, a redirect to the same page on the frontend.

import { Effect, Layer } from 'effect';
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http';
import { HttpApiBuilder, HttpApiScalar } from 'effect/http-api';
import { Api } from '@dream-study/contract/api';
import { liveEnv, WebUrl } from '../config';
import { AlbumsHandlers } from './albums';
import { BoardsHandlers } from './boards';
import { ChatHandlers } from './chat';
import { CreationsHandlers } from './creations';
import { DarkroomHandlers } from './darkroom';
import { EvalsHandlers } from './evals';
import { ImagesHandlers } from './images';
import { LabHandlers } from './lab';
import { MiddlewareLayer } from './middleware';
import { ReimagineHandlers } from './reimagine';
import { SessionHandlers } from './session';

const Handlers = Layer.mergeAll(SessionHandlers, CreationsHandlers, ChatHandlers, AlbumsHandlers, BoardsHandlers, LabHandlers, ReimagineHandlers, DarkroomHandlers, ImagesHandlers, EvalsHandlers);

const ApiRoutes = HttpApiBuilder.layer(Api, { openapiPath: '/api/openapi.json' }).pipe(Layer.provide(Handlers), Layer.provide(MiddlewareLayer));

const DocsRoute = HttpApiScalar.layer(Api, { path: '/api/docs' });

/**
 * Anything outside /api: a page someone opened on the backend's URL. It moved to the frontend, so
 * send them there. 307 keeps the method, and browsers don't keep it for good the way they keep a
 * 308, so a new WEB_URL takes effect at once. Unknown /api paths get a JSON 404, never a redirect,
 * so the frontend's forwarding can't loop.
 */
const toFrontend = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.url === '/api' || request.url.startsWith('/api/') || request.url.startsWith('/api?')) {
    return HttpServerResponse.jsonUnsafe({ error: 'not_found', message: 'No such endpoint. The list is at /api/docs.' }, { status: 404 });
  }
  const webUrl = yield* WebUrl.parse(liveEnv).pipe(Effect.orDie);
  return HttpServerResponse.redirect(webUrl + request.url, { status: 307 });
});

const FrontendRoutes = Layer.mergeAll(HttpRouter.add('*', '/', toFrontend), HttpRouter.add('*', '/*', toFrontend));

/** All routes. They need the app's services (AppLayer) and, for uploads, a file system (NodeServices). */
export const Routes = Layer.mergeAll(ApiRoutes, DocsRoute, FrontendRoutes);
