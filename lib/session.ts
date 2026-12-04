import { cookies } from 'next/headers';
import { ACCESS_COOKIE, isVisitorId, tokenIsValid, VISITOR_COOKIE } from './access';
import { runApp } from './runtime';

/** For server components: who is looking, and can they create. Reading cookies makes the page dynamic. */
export async function getSession(): Promise<{ visitorId: string | null; unlocked: boolean }> {
  const jar = await cookies();
  const v = jar.get(VISITOR_COOKIE)?.value;
  return { visitorId: isVisitorId(v) ? v : null, unlocked: await runApp(tokenIsValid(jar.get(ACCESS_COOKIE)?.value)) };
}
