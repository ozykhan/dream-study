import type { NextRequest } from 'next/server';
import { ACCESS_COOKIE, accessToken, clientIp, codeIsValid, cookieOptions } from '@/lib/access';
import { fail, json, readJson } from '@/lib/http';
import { UnlockBody } from '@/lib/schemas';

// Ten tries per IP per ten minutes, kept in memory (one instance).
const attempts = new Map<string, number[]>();

function tooMany(ip: string): boolean {
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  attempts.set(ip, recent);
  return recent.length > 10;
}

export async function POST(req: NextRequest) {
  if (tooMany(clientIp(req.headers) ?? 'unknown')) return fail(429, 'rate_limited', 'Too many tries. Wait ten minutes.');
  const body = UnlockBody.safeParse(await readJson(req));
  if (!body.success || !codeIsValid(body.data.code)) return fail(401, 'wrong_code', "That code didn't work.");
  const res = json({ ok: true });
  res.cookies.set(ACCESS_COOKIE, accessToken(body.data.code.trim()), cookieOptions(60 * 60 * 24 * 30));
  return res;
}

export async function DELETE() {
  const res = json({ ok: true });
  res.cookies.set(ACCESS_COOKIE, '', { ...cookieOptions(0), maxAge: 0 });
  return res;
}
