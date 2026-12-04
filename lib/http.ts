// Route handlers are Effects. `route` and `visitorRoute` turn one into the async function Next.js
// calls: it runs on the app runtime, a Refusal becomes its JSON error answer, and any other
// failure is logged and answered with a 500.

import { NextResponse, type NextRequest } from 'next/server';
import { Cause, Effect, Predicate } from 'effect';
import { ACCESS_COOKIE, cookieOptions, isVisitorId, newVisitorId, tokenIsValid, VISITOR_COOKIE } from './access';
import { refuse, type Refusal } from './errors';
import { runApp, type AppServices } from './runtime';

export type Visitor = { id: string; isNew: boolean };

/** The visitor id from the cookie that proxy.ts sets, or a new one for clients without it. */
export function visitorOf(req: NextRequest): Visitor {
  const v = req.cookies.get(VISITOR_COOKIE)?.value;
  return isVisitorId(v) ? { id: v, isNew: false } : { id: newVisitorId(), isNew: true };
}

export const hasAccess = (req: NextRequest) => tokenIsValid(req.cookies.get(ACCESS_COOKIE)?.value);

export const LOCKED_MESSAGE = 'Creating images needs the access code. You can still browse everything.';

/** Refuses with 403 unless the request carries a valid access cookie. */
export const requireAccess = (req: NextRequest) =>
  hasAccess(req).pipe(Effect.flatMap((ok) => (ok ? Effect.void : Effect.fail(refuse(403, 'locked', LOCKED_MESSAGE)))));

export function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { 'cache-control': 'no-store' } });
}

export function fail(status: number, error: string, message: string): NextResponse {
  return json({ error, message }, status);
}

/** The JSON body, or null when there is none or it is not JSON. */
export const readJson = (req: NextRequest) => Effect.promise(() => req.json().catch((): unknown => null));

/** The multipart form, or a 400 with `message` when the body is not one. */
export const readForm = (req: NextRequest, message: string) => Effect.tryPromise({ try: () => req.formData(), catch: () => refuse(400, 'invalid', message) });

export type Ctx<P extends Record<string, string>> = { params: Promise<P> };

type Answer = Effect.Effect<Response, unknown, AppServices>;

/** Refusals become their JSON error; anything else is logged and becomes a 500. */
const answer = (effect: Answer): Effect.Effect<Response, never, AppServices> =>
  effect.pipe(
    Effect.catchCause((cause) => {
      const err = Cause.squash(cause);
      if (Predicate.isTagged(err, 'Refusal')) {
        const r = err as Refusal;
        return Effect.succeed(fail(r.status, r.error, r.message));
      }
      return Effect.logError('route failed', cause).pipe(Effect.as(fail(500, 'server_error', 'Something went wrong on the server.')));
    }),
  );

const paramsOf = <P extends Record<string, string>>(ctx: Ctx<P> | undefined) => Effect.promise(() => ctx?.params ?? Promise.resolve({} as P));

/** A Next.js route handler from an Effect. */
export function route<P extends Record<string, string> = Record<string, never>>(handler: (req: NextRequest, params: P) => Answer) {
  return (req: NextRequest, ctx: Ctx<P>): Promise<Response> => runApp(answer(paramsOf(ctx).pipe(Effect.flatMap((params) => handler(req, params)))));
}

/**
 * A route handler for pages that belong to a visitor. A visitor without the id cookie (a client
 * that skipped proxy.ts) gets a new id, and the cookie goes on every answer, errors included.
 */
export function visitorRoute<P extends Record<string, string> = Record<string, never>>(
  handler: (req: NextRequest, visitor: Visitor, params: P) => Effect.Effect<NextResponse, unknown, AppServices>,
) {
  return async (req: NextRequest, ctx: Ctx<P>): Promise<Response> => {
    const visitor = visitorOf(req);
    const res = await runApp(answer(paramsOf(ctx).pipe(Effect.flatMap((params) => handler(req, visitor, params)))));
    if (visitor.isNew && res instanceof NextResponse) res.cookies.set(VISITOR_COOKIE, visitor.id, cookieOptions());
    return res;
  };
}
