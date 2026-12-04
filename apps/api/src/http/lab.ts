import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Api } from '@dream-study/contract/api';
import { createLabRun } from '../actions';
import { refuse } from '../errors';
import { getLabRun, listLabRuns } from '../queries';
import { sweepStaleRendersSometimes } from '../startup';
import { appHandlers } from './answer';
import { knownVisitorId, whoAsking } from './visitor';

export const LabHandlers = HttpApiBuilder.group(Api, 'lab', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('list', () =>
        knownVisitorId.pipe(
          Effect.flatMap(listLabRuns),
          Effect.map((runs) => ({ runs })),
          orDie,
        ),
      )
      .handle('get', ({ params }) =>
        answer(
          Effect.gen(function* () {
            yield* sweepStaleRendersSometimes();
            const run = yield* getLabRun(params.id, yield* knownVisitorId);
            if (!run) return yield* refuse(404, 'not_found', 'No such Lab run.');
            return { run };
          }),
        ),
      )
      .handle('create', ({ payload }) =>
        answer(
          Effect.gen(function* () {
            const who = yield* whoAsking;
            const id = yield* createLabRun(payload, who);
            return { id, run: yield* getLabRun(id, who.visitorId) };
          }),
        ),
      ),
  ),
);
