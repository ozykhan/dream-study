// Who is asking, for handlers: the visitor the Visitor middleware found, and their IP.

import { Effect } from 'effect';
import { HttpServerRequest } from 'effect/http';
import { ACCESS_COOKIE, CurrentVisitor } from '@dream-study/contract/api';
import { clientIp, tokenIsValid } from '../access';
import type { Who } from '../actions';

/** The visitor and their IP, for the spend limits. */
export const whoAsking = Effect.gen(function* () {
  const visitor = yield* CurrentVisitor;
  const request = yield* HttpServerRequest.HttpServerRequest;
  return { visitorId: visitor.id, ip: clientIp(request.headers) } satisfies Who;
});

/** The visitor's id, or null for a browser seen for the first time (it owns nothing yet). */
export const knownVisitorId = CurrentVisitor.use((v) => Effect.succeed(v.isNew ? null : v.id));

/** Whether the request carries a valid access cookie. */
export const hasAccess = (request: HttpServerRequest.HttpServerRequest) => tokenIsValid(request.cookies[ACCESS_COOKIE]);

/** A `?limit=` between 1 and 100, or the fallback when it is missing or not a number. */
export const limitOf = (raw: string | undefined, fallback: number) => Math.min(100, Math.max(1, Number(raw ?? fallback) || fallback));
