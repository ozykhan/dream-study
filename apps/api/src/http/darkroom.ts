import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { Api, CurrentVisitor } from '@dream-study/contract/api';
import { isAspect } from '@dream-study/contract/aspect';
import { AppConfig } from '../config';
import { cancelDarkroomImage, createDarkroomImage, darkroomOpen, listDarkroom } from '../darkroom';
import { getCreation } from '../queries';
import { creationView } from '../views';
import { appHandlers } from './answer';
import { knownVisitorId, whoAsking } from './visitor';

export const DarkroomHandlers = HttpApiBuilder.group(Api, 'darkroom', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers
      .handle('list', () =>
        Effect.gen(function* () {
          const visitorId = yield* knownVisitorId;
          const { meshTimeoutMs } = yield* AppConfig.pipe(Effect.orDie);
          return { open: yield* darkroomOpen, timeoutSeconds: Math.round(meshTimeoutMs / 1000), creations: yield* listDarkroom(visitorId) };
        }).pipe(orDie),
      )
      .handle('create', ({ payload }) =>
        answer(
          Effect.gen(function* () {
            const who = yield* whoAsking;
            // DarkroomBody only lets Darkroom's shapes through.
            const id = yield* createDarkroomImage({ prompt: payload.prompt, aspect: isAspect(payload.aspect) ? payload.aspect : '1:1' }, who);
            const c = yield* getCreation(id);
            return { id, creation: c ? yield* creationView(c, who.visitorId) : null };
          }),
        ),
      )
      .handle('cancel', ({ params }) =>
        answer(
          Effect.gen(function* () {
            const visitor = yield* CurrentVisitor;
            const c = yield* cancelDarkroomImage(params.id, visitor.id);
            return { creation: yield* creationView(c, visitor.id) };
          }),
        ),
      ),
  ),
);
