import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Api } from '@dream-study/contract/api';
import { checkPrompt, createReimagining, imagesOff, photosEnabled, spendFor } from '../actions';
import { checkLimits } from '../budget';
import { refuse } from '../errors';
import { getReimagining, listReimaginings } from '../queries';
import { sweepStaleRendersSometimes } from '../startup';
import { readUpload, storeUpload } from '../uploads';
import { appHandlers } from './answer';
import { knownVisitorId, whoAsking } from './visitor';

export const ReimagineHandlers = HttpApiBuilder.group(Api, 'reimagine', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('list', () =>
        knownVisitorId.pipe(
          Effect.flatMap(listReimaginings),
          Effect.map((reimaginings) => ({ reimaginings })),
          orDie,
        ),
      )
      .handle('get', ({ params }) =>
        answer(
          Effect.gen(function* () {
            yield* sweepStaleRendersSometimes();
            const r = yield* getReimagining(params.id, yield* knownVisitorId);
            if (!r) return yield* refuse(404, 'not_found', 'No such reimagining.');
            return { reimagining: r };
          }),
        ),
      )
      .handle('create', ({ payload }) =>
        answer(
          Effect.gen(function* () {
            const raw = yield* readUpload(payload.image);
            const prompt = (payload.prompt ?? '').trim();
            const note = (payload.note ?? '').trim().slice(0, 200) || null;
            if (!raw || raw.length === 0) return yield* refuse(400, 'invalid', 'Pick the old image to reimagine.');
            if (prompt.length < 3) return yield* refuse(400, 'invalid', 'Add the prompt you used for it, or describe it.');
            if (prompt.length > 1000) return yield* refuse(400, 'invalid', 'Keep the prompt under 1,000 characters.');
            yield* checkPrompt(prompt);
  
            // The old image itself goes to the edit model on fal.
            if (!(yield* photosEnabled)) return yield* imagesOff(true);
            const who = yield* whoAsking;
            yield* checkLimits({ ...who, spend: spendFor('auto', true), images: 1 });
  
            const stored = yield* storeUpload(raw, 'old image');
            const made = yield* createReimagining({ originalImageId: stored.imageId, prompt, note, aspect: stored.aspect }, who);
            return { id: made.id, reimagining: yield* getReimagining(made.id, who.visitorId) };
          }),
        ),
      ),
  ),
);
