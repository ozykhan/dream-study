import { Effect, Schema } from 'effect';
import { ACCESS_COOKIE, accessToken, clientIp, codeIsValid, cookieOptions } from '@/lib/access';
import { refuse } from '@/lib/errors';
import { json, readJson, route } from '@/lib/http';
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

const wrongCode = () => refuse(401, 'wrong_code', "That code didn't work.");

export const POST = route((req) =>
  Effect.gen(function* () {
    if (tooMany(clientIp(req.headers) ?? 'unknown')) return yield* refuse(429, 'rate_limited', 'Too many tries. Wait ten minutes.');
    const body = yield* readJson(req).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(UnlockBody)),
      Effect.mapError(wrongCode),
    );
    if (!(yield* codeIsValid(body.code))) return yield* wrongCode();
    const res = json({ ok: true });
    res.cookies.set(ACCESS_COOKIE, accessToken(body.code.trim()), cookieOptions(60 * 60 * 24 * 30));
    return res;
  }),
);

export const DELETE = route(() =>
  Effect.sync(() => {
    const res = json({ ok: true });
    res.cookies.set(ACCESS_COOKIE, '', { ...cookieOptions(0), maxAge: 0 });
    return res;
  }),
);
