// Threads of the chat on Create: a thread is a `conversation` number on a visitor's chat rows.
// The chat handlers and the boards (which link a board to a thread) both use these.

import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from './db';
import { chatMessages } from './db/schema';

/** How long a thread's title can be: its first message, cut. */
export const TITLE_CHARS = 80;

/** The visitor's highest thread number, 1 before the first. */
export const lastConversation = (visitorId: string) =>
  query((db) =>
    db
      .select({ n: sql<number>`coalesce(max(${chatMessages.conversation}), 1)` })
      .from(chatMessages)
      .where(eq(chatMessages.visitorId, visitorId)),
  ).pipe(Effect.map(([row]) => Number(row?.n ?? 1)));

/**
 * The visitor's current thread: the one their latest row is in, so a message in an earlier thread
 * brings it back to the top, and "New thread" (a start row) moves to the new one. 1 before the first.
 */
export const currentConversation = (visitorId: string) =>
  query((db) =>
    db
      .select({ n: chatMessages.conversation })
      .from(chatMessages)
      .where(eq(chatMessages.visitorId, visitorId))
      .orderBy(desc(chatMessages.createdAt), desc(chatMessages.conversation))
      .limit(1),
  ).pipe(Effect.map(([row]) => Number(row?.n ?? 1)));

/** A thread the visitor named (as text), when it is one of theirs; their current thread otherwise. */
export const pickConversation = Effect.fn('pickConversation')(function* (visitorId: string, asked: string | null | undefined) {
  const n = Number(asked);
  if (asked && Number.isInteger(n) && n >= 1 && n <= (yield* lastConversation(visitorId))) return n;
  return yield* currentConversation(visitorId);
});

/** The messages of one conversation, oldest first, a user message before the reply to it. */
export const conversationRows = (visitorId: string, conversation: number) =>
  query((db) =>
    db
      .select()
      .from(chatMessages)
      .where(and(eq(chatMessages.visitorId, visitorId), eq(chatMessages.conversation, conversation), inArray(chatMessages.role, ['user', 'agent'])))
      .orderBy(asc(chatMessages.createdAt))
      .limit(400),
  ).pipe(Effect.map((rows) => rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.role === 'user' ? -1 : 1) - (b.role === 'user' ? -1 : 1))));

/**
 * A new thread, made current before its first message by a start row, and its number. While the
 * current thread is still empty it is the new one. An empty last thread (left for an earlier one)
 * is reused rather than numbered past.
 */
export const startThread = Effect.fn('startThread')(function* (visitorId: string) {
  const current = yield* currentConversation(visitorId);
  if ((yield* conversationRows(visitorId, current)).length === 0) return current;
  const last = yield* lastConversation(visitorId);
  const n = (yield* conversationRows(visitorId, last)).length > 0 ? last + 1 : last;
  yield* query((db) => db.insert(chatMessages).values({ id: randomUUID(), visitorId, conversation: n, role: 'start' }));
  return n;
});

/** Each thread's title: its first message, squashed and cut. Threads without one are left out. */
export const threadTitles = Effect.fn('threadTitles')(function* (visitorId: string, conversations: number[]) {
  if (conversations.length === 0) return new Map<number, string>();
  const firsts = yield* query((db) =>
    db
      .selectDistinctOn([chatMessages.conversation], { id: chatMessages.conversation, text: chatMessages.text })
      .from(chatMessages)
      .where(and(eq(chatMessages.visitorId, visitorId), eq(chatMessages.role, 'user'), inArray(chatMessages.conversation, conversations)))
      .orderBy(chatMessages.conversation, asc(chatMessages.createdAt)),
  );
  return new Map(firsts.map((f) => [f.id, f.text.replace(/\s+/g, ' ').trim().slice(0, TITLE_CHARS)]));
});
