// Files read and written as Effects: what the app ships with (seed images and manifests, eval
// reports) and what the scripts write. Whatever the file system throws becomes a FileError.

import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { Effect } from 'effect';
import { FileError } from './errors';

const io = <A>(path: string, f: () => Promise<A>) => Effect.tryPromise({ try: f, catch: (cause) => new FileError({ path, cause }) });

export const readBytes = (path: string) => io(path, () => readFile(path));

export const readText = (path: string) => io(path, () => readFile(path, 'utf8'));

/** Reads and parses a JSON file. The caller names the type; nothing checks it. */
export const readJsonFile = <A>(path: string) =>
  readText(path).pipe(Effect.flatMap((text) => Effect.try({ try: () => JSON.parse(text) as A, catch: (cause) => new FileError({ path, cause }) })));

/** Like readJsonFile, but null when there is no such file. */
export const readJsonIfExists = <A>(path: string) => Effect.suspend(() => (existsSync(path) ? readJsonFile<A>(path) : Effect.succeed(null)));

export const writeBytes = (path: string, data: string | Uint8Array) => io(path, () => writeFile(path, data));

/** Writes `value` as JSON, two-space indented, with a final newline. */
export const writeJsonFile = (path: string, value: unknown) => writeBytes(path, JSON.stringify(value, null, 2) + '\n');

export const makeDir = (path: string) => io(path, () => mkdir(path, { recursive: true })).pipe(Effect.asVoid);
