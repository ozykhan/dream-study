import { randomUUID } from 'node:crypto';
import { Effect } from 'effect';
import { Db, query } from './db';
import { llmCalls } from './db/schema';
import { chatCostUsd } from '@dream-study/contract/models';
import { Singular, type ChatArgs, type ChatResult } from './singular';
import { annotate } from './tracing';

export type RecordedChat = ChatResult & { costUsd: number };

/** A chat call through Singular, logged in llm_calls with its cost so the daily cap counts it. */
export const recordedChat = Effect.fn('recordedChat')(function* (purpose: string, args: ChatArgs, creationId?: string) {
  const singular = yield* Singular;
  yield* annotate({ 'llm.purpose': purpose, 'creation.id': creationId });
  // Open the database first: a call that can't be recorded must not be made.
  yield* Db.use((db) => db.driver);
  const result = yield* singular.chat(args).pipe(
    Effect.tapError(() =>
      query((db) => db.insert(llmCalls).values({ id: randomUUID(), purpose, model: args.model, ok: false, creationId: creationId ?? null })).pipe(Effect.ignore),
    ),
  );
  const costUsd = chatCostUsd(args.model, result.promptTokens, result.completionTokens);
  yield* annotate({ 'gen_ai.usage.cost': costUsd });
  yield* query((db) =>
    db.insert(llmCalls).values({
      id: randomUUID(),
      purpose,
      model: args.model,
      ok: true,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      costUsd,
      ms: result.ms,
      creationId: creationId ?? null,
    }),
  );
  return { ...result, costUsd } satisfies RecordedChat;
});
