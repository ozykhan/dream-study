import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROOT, loadConfig, loadDotEnv } from './config.mjs';
import { Network } from './network.mjs';
import { Runs } from './runs.mjs';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.json': 'application/json' };
const MAX_BODY = 25 * 1024 * 1024;

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, { 'content-type': isJson ? 'application/json' : 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(isJson ? JSON.stringify(body) : body);
}

function serveFile(res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) return send(res, 404, { error: 'not found' });
  res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
  createReadStream(file).pipe(res);
}

async function readJson(req) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > MAX_BODY) { const e = new Error('body too large'); e.status = 413; throw e; } chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { const e = new Error('invalid JSON'); e.status = 400; throw e; }
}

function bearer(req) { return (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); }

function safeEqual(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createApp(config) {
  const network = new Network({ dataDir: config.dataDir, leaseMs: config.leaseMs, nodeOfflineMs: config.nodeOfflineMs, verifyRate: config.verifyRate, joinToken: config.joinToken });
  const runs = new Runs(config, network);
  const runToken = process.env.RUN_TOKEN || '';

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://local');
    const p = url.pathname;
    try {
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return serveFile(res, path.join(ROOT, 'public', 'index.html'));
      if (req.method === 'GET' && /^\/(app\.js|styles\.css)$/.test(p)) return serveFile(res, path.join(ROOT, 'public', p.slice(1)));
      if (req.method === 'GET' && p.startsWith('/images/')) return serveFile(res, path.join(config.dataDir, 'images', path.basename(p)));
      if (req.method === 'GET' && p.startsWith('/dream/')) return serveFile(res, path.join(config.dreamDir, path.basename(p)));

      if (req.method === 'GET' && p === '/api/config') {
        return send(res, 200, {
          presets: config.presets,
          credits: config.credits,
          lanes: config.lanes.map((l) => {
            const prov = config.providers[l.provider];
            return { id: l.id, kind: l.kind, title: l.title, subtitle: l.subtitle || '', model: l.model || null, provider: prov?.label || null, ready: l.kind !== 'openai-images' || Boolean(prov && process.env[prov.keyEnv] && l.model && l.model !== 'SET_ME') };
          }),
        });
      }
      if (req.method === 'GET' && p === '/api/runs') return send(res, 200, runs.list());
      if (req.method === 'POST' && p === '/api/runs') {
        if (runToken && !safeEqual(bearer(req), runToken)) return send(res, 401, { error: 'run token required' });
        const body = await readJson(req);
        const run = runs.create({ prompt: body.prompt, presetId: body.presetId });
        return send(res, 201, { id: run.id });
      }
      let m;
      if (req.method === 'GET' && (m = p.match(/^\/api\/runs\/([\w-]+)$/))) {
        const run = runs.get(m[1]);
        return run ? send(res, 200, run) : send(res, 404, { error: 'no such run' });
      }
      if (req.method === 'GET' && p === '/api/network') return send(res, 200, network.snapshot());

      // ---- contributor nodes ----
      if (req.method === 'POST' && p === '/api/nodes/register') {
        const body = await readJson(req);
        return send(res, 201, network.register(body, bearer(req)));
      }
      if (req.method === 'GET' && (m = p.match(/^\/api\/nodes\/([\w-]+)\/next$/))) {
        const node = network.auth(m[1], bearer(req));
        const wait = Math.min(Number(url.searchParams.get('wait') || 25), 50) * 1000;
        const job = await network.next(node, wait);
        return job ? send(res, 200, job) : send(res, 204, '');
      }
      if (req.method === 'POST' && (m = p.match(/^\/api\/jobs\/([\w-]+)\/(result|fail)$/))) {
        const body = await readJson(req);
        const node = network.auth(body.nodeId, bearer(req));
        if (m[2] === 'fail') { network.fail(node, m[1], body.error); return send(res, 200, { ok: true }); }
        if (typeof body.pngB64 !== 'string') return send(res, 400, { error: 'pngB64 required' });
        return send(res, 200, network.complete(node, m[1], { png: Buffer.from(body.pngB64, 'base64'), ms: Number(body.ms) || null, device: body.device }));
      }
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      if (!res.headersSent) send(res, err.status || 500, { error: String(err.message || err) });
    }
  });
  server.requestTimeout = 0; // long-polls
  return { server, network, runs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadDotEnv();
  const config = loadConfig();
  if (!config.joinToken || config.joinToken === 'change-me') console.warn('NODE_JOIN_TOKEN is unset or still "change-me". Set a real one in .env before a node joins from another machine.');
  const { server } = createApp(config);
  server.listen(config.port, config.host, () => {
    console.log(`dream-refresh-demo on http://${config.host}:${config.port}`);
    for (const l of config.lanes) {
      const prov = config.providers[l.provider];
      const state = l.kind !== 'openai-images' ? '' : !process.env[prov?.keyEnv] ? `  (no ${prov?.keyEnv}, lane skipped)` : l.model === 'SET_ME' ? '  (model not set, lane skipped)' : '';
      console.log(`  lane ${l.id.padEnd(9)} ${l.title}${l.model ? ` [${l.model}]` : ''}${state}`);
    }
  });
}
