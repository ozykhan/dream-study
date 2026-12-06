import { NodeServices } from '@effect/platform-node';
import { Layer } from 'effect';
import { HttpRouter, HttpServer } from 'effect/http';
import { accessToken } from '../../src/access';
import { Db } from '../../src/db';
import { Routes } from '../../src/http/routes';
import { AppLayer, appRuntime, disposeApp as disposeRuntime, runApp, waitForJobs } from '../../src/runtime';
import { startMockFal, TEST_FAL_KEY, type MockFal } from './mock-fal';
import { startMockSearch, TEST_SEARCH_KEY, type MockSearch } from './mock-search';
import { startMockSingular, TEST_KEY, type MockSingular } from './mock-singular';

export const CODE = 'open-sesame';
export const VISITOR = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';

type WebHandler = { readonly handler: (request: Request) => Promise<Response>; readonly dispose: () => Promise<void> };
let web: WebHandler | null = null;

/**
 * The whole API as a fetch handler, built on the test runtime's services (it shares the
 * runtime's MemoMap), so requests, getDb() and waitForJobs() all see one database and job set.
 */
function api(): WebHandler['handler'] {
  // provideMerge: the app's services, its tracer among them, are also the requests' own, as in server.ts.
  web ??= HttpRouter.toWebHandler(Routes.pipe(Layer.provideMerge(AppLayer), Layer.provide(NodeServices.layer), Layer.provide(HttpServer.layerServices)), {
    memoMap: appRuntime().memoMap,
    disableLogger: true,
  });
  return web.handler;
}

/** Stops the API handler and the runtime. The next call starts both afresh. */
export async function disposeApp(): Promise<void> {
  const current = web;
  web = null;
  if (current) await current.dispose();
  await disposeRuntime();
}

/** The test database's Drizzle client, for setting up and checking rows. */
export const getDb = () => runApp(Db.use((db) => db.client));

export const unlocked = (visitor = VISITOR) => ({ ds_vid: visitor, ds_access: accessToken(CODE) });
export const locked = (visitor = VISITOR) => ({ ds_vid: visitor });

/** A fresh in-memory database, a mock Singular, a mock fal and a mock Tavily for one test file. */
export async function setupApp(env: Record<string, string> = {}): Promise<{ mock: MockSingular; fal: MockFal; search: MockSearch; close: () => Promise<void> }> {
  const mock = await startMockSingular();
  const fal = await startMockFal();
  const search = await startMockSearch();
  Object.assign(process.env, {
    SINGULAR_BASE_URL: mock.url,
    SINGULAR_API_KEY: TEST_KEY,
    FAL_QUEUE_URL: fal.url,
    FAL_KEY: TEST_FAL_KEY,
    TAVILY_BASE_URL: search.url,
    TAVILY_API_KEY: TEST_SEARCH_KEY,
    SEARCH_HOURLY_LIMIT: '10',
    SEARCH_DAILY_LIMIT: '50',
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
    search,
    close: async () => {
      await waitForJobs();
      await disposeApp();
      await mock.close();
      await fal.close();
      await search.close();
    },
  };
}

type Init = { method?: string; body?: unknown; cookies?: Record<string, string>; form?: FormData; headers?: Record<string, string> };

export function request(path: string, init: Init = {}): Request {
  const headers = new Headers(init.headers);
  const cookie = Object.entries(init.cookies ?? {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
  if (cookie) headers.set('cookie', cookie);
  let body: RequestInit['body'];
  if (init.form) body = init.form;
  else if (init.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(init.body);
  }
  return new Request(new URL(path, 'http://localhost:4000'), { method: init.method ?? (body ? 'POST' : 'GET'), headers, body });
}

/** Sends a request through the API and reads its JSON answer, if it has one. */
export async function call(req: Request) {
  const res = await api()(req);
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
