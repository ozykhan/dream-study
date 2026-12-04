import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { config } from './config';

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

export function codeIsValid(code: string): boolean {
  const codes = config().accessCodes;
  const given = Buffer.from(code.trim());
  return codes.some((c) => {
    const want = Buffer.from(c);
    return want.length === given.length && timingSafeEqual(want, given);
  });
}

export function tokenIsValid(token: string | undefined | null): boolean {
  if (!token) return false;
  const given = Buffer.from(token);
  return config().accessCodes.some((c) => {
    const want = Buffer.from(accessToken(c));
    return want.length === given.length && timingSafeEqual(want, given);
  });
}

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
