import http from 'node:http';
import { deflateSync } from 'node:zlib';

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/** Solid-ish RGB PNG with a gradient keyed by `seed`, so different seeds give different dHashes. */
export function makePng(seed = 1, w = 64, h = 64) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = [];
  for (let y = 0; y < h; y++) {
    const row = [0];
    for (let x = 0; x < w; x++) {
      const v = ((x * (seed % 7 + 1) * 13) ^ (y * (seed % 5 + 2) * 11) ^ (seed * 31)) & 0xff;
      row.push(v, (v * 3) & 0xff, (v * 5) & 0xff);
    }
    rows.push(Buffer.from(row));
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

/** Fake OpenAI-compatible image API. mode: 'b64' | 'url' | 'points' | 'hang' | 'edits' (edits route answers) */
export async function startMockProvider(mode = 'b64') {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    let parsed = null;
    try { parsed = body ? JSON.parse(body) : null; } catch { parsed = { raw: body, contentType: req.headers['content-type'] }; }
    calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: parsed });
    if (req.url === '/v1/images/edits' && mode !== 'edits') {
      res.writeHead(404, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Unknown route POST /v1/images/edits', code: 'not_found' } }));
    }
    if (req.url === '/png') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(makePng(9)); }
    if (req.url === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ data: [{ id: 'flux-schnell' }, { id: 'gpt-4o-mini' }] })); }
    if (mode === 'hang') return; // never answers
    if (mode === 'points') {
      res.writeHead(402, { 'content-type': 'application/json', 'x-points-balance': '0.00', 'x-points-required': '1.65' });
      return res.end(JSON.stringify({ error: { message: 'Insufficient W.AI points. Balance: 0.00, Required: 1.65', type: 'insufficient_quota', code: 'insufficient_points' } }));
    }
    const { port } = server.address();
    const data = mode === 'url' ? [{ url: `http://127.0.0.1:${port}/png` }] : [{ b64_json: makePng(3).toString('base64') }];
    res.writeHead(200, { 'content-type': 'application/json', 'x-cost-usd': '0.003' });
    res.end(JSON.stringify({ created: 1, data }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}/v1`, calls, close: () => { server.closeAllConnections?.(); server.close(); } };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, { timeoutMs = 10_000, everyMs = 50 } = {}) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('waitFor timed out');
    await sleep(everyMs);
  }
}
