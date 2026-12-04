// Runs the test mock of Singular on a fixed port, for trying the app without a key or spend:
//   npm run mock-singular   (then start the app with SINGULAR_BASE_URL=http://127.0.0.1:4010/v1 SINGULAR_API_KEY=test-key)
import { startMockSingular } from '../test/helpers/mock-singular';
import http from 'node:http';

const port = Number(process.env.MOCK_PORT ?? 4010);
const mock = await startMockSingular();
// Forward a fixed port to the mock's random one.
const target = new URL(mock.url);
http
  .createServer((req, res) => {
    const up = http.request({ host: target.hostname, port: target.port, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.pipe(res);
    });
    req.pipe(up);
  })
  .listen(port, '127.0.0.1', () => console.log(`mock Singular on http://127.0.0.1:${port}/v1 (key: test-key)`));
