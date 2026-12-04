import { sql } from 'drizzle-orm';
import { Duration, Effect } from 'effect';
import { HttpEffect, HttpServerResponse } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';
import { ACCESS_COOKIE, Api } from '@dream-study/contract/api';
import { accessToken, clientIp, codeIsValid, cookieOptions } from '../access';
import { photosEnabled } from '../actions';
import { budget } from '../budget';
import { AppConfig } from '../config';
import { query } from '../db';
import { refuse } from '../errors';
import { appHandlers } from './answer';
import { hasAccess } from './visitor';

// Ten wrong codes per IP per ten minutes, kept in memory (one instance). A right code doesn't
// count: the unlock screen is the way in, and visitors may share an IP.
const misses = new Map<string, number[]>();

function tooMany(ip: string): boolean {
  const now = Date.now();
  const recent = (misses.get(ip) ?? []).filter((t) => now - t < 600_000);
  misses.set(ip, recent);
  return recent.length >= 10;
}

function missed(ip: string): void {
  misses.set(ip, [...(misses.get(ip) ?? []), Date.now()]);
}

/** Sets or clears the access cookie on the answer. */
const withAccessCookie = (token: string | null) =>
  HttpEffect.appendPreResponseHandler((_req, response) =>
    (token
      ? HttpServerResponse.setCookie(response, ACCESS_COOKIE, token, cookieOptions(Duration.days(30)))
      : HttpServerResponse.expireCookie(response, ACCESS_COOKIE, { path: '/' })
    ).pipe(Effect.orElseSucceed(() => response)),
  );

export const SessionHandlers = HttpApiBuilder.group(Api, 'session', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('session', ({ request }) => orDie(hasAccess(request).pipe(Effect.map((unlocked) => ({ unlocked })))))
      .handle('settings', () =>
        orDie(Effect.all([AppConfig, photosEnabled])).pipe(
          Effect.map(([c, photos]) => ({
            photos,
            dailyCapUsd: c.dailyCapUsd,
            totalCapUsd: c.totalCapUsd,
            falDailyCapUsd: c.falDailyCapUsd,
            falTotalCapUsd: c.falTotalCapUsd,
            hourlyImageLimit: c.hourlyImageLimit,
            routerModel: c.routerModel,
            repoUrl: c.repoUrl,
          })),
        ),
      )
      .handle('budget', ({ request }) => orDie(Effect.all([budget(), hasAccess(request)])).pipe(Effect.map(([b, unlocked]) => ({ ...b, unlocked }))))
      .handle('unlock', ({ request, payload }) =>
        answer(
          Effect.gen(function* () {
            const ip = clientIp(request.headers) ?? 'unknown';
            if (tooMany(ip)) return yield* refuse(429, 'rate_limited', 'Too many tries. Wait ten minutes.');
            if (!(yield* codeIsValid(payload.code))) {
              missed(ip);
              return yield* refuse(401, 'wrong_code', "That code didn't work.");
            }
            yield* withAccessCookie(accessToken(payload.code));
            return { ok: true };
          }),
        ),
      )
      .handle('lock', () => withAccessCookie(null).pipe(Effect.as({ ok: true })))
      .handle('health', () =>
        orDie(
          query((db) => db.execute(sql`select 1`)).pipe(
            Effect.as({ ok: true }),
            Effect.orElseSucceed(() => HttpServerResponse.jsonUnsafe({ ok: false }, { status: 503 })),
          ),
        ),
      ),
  ),
);

