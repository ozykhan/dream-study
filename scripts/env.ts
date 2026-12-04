// Loads KEY=value lines from .env into process.env for the scripts, without printing anything.
// Variables already set in the environment win.

import { existsSync, readFileSync } from 'node:fs';

export function loadEnv(file = '.env'): void {
  if (!existsSync(file)) return;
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
