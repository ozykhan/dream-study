// Runs the test mocks of Singular, fal, Tavily and the mesh on fixed ports, for trying the app without keys or spend:
//   npm run mock-singular
// then start the app with
//   SINGULAR_BASE_URL=http://127.0.0.1:4010/v1 SINGULAR_API_KEY=test-key FAL_QUEUE_URL=http://127.0.0.1:4011 FAL_KEY=test-fal-key
//   TAVILY_BASE_URL=http://127.0.0.1:4012 TAVILY_API_KEY=tvly-test-key MESH_URL=http://127.0.0.1:4013 MESH_API_KEY=im_test-mesh-key
// MOCK_DELAY_MS=8000 holds each image request that long, so render times and progress bars look real.
// The mock mesh leases a Darkroom job after MOCK_MESH_LEASE_MS (15 s) and finishes it at MOCK_MESH_DONE_MS (45 s).
import http from 'node:http';
import { startMockFal } from '../test/helpers/mock-fal';
import { startMockMesh } from '../test/helpers/mock-mesh';
import { startMockSearch } from '../test/helpers/mock-search';
import { startMockSingular } from '../test/helpers/mock-singular';

const delayMs = Number(process.env.MOCK_DELAY_MS ?? 0);
/** Image requests: fal's queue submits (POSTs). Chat calls on Singular stay instant. */
const isImage = (req: http.IncomingMessage, fal: boolean) => fal && req.method === 'POST';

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
const mesh = await startMockMesh({
  auto: { leaseAfterMs: Number(process.env.MOCK_MESH_LEASE_MS ?? 15_000), doneAfterMs: Number(process.env.MOCK_MESH_DONE_MS ?? 45_000) },
});
// Fixed ports in front of the mocks' random ones. fal's status and result URLs point at its own port.
forward(Number(process.env.MOCK_PORT ?? 4010), singular.url, 'mock Singular (key test-key, base path /v1)');
forward(Number(process.env.MOCK_FAL_PORT ?? 4011), fal.url, 'mock fal (key test-fal-key)', true);
forward(Number(process.env.MOCK_SEARCH_PORT ?? 4012), search.url, 'mock Tavily (key tvly-test-key)');
forward(Number(process.env.MOCK_MESH_PORT ?? 4013), mesh.url, 'mock mesh (key im_test-mesh-key)');
