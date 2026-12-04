import { Effect } from 'effect';
import { checkPrompt } from '@/lib/actions';
import { budget } from '@/lib/budget';
import { enhancePrompt } from '@/lib/enhance';
import { refuse } from '@/lib/errors';
import { json, readJson, requireAccess, route } from '@/lib/http';
import { decodeBody, EnhanceBody } from '@/lib/schemas';

export const POST = route((req) =>
  Effect.gen(function* () {
    yield* requireAccess(req);
    const body = yield* readJson(req).pipe(Effect.flatMap(decodeBody(EnhanceBody)));
    yield* checkPrompt(body.prompt);
    if ((yield* budget()).leftUsd < 0.01) return yield* refuse(429, 'budget', "Today's budget is used up. It resets at 00:00 UTC.");
    const out = yield* enhancePrompt(body.prompt).pipe(
      Effect.mapError((err) => refuse(502, 'enhance_failed', err._tag === 'SingularError' ? err.message : 'Enhance is not available right now.')),
    );
    return json({ prompt: out.prompt });
  }),
);
