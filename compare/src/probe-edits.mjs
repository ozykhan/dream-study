// npm run probe-edits -- <model> [image.png] [prompt]
// Checks whether Singular accepts an input image (the OpenAI-style /images/edits
// route). Its docs list only /images/generations, and every editing tool
// (background, erase, expand, brush-and-replace) needs a photo going in.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { ROOT, loadConfig, loadDotEnv } from './config.mjs';

export async function probeEdits({ baseUrl, apiKey, model, image, prompt, timeoutMs = 120_000 }) {
  const form = new FormData();
  form.append('model', model);
  form.append('prompt', prompt);
  form.append('image', new Blob([image], { type: 'image/png' }), 'input.png');
  const started = performance.now();
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, '')}/images/edits`, {
      method: 'POST', headers: { authorization: `Bearer ${apiKey}` }, body: form, signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    const item = json?.data?.[0];
    return {
      ok: res.ok && Boolean(item?.b64_json || item?.url), status: res.status, ms: Math.round(performance.now() - started),
      error: res.ok ? null : json?.error?.message || text.slice(0, 300), b64: item?.b64_json || null, url: item?.url || null,
    };
  } catch (err) {
    return { ok: false, status: 0, ms: Math.round(performance.now() - started), error: String(err?.message || err) };
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.join(ROOT, 'src', 'probe-edits.mjs')) {
  loadDotEnv();
  const config = loadConfig();
  const provider = config.providers.singular;
  const apiKey = process.env[provider.keyEnv];
  const [model, imagePath, prompt = 'Replace the background with a sunny beach'] = process.argv.slice(2);
  if (!apiKey || !model) {
    console.error('usage: npm run probe-edits -- <model id> [image.png] [prompt]   (needs SINGULAR_API_KEY in .env)');
    process.exit(1);
  }
  const fallback = path.join(config.dataDir, 'images');
  const image = imagePath ? readFileSync(imagePath) : null;
  if (!image) { console.error(`pass an input PNG, for example one from ${fallback}`); process.exit(1); }
  const r = await probeEdits({ baseUrl: provider.baseUrl, apiKey, model, image, prompt });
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
