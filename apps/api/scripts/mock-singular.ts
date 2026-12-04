// Runs the test mocks of Singular, fal and Tavily on fixed ports, for trying the app without keys or spend:
//   npm run mock-singular
// then start the app with
//   SINGULAR_BASE_URL=http://127.0.0.1:4010/v1 SINGULAR_API_KEY=test-key FAL_QUEUE_URL=http://127.0.0.1:4011 FAL_KEY=test-fal-key
//   TAVILY_BASE_URL=http://127.0.0.1:4012 TAVILY_API_KEY=tvly-test-key
// MOCK_DELAY_MS=8000 holds each image request that long, so render times and progress bars look real.
import http from 'node:http';
import { startMockFal } from '../test/helpers/mock-fal';
import { startMockSearch } from '../test/helpers/mock-search';
import { startMockSingular } from '../test/helpers/mock-singular';

const delayMs = Number(process.env.MOCK_DELAY_MS ?? 0);
/** Image requests: Singular's /images/ paths and fal's queue submits (POSTs). Chat calls stay instant. */
const isImage = (req: http.IncomingMessage, fal: boolean) => req.method === 'POST' && (fal || (req.url ?? '').includes('/images/'));

function forward(port: number, to: string, label: string, fal = false) {
  const target = new URL(to);
  http
    .createServer(async (req, res) => {
      if (delayMs > 0 && isImage(req, fal)) await new Promise((r) => setTimeout(r, delayMs));
      const up = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
      });
      req.pipe(up);
    })
    .listen(port, '127.0.0.1', () => console.log(`${label} on http://127.0.0.1:${port}`));
}

const singular = await startMockSingular();
const fal = await startMockFal();
const search = await startMockSearch();
// Fixed ports in front of the mocks' random ones. fal's status and result URLs point at its own port.
forward(Number(process.env.MOCK_PORT ?? 4010), singular.url, 'mock Singular (key test-key, base path /v1)');
forward(Number(process.env.MOCK_FAL_PORT ?? 4011), fal.url, 'mock fal (key test-fal-key)', true);
forward(Number(process.env.MOCK_SEARCH_PORT ?? 4012), search.url, 'mock Tavily (key tvly-test-key)');
