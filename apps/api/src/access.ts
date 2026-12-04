import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Duration, Effect } from 'effect';
import type { Cookies } from 'effect/http';
import { AppConfig } from './config';

export { ACCESS_COOKIE, VISITOR_COOKIE } from '@dream-study/contract/api';

export function newVisitorId(): string {
  return randomUUID();
}

export function isVisitorId(v: string | undefined | null): v is string {
  return !!v && /^[0-9a-f-]{36}$/i.test(v);
}

/** The cookie holds an HMAC of the code, so removing a code from ACCESS_CODES revokes it. */
export function accessToken(code: string): string {
  return createHmac('sha256', code).update('dream-study access v1').digest('base64url');
}

const accessCodes = AppConfig.pipe(
  Effect.orDie,
  Effect.map((c) => c.accessCodes),
);

const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

/** Whether `code` is one of ACCESS_CODES, compared in constant time. */
export const codeIsValid = (code: string) =>
  accessCodes.pipe(Effect.map((codes) => codes.some((c) => sameBytes(Buffer.from(c), Buffer.from(code.trim())))));

/** Whether a cookie token was made from a code that is still in ACCESS_CODES. */
export const tokenIsValid = (token: string | undefined | null) =>
  accessCodes.pipe(Effect.map((codes) => !!token && codes.some((c) => sameBytes(Buffer.from(accessToken(c)), Buffer.from(token)))));

/** HttpOnly, for the whole site, and Secure in production. */
export const cookieOptions = (maxAge: Duration.Duration = Duration.days(365)): NonNullable<Cookies.Cookie['options']> => ({
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge,
});

/** The visitor's IP as the host's proxy reports it (Railway and Vercel both set x-forwarded-for). */
export function clientIp(headers: Readonly<Record<string, string | undefined>>): string | null {
  const fwd = headers['x-forwarded-for'];
  if (fwd) return fwd.split(',')[0].trim() || null;
  return headers['x-real-ip'] ?? null;
}
