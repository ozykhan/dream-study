import type { NextRequest } from 'next/server';
import { budget } from '@/lib/budget';
import { hasAccess, json } from '@/lib/http';

export async function GET(req: NextRequest) {
  return json({ ...(await budget()), unlocked: hasAccess(req) });
}
