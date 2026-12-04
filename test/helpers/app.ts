import { NextRequest } from 'next/server';
import { accessToken } from '@/lib/access';
import { Db } from '@/lib/db';
import { disposeApp, runApp, waitForJobs } from '@/lib/runtime';
import { startMockFal, TEST_FAL_KEY, type MockFal } from './mock-fal';
import { startMockSingular, TEST_KEY, type MockSingular } from './mock-singular';

export const CODE = 'open-sesame';
export const VISITOR = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';

/** The test database's Drizzle client, for setting up and checking rows. */
export const getDb = () => runApp(Db.use((db) => db.client));

export const unlocked = (visitor = VISITOR) => ({ ds_vid: visitor, ds_access: accessToken(CODE) });
export const locked = (visitor = VISITOR) => ({ ds_vid: visitor });

/** A fresh in-memory database, a mock Singular and a mock fal for one test file. */
export async function setupApp(env: Record<string, string> = {}): Promise<{ mock: MockSingular; fal: MockFal; close: () => Promise<void> }> {
  const mock = await startMockSingular();
  const fal = await startMockFal();
  Object.assign(process.env, {
    SINGULAR_BASE_URL: mock.url,
    SINGULAR_API_KEY: TEST_KEY,
    FAL_QUEUE_URL: fal.url,
    FAL_KEY: TEST_FAL_KEY,
    FAL_DAILY_SPEND_CAP_USD: '1',
    FAL_TOTAL_SPEND_CAP_USD: '3',
    ACCESS_CODES: `${CODE},second-code`,
    PGLITE_DIR: 'memory://',
    DAILY_SPEND_CAP_USD: '2',
    HOURLY_IMAGE_LIMIT: '30',
    MAX_IN_FLIGHT: '6',
    ...env,
  });
  delete process.env.DATABASE_URL;
  await disposeApp();
  await getDb();
  return {
    mock,
    fal,
    close: async () => {
      await waitForJobs();
      await disposeApp();
      await mock.close();
      await fal.close();
    },
  };
}

type Init = { method?: string; body?: unknown; cookies?: Record<string, string>; form?: FormData; headers?: Record<string, string> };

export function request(path: string, init: Init = {}): NextRequest {
  const headers = new Headers(init.headers);
  const cookie = Object.entries(init.cookies ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  if (cookie) headers.set('cookie', cookie);
  let body: BodyInit | undefined;
  if (init.form) body = init.form;
  else if (init.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.body);
  }
  return new NextRequest(new URL(path, 'http://localhost:3000'), { method: init.method ?? (body ? 'POST' : 'GET'), headers, body });
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response> | Response;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function call(handler: any, req: NextRequest, params: Record<string, string> = {}) {
  const res: Response = await (handler as Handler)(req, { params: Promise.resolve(params) });
  const text = res.headers.get('content-type')?.includes('json') ? await res.text() : '';
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, res };
}
