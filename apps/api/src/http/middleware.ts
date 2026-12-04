// The API's middleware, as the contract names it: who is asking (Visitor), whether they may spend
// (Access), and how failures become answers (Errors).

import { Cause, Effect, Layer, Predicate, Redacted } from 'effect';
import type { unhandled } from 'effect/Types';
import { HttpEffect, HttpServerRequest, HttpServerResponse, Multipart } from 'effect/http';
import { HttpApiError } from 'effect/http-api';
import { Access, CurrentVisitor, Errors, Visitor } from '@dream-study/contract/api';
import { BadRequest, Forbidden, PayloadTooLarge, SERVER_ERROR } from '@dream-study/contract/errors';
import { cookieOptions, isVisitorId, newVisitorId, tokenIsValid, VISITOR_COOKIE } from '../access';
import { firstIssue } from '../schemas';

export const LOCKED_MESSAGE = 'This browser is locked. Reload the page to enter the access code.';

/** Answers are per visitor, so nothing in between may keep them, unless the handler says otherwise (images do). */
const noStore = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(response.headers['cache-control'] ? response : HttpServerResponse.setHeader(response, 'cache-control', 'no-store')),
);

/** The visitor id from the cookie, or a new one whose cookie goes out with the answer, errors included. */
export const VisitorLayer = Layer.succeed(
  Visitor,
  Visitor.of((httpEffect) =>
    Effect.gen(function* () {
      yield* noStore;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const fromCookie = request.cookies[VISITOR_COOKIE];
      if (isVisitorId(fromCookie)) return yield* Effect.provideService(httpEffect, CurrentVisitor, { id: fromCookie, isNew: false });
      const id = newVisitorId();
      yield* HttpEffect.appendPreResponseHandler((_req, response) =>
        HttpServerResponse.setCookie(response, VISITOR_COOKIE, id, cookieOptions()).pipe(Effect.orElseSucceed(() => response)),
      );
      return yield* Effect.provideService(httpEffect, CurrentVisitor, { id, isNew: true });
    }),
  ),
);

/** Refuses with 403 unless the access cookie was made from a code that is still in ACCESS_CODES. Every group but Session and Images uses it. */
export const AccessLayer = Layer.succeed(
  Access,
  Access.of({
    cookie: Effect.fnUntraced(function* (httpEffect, { credential }) {
      if (!(yield* tokenIsValid(Redacted.value(credential)))) return yield* new Forbidden({ error: 'locked', message: LOCKED_MESSAGE });
      return yield* httpEffect;
    }),
  }),
);

const tooLarge = new PayloadTooLarge({ error: 'too_large', message: 'Keep the image under 8 MB.' });

/** A multipart body the parser gave up on: too big, or not a form at all. */
function multipartRefusal(defect: unknown) {
  if (!Multipart.isMultipartError(defect)) return null;
  const reason = defect.reason._tag;
  if (reason === 'FileTooLarge' || reason === 'BodyTooLarge' || reason === 'FieldTooLarge') return tooLarge;
  if (reason === 'Parse' || reason === 'TooManyParts') return new BadRequest({ error: 'invalid', message: 'Send the image and its fields as a form.' });
  return null;
}

/**
 * A body, path or query that fails its Schema becomes a 400 naming the first problem, in the
 * words of the Schema's own messages. A defect is logged and answered with a JSON 500, so the
 * page always gets a message to show.
 */
export const ErrorsLayer = Layer.succeed(
  Errors,
  Errors.of((httpEffect) =>
    httpEffect.pipe(
      Effect.catchCause((cause): Effect.Effect<HttpServerResponse.HttpServerResponse, BadRequest | PayloadTooLarge | unhandled> => {
        const failure = Cause.findErrorOption(cause);
        if (failure._tag === 'Some' && HttpApiError.HttpApiSchemaError.is(failure.value) && failure.value.kind !== 'Body' && failure.value.kind !== 'ResponseHeaders') {
          const inner = failure.value.cause;
          const message = Predicate.isTagged(inner, 'SchemaError') ? firstIssue(inner as Parameters<typeof firstIssue>[0]) : 'Invalid request.';
          return Effect.fail(new BadRequest({ error: 'invalid', message }));
        }
        if (Cause.hasDies(cause)) {
          const refusal = multipartRefusal(Cause.squash(cause));
          if (refusal) return Effect.fail(refusal);
          return Effect.logError('request failed', cause).pipe(Effect.as(HttpServerResponse.jsonUnsafe(SERVER_ERROR, { status: 500 })));
        }
        return Effect.failCause(cause);
      }),
    ),
  ),
);

export const MiddlewareLayer = Layer.mergeAll(VisitorLayer, AccessLayer, ErrorsLayer);
