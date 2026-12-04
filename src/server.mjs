import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ROOT, loadConfig, loadDotEnv } from './config.mjs';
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
  const runs = new Runs(config);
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
      return send(res, 404, { error: 'not found' });
    } catch (err) {
      if (!res.headersSent) send(res, err.status || 500, { error: String(err.message || err) });
    }
  });
  return { server, runs };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadDotEnv();
  const config = loadConfig();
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
