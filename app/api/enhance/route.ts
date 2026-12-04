import type { NextRequest } from 'next/server';
import { budget } from '@/lib/budget';
import { enhancePrompt } from '@/lib/enhance';
import { fail, hasAccess, json, LOCKED_MESSAGE, readJson } from '@/lib/http';
import { blockedMessage, checkPromptRules } from '@/lib/safety';
import { EnhanceBody, firstIssue } from '@/lib/schemas';
import { SingularError } from '@/lib/singular';

export async function POST(req: NextRequest) {
  if (!hasAccess(req)) return fail(403, 'locked', LOCKED_MESSAGE);
  const body = EnhanceBody.safeParse(await readJson(req));
  if (!body.success) return fail(400, 'invalid', firstIssue(body.error));
  const rules = checkPromptRules(body.data.prompt);
  if (rules.blocked) return fail(422, 'blocked', blockedMessage(rules.reason));
  if ((await budget()).leftUsd < 0.01) return fail(429, 'budget', "Today's budget is used up. It resets at 00:00 UTC.");
  try {
    const out = await enhancePrompt(body.data.prompt);
    return json({ prompt: out.prompt });
  } catch (err) {
    const message = err instanceof SingularError ? err.message : 'Enhance is not available right now.';
    return fail(502, 'enhance_failed', message);
  }
}
