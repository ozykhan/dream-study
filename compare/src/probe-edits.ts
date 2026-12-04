// npm run compare:probe-edits -- <model> [image.png] [prompt]
// Checks whether Singular accepts an input image (the OpenAI-style /images/edits
// route). Its docs list only /images/generations, and every editing tool
// (background, erase, expand, brush-and-replace) needs a photo going in.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Clock, Effect } from 'effect';
import { HttpClient, HttpClientRequest } from 'effect/http';
import { ROOT, loadConfig, loadDotEnv } from './config';
import { parseJsonOrNull, runWithFetch } from './providers/openai-images';

export type ProbeResult = { ok: boolean; status: number; ms: number; error: string | null; b64?: string | null; url?: string | null };

/** One edit request. Never fails: a missing route or a network error is in the result. */
export const probeEdits = Effect.fn('probeEdits')(function* ({
  baseUrl,
  apiKey,
  model,
  image,
  prompt,
  timeoutMs = 120_000,
}: {
  baseUrl: string;
  apiKey: string;
  model: string;
  image: Buffer;
  prompt: string;
  timeoutMs?: number;
}) {
  const client = yield* HttpClient.HttpClient;
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', prompt);
  form.append('image', new Blob([new Uint8Array(image)], { type: 'image/png' }), 'input.png');
  const started = yield* Clock.currentTimeMillis;
  const answer = yield* HttpClientRequest.post(`${baseUrl.replace(/\/$/, '')}/images/edits`).pipe(
    HttpClientRequest.setHeaders({ authorization: `Bearer ${apiKey}` }),
    HttpClientRequest.bodyFormData(form),
    client.execute,
    Effect.flatMap((res) => Effect.map(res.text, (text) => ({ status: res.status, text }))),
    Effect.timeout(timeoutMs),
    Effect.result,
  );
  const ms = (yield* Clock.currentTimeMillis) - started;
  if (answer._tag === 'Failure') return { ok: false, status: 0, ms, error: answer.failure.message } satisfies ProbeResult;
  const { status, text } = answer.success;
  const ok = status >= 200 && status < 300;
  const json = parseJsonOrNull<{ error?: { message?: string }; data?: Array<{ b64_json?: string; url?: string }> }>(text);
  const item = json?.data?.[0];
  return {
    ok: ok && Boolean(item?.b64_json || item?.url),
    status,
    ms,
    error: ok ? null : json?.error?.message || text.slice(0, 300),
    b64: item?.b64_json || null,
    url: item?.url || null,
  } satisfies ProbeResult;
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadDotEnv();
  const config = loadConfig();
  const provider = config.providers.singular;
  const apiKey = process.env[provider.keyEnv];
  const [model, imagePath, prompt = 'Replace the background with a sunny beach'] = process.argv.slice(2);
  if (!apiKey || !model) {
    console.error('usage: npm run compare:probe-edits -- <model id> [image.png] [prompt]   (needs SINGULAR_API_KEY in .env)');
    process.exit(1);
  }
  const fallback = path.join(config.dataDir, 'images');
  const image = imagePath ? readFileSync(imagePath) : null;
  if (!image) {
    console.error(`pass an input PNG, for example one from ${fallback}`);
    process.exit(1);
  }
  const r = await runWithFetch(probeEdits({ baseUrl: provider.baseUrl, apiKey, model, image, prompt }));
  console.log(`POST ${provider.baseUrl}/images/edits  model=${model}  ->  HTTP ${r.status} in ${r.ms} ms`);
  if (r.ok) {
    mkdirSync(path.join(ROOT, 'out'), { recursive: true });
    const out = path.join(ROOT, 'out', `edit-${Date.now()}.png`);
    if (r.b64) writeFileSync(out, Buffer.from(r.b64, 'base64'));
    console.log(r.b64 ? `edited image saved to ${path.relative(ROOT, out)}` : `edited image at ${r.url}`);
  } else {
    console.log(`not available: ${r.error}`);
  }
}
