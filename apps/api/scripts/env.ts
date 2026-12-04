// Loads KEY=value lines from .env into process.env for the scripts, without printing anything.
// Variables already set in the environment win.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The repo root's .env, where the keys live, or apps/api/.env if that is where it is. */
const candidates = ['../../../.env', '../.env'].map((p) => fileURLToPath(new URL(p, import.meta.url)));

export function loadEnv(file = candidates.find((f) => existsSync(f))): void {
  if (!file || !existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let value = m[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[m[1]] = value;
  }
}

/** Whether a variable is set, for reports that must not show the value. */
export const isSet = (name: string) => (process.env[name] ?? '').trim() !== '';
