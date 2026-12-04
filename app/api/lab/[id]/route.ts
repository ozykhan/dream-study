import { Effect } from 'effect';
import { refuse } from '@/lib/errors';
import { json, visitorRoute } from '@/lib/http';
import { getLabRun } from '@/lib/queries';
import { sweepStaleRendersSometimes } from '@/lib/startup';

export const GET = visitorRoute<{ id: string }>((_req, visitor, { id }) =>
  Effect.gen(function* () {
    yield* sweepStaleRendersSometimes();
    const run = yield* getLabRun(id, visitor.id);
    if (!run) return yield* refuse(404, 'not_found', 'No such Lab run.');
    return json({ run });
  }),
);
