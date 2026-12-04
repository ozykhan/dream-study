// Runs the test mocks of Singular and fal on fixed ports, for trying the app without keys or spend:
//   npm run mock-singular
// then start the app with
//   SINGULAR_BASE_URL=http://127.0.0.1:4010/v1 SINGULAR_API_KEY=test-key FAL_QUEUE_URL=http://127.0.0.1:4011 FAL_KEY=test-fal-key
import http from 'node:http';
import { startMockFal } from '../test/helpers/mock-fal';
import { startMockSingular } from '../test/helpers/mock-singular';

function forward(port: number, to: string, label: string) {
  const target = new URL(to);
  http
    .createServer((req, res) => {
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
// Fixed ports in front of the mocks' random ones. fal's status and result URLs point at its own port.
forward(Number(process.env.MOCK_PORT ?? 4010), singular.url, 'mock Singular (key test-key, base path /v1)');
forward(Number(process.env.MOCK_FAL_PORT ?? 4011), fal.url, 'mock fal (key test-fal-key)');
