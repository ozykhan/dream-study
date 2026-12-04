import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Effect } from 'effect';
import { AppConfig } from './config';

export const VISITOR_COOKIE = 'ds_vid';
export const ACCESS_COOKIE = 'ds_access';
const YEAR = 60 * 60 * 24 * 365;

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

export const cookieOptions = (maxAge = YEAR) => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
  maxAge,
});

/** The visitor's IP as the host's proxy reports it (Railway and Vercel both set x-forwarded-for). */
export function clientIp(headers: Headers): string | null {
  const fwd = headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0].trim() || null;
  return headers.get('x-real-ip');
}
