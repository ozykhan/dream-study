import { NextResponse, type NextRequest } from 'next/server';
import { VISITOR_COOKIE as COOKIE } from '@dream-study/contract/cookies';

// Gives every browser a random visitor id on its first page view, so creations and albums
// belong to it without accounts. The page rendering this request sees the id too, and passes
// it on to the backend. Calls to /api/* skip this: the backend gives out the id itself.

export function proxy(request: NextRequest) {
  if (request.cookies.get(COOKIE)?.value) return NextResponse.next();
  const id = crypto.randomUUID();
  const headers = new Headers(request.headers);
  const existing = headers.get('cookie');
  headers.set('cookie', existing ? `${existing}; ${COOKIE}=${id}` : `${COOKIE}=${id}`);
  const response = NextResponse.next({ request: { headers } });
  response.cookies.set(COOKIE, id, {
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
