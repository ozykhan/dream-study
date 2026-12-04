import { randomUUID } from 'node:crypto';
import { getDb } from './db';
import { llmCalls } from './db/schema';
import { chatCostUsd } from './models';
import { chat, type ChatMessage, type ChatResult } from './singular';

export type RecordedChat = ChatResult & { costUsd: number };

/** A chat call through Singular, logged in llm_calls with its cost so the daily cap counts it. */
export async function recordedChat(
  purpose: string,
  args: { model: string; messages: ChatMessage[]; maxTokens?: number; temperature?: number; timeoutMs?: number },
  creationId?: string,
): Promise<RecordedChat> {
  const db = await getDb();
  try {
    const result = await chat(args);
    const costUsd = chatCostUsd(args.model, result.promptTokens, result.completionTokens);
    await db.insert(llmCalls).values({
      id: randomUUID(),
      purpose,
      model: args.model,
      ok: true,
      promptTokens: result.promptTokens,
      completionTokens: result.completionTokens,
      costUsd,
      ms: result.ms,
      creationId: creationId ?? null,
    });
    return { ...result, costUsd };
  } catch (err) {
    await db
      .insert(llmCalls)
      .values({ id: randomUUID(), purpose, model: args.model, ok: false, creationId: creationId ?? null })
      .catch(() => {});
    throw err;
  }
}
