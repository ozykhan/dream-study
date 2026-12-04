import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Minimal .env reader: KEY=value lines, no expansion. Existing env wins. */
export function loadDotEnv(file = path.join(ROOT, '.env')) {
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[m[1]] === undefined) process.env[m[1]] = value;
  }
}

export function loadJson(name, dir = ROOT) {
  return JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
}

export function loadConfig({ lanesFile = process.env.LANES_FILE || 'lanes.json' } = {}) {
  const lanes = loadJson(lanesFile);
  const presets = loadJson('presets.json');
  return {
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 8787),
    dataDir: process.env.DATA_DIR || path.join(ROOT, 'data'),
    dreamDir: process.env.DREAM_DIR || path.join(ROOT, 'dream'),
    joinToken: process.env.NODE_JOIN_TOKEN || '',
    verifyRate: Number(process.env.VERIFY_RATE ?? 0.5),
    leaseMs: Number(process.env.LEASE_MS || 10 * 60_000),
    nodeOfflineMs: Number(process.env.NODE_OFFLINE_MS || 90_000),
    providerTimeoutMs: Number(process.env.PROVIDER_TIMEOUT_MS || 180_000),
    providers: lanes.providers,
    lanes: lanes.lanes,
    credits: lanes.credits,
    presets,
  };
}
