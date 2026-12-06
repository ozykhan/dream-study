// Handlers fail with the app's own errors and need the app's services. `appHandlers` gives each
// API group the services once, when the API is built (HttpApi handlers can't ask for them per
// request), and turns failures into answers: a Refusal becomes the contract error for its status
// (which the API encodes as its JSON answer) and anything else is a defect, which the Errors
// middleware logs and answers with a 500.

import { Context, Effect, Predicate } from 'effect';
import { REFUSALS, type ApiError, type RefusalStatus } from '@dream-study/contract/errors';
import type { Refusal } from '../errors';
import type { AppServices } from '../runtime';

const isRefusal = (u: unknown): u is Refusal => Predicate.isTagged(u, 'Refusal');

/** The API error for a refusal, or null when the contract has none for its status. */
export function toApiError(r: Refusal): ApiError | null {
  const ApiErrorClass = REFUSALS[r.status as RefusalStatus];
  return ApiErrorClass ? new ApiErrorClass({ error: r.error, message: r.message }) : null;
}

/** Refusals become their API error; every other failure becomes a defect. */
export const refusalsOnly = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, ApiError, R> =>
  Effect.catch(effect, (e) => {
    const apiError = isRefusal(e) ? toApiError(e) : null;
    return apiError ? Effect.fail(apiError) : Effect.die(e);
  });

export const appHandlers = Effect.context<AppServices>().pipe(
  Effect.map((context) => {
    // The request's own context wins: it holds the request's span, so the handler's spans are its children.
    const withApp = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.updateContext(effect, (current: Context.Context<never>) => Context.merge(context, current) as Context.Context<R>);
    return {
      /** For endpoints that can refuse: Refusals become API errors. */
      answer: <A, E, R>(effect: Effect.Effect<A, E, R>) => withApp(refusalsOnly(effect)),
      /** For endpoints that never refuse: any failure is a defect (a 500). */
      orDie: <A, E, R>(effect: Effect.Effect<A, E, R>) => withApp(Effect.orDie(effect)),
    };
  }),
);
