import { Effect } from 'effect';
import { budget } from '@/lib/budget';
import { hasAccess, json, route } from '@/lib/http';

export const GET = route((req) =>
  Effect.gen(function* () {
    const [b, unlocked] = yield* Effect.all([budget(), hasAccess(req)]);
    return json({ ...b, unlocked });
  }),
);
