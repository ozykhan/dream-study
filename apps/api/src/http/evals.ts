import { Effect } from 'effect';
import { HttpApiBuilder } from 'effect/http-api';
import { appHandlers } from './answer';
import { Api } from '@dream-study/contract/api';
import { readLatestReport } from '../evals';

export const EvalsHandlers = HttpApiBuilder.group(Api, 'evals', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers.handle('latest', () => readLatestReport().pipe(Effect.map((report) => ({ report })), orDie)),
  ),
);
