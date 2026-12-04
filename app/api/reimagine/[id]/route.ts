import { Effect } from 'effect';
import { refuse } from '@/lib/errors';
import { json, visitorRoute } from '@/lib/http';
import { getReimagining } from '@/lib/queries';
import { sweepStaleRendersSometimes } from '@/lib/startup';

export const GET = visitorRoute<{ id: string }>((_req, visitor, { id }) =>
  Effect.gen(function* () {
    yield* sweepStaleRendersSometimes();
    const r = yield* getReimagining(id, visitor.id);
    if (!r) return yield* refuse(404, 'not_found', 'No such reimagining.');
    return json({ reimagining: r });
  }),
);
