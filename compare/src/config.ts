// Settings for the compare tool: lanes.json (providers and columns), presets.json (prompts) and a
// few environment variables. lanes.json and presets.json are checked on load, so a typo in them
// stops the tool with the field it is about instead of a blank column later.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Schema } from 'effect';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const Provider = Schema.Struct({ baseUrl: Schema.String, keyEnv: Schema.String, label: Schema.String });
export type Provider = typeof Provider.Type;

const Lane = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  subtitle: Schema.optional(Schema.String),
  provider: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  size: Schema.optional(Schema.String),
  sendSeed: Schema.optional(Schema.Boolean),
  extra: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  pricePerImageUsd: Schema.optional(Schema.Number),
  costUnit: Schema.optional(Schema.String),
});
export type Lane = typeof Lane.Type;

const LanesFile = Schema.Struct({ providers: Schema.Record(Schema.String, Provider), lanes: Schema.Array(Lane) });

const Preset = Schema.Struct({ id: Schema.String, label: Schema.String, prompt: Schema.String, why: Schema.String });
export type Preset = typeof Preset.Type;

const PresetsFile = Schema.Array(Preset);

export type CompareConfig = {
  host: string;
  port: number;
  dataDir: string;
  dreamDir: string;
  providerTimeoutMs: number;
  providers: Record<string, Provider>;
  lanes: readonly Lane[];
  presets: readonly Preset[];
};

/** Minimal .env reader: KEY=value lines, no expansion. Existing env wins.
 * Reads the repo root's .env (one level up from compare/), or compare/.env if that is where it is. */
export function loadDotEnv(file = [path.join(ROOT, '..', '.env'), path.join(ROOT, '.env')].find((f) => existsSync(f))): void {
  if (!file || !existsSync(file)) return;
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

export function loadJson(name: string, dir = ROOT): unknown {
  return JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
}

export function loadConfig({ lanesFile = process.env.LANES_FILE || 'lanes.json' } = {}): CompareConfig {
  const lanes = Schema.decodeUnknownSync(LanesFile)(loadJson(lanesFile));
  const presets = Schema.decodeUnknownSync(PresetsFile)(loadJson('presets.json'));
  return {
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT || 8787),
    dataDir: process.env.DATA_DIR || path.join(ROOT, 'data'),
    // The Dream screenshots are the app's seed data too, so they live with it.
    dreamDir: process.env.DREAM_DIR || path.join(ROOT, '..', 'apps', 'api', 'seed', 'dream'),
    providerTimeoutMs: Number(process.env.PROVIDER_TIMEOUT_MS || 180_000),
    providers: lanes.providers,
    lanes: lanes.lanes,
    presets,
  };
}
