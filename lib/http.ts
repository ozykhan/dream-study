import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, cookieOptions, isVisitorId, newVisitorId, tokenIsValid, VISITOR_COOKIE } from './access';

export type Visitor = { id: string; isNew: boolean };

/** The visitor id from the cookie that proxy.ts sets, or a new one for clients without it. */
export function visitorOf(req: NextRequest): Visitor {
  const v = req.cookies.get(VISITOR_COOKIE)?.value;
  return isVisitorId(v) ? { id: v, isNew: false } : { id: newVisitorId(), isNew: true };
}

export function hasAccess(req: NextRequest): boolean {
  return tokenIsValid(req.cookies.get(ACCESS_COOKIE)?.value);
}

export function json(data: unknown, status = 200, visitor?: Visitor): NextResponse {
  const res = NextResponse.json(data, { status, headers: { 'cache-control': 'no-store' } });
  if (visitor?.isNew) res.cookies.set(VISITOR_COOKIE, visitor.id, cookieOptions());
  return res;
}

export function fail(status: number, error: string, message: string, visitor?: Visitor): NextResponse {
  return json({ error, message }, status, visitor);
}

export const LOCKED_MESSAGE = 'Creating images needs the access code. You can still browse everything.';

export async function readJson(req: NextRequest): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

export type Ctx<P extends Record<string, string>> = { params: Promise<P> };
