import { NextResponse, type NextRequest } from 'next/server';
import { ACCESS_COOKIE, VISITOR_COOKIE } from '@dream-study/contract/cookies';

// Runs before every page. Two jobs:
// 1. A browser without the access cookie goes to the unlock screen, with the page it asked for
//    kept in ?next. This only looks for the cookie; whether its code is still good is the
//    backend's call ((app)/layout.tsx asks it, and it refuses every page's data without one).
// 2. Every browser gets a random visitor id on its first page view, so creations and albums
//    belong to it without accounts. The page rendering this request sees the id too, and passes
//    it on to the backend. Calls to /api/* skip this: the backend gives out the id itself.

const UNLOCK = '/unlock';

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (pathname !== UNLOCK && !request.cookies.get(ACCESS_COOKIE)?.value) {
    const to = new URL(UNLOCK, request.url);
    const back = pathname + search;
    if (back !== '/') to.searchParams.set('next', back);
    return NextResponse.redirect(to);
  }

  if (request.cookies.get(VISITOR_COOKIE)?.value) return NextResponse.next();
  const id = crypto.randomUUID();
  const headers = new Headers(request.headers);
  const existing = headers.get('cookie');
  headers.set('cookie', existing ? `${existing}; ${VISITOR_COOKIE}=${id}` : `${VISITOR_COOKIE}=${id}`);
  const response = NextResponse.next({ request: { headers } });
  response.cookies.set(VISITOR_COOKIE, id, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60 * 24 * 365,
  });
  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|styles/|evals/|api/).*)'],
};
