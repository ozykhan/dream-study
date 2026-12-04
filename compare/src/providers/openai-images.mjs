// Client for any OpenAI-compatible /images/generations endpoint (Singular, W.AI).
// It never streams: a streamed call on W.AI swallows the 402 for missing points,
// so we always want the status code and error body.

const COST_HEADER = /(cost|price|credit|points|balance|charge|usage)/i;

function pickHeaders(headers) {
  const out = {};
  for (const [k, v] of headers) {
    if (COST_HEADER.test(k) || k === 'x-request-id') out[k] = v;
  }
  return out;
}

async function toDataUrl(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`image download failed: HTTP ${res.status}`);
  const type = res.headers.get('content-type') || 'image/png';
  const buf = Buffer.from(await res.arrayBuffer());
  return `data:${type};base64,${buf.toString('base64')}`;
}

/**
 * @returns {Promise<{ok: boolean, status: number, ms: number, image?: string,
 *   error?: string, code?: string, headers: object, usage?: object, revisedPrompt?: string}>}
 */
export async function generateImage({ baseUrl, apiKey, model, prompt, size, seed, extra = {}, timeoutMs = 180_000 }) {
  const body = { model, prompt, n: 1, ...(size ? { size } : {}), ...(seed != null ? { seed } : {}), ...extra };
  const signal = AbortSignal.timeout(timeoutMs);
  const started = performance.now();
  let res;
  try {
    res = await fetch(`${baseUrl.replace(/\/$/, '')}/images/generations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return {
      ok: false,
      status: 0,
      ms: Math.round(performance.now() - started),
      error: timedOut ? `no response within ${Math.round(timeoutMs / 1000)}s` : `network error: ${err?.message || err}`,
      code: timedOut ? 'timeout' : 'network',
      headers: {},
    };
  }
  const headers = pickHeaders(res.headers);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }

  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      ms: Math.round(performance.now() - started),
      error: json?.error?.message || text.slice(0, 300) || `HTTP ${res.status}`,
      code: json?.error?.code || json?.error?.type || String(res.status),
      headers,
    };
  }

  const item = json?.data?.[0];
  let image;
  try {
    if (item?.b64_json) image = `data:image/png;base64,${item.b64_json}`;
    else if (item?.url) image = await toDataUrl(item.url, signal);
  } catch (err) {
    return { ok: false, status: res.status, ms: Math.round(performance.now() - started), error: String(err.message || err), code: 'download', headers };
  }
  const ms = Math.round(performance.now() - started);
  if (!image) return { ok: false, status: res.status, ms, error: 'response had no image (expected data[0].b64_json or data[0].url)', code: 'no_image', headers };
  return { ok: true, status: res.status, ms, image, headers, usage: json.usage, revisedPrompt: item.revised_prompt };
}

export async function listModels({ baseUrl, apiKey, timeoutMs = 30_000 }) {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/models`, {
    headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`GET /models: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const json = await res.json();
  return json.data || json.models || json;
}
