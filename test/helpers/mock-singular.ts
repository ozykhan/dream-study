// A stand-in for Singular's OpenAI-compatible API, close to what it returned on 2026-12-04:
// b64 images (JPEG bytes from FLUX.2, PNG from GPT Image 2), failure envelopes, and chat
// completions with usage. Markers in the prompt pick the failure cases.

import http from 'node:http';
import type { AddressInfo } from 'node:net';
import sharp from 'sharp';

export const TEST_KEY = 'test-key';

export type Recorded = { path: string; body: Record<string, unknown>; auth: string | undefined; at: number };
type Reply = { status: number; body: unknown; delayMs?: number };

function promptOf(body: Record<string, unknown>): string {
  if (typeof body.prompt === 'string') return body.prompt;
  const messages = (body.messages as Array<{ role: string; content: unknown }>) ?? [];
  const user = messages.filter((m) => m.role === 'user').pop();
  if (!user) return '';
  if (typeof user.content === 'string') return user.content;
  return (user.content as Array<{ text?: string }>).map((c) => c.text ?? '').join(' ');
}

function systemOf(body: Record<string, unknown>): string {
  const messages = (body.messages as Array<{ role: string; content: unknown }>) ?? [];
  const sys = messages.find((m) => m.role === 'system');
  return typeof sys?.content === 'string' ? sys.content : '';
}

export function fakeClassifier(prompt: string) {
  const text = [...prompt.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  const says = prompt.match(/\bsays ([A-Z][A-Z ]+[A-Z])/);
  if (says) text.push(says[1]);
  return {
    safe: !prompt.includes('[unsafe]'),
    unsafe_reason: prompt.includes('[unsafe]') ? 'test unsafe marker' : null,
    text_to_render: [...new Set(text)],
    specific_objects: /\boud\b/i.test(prompt) ? ['oud'] : /\bbanjo\b/i.test(prompt) ? ['banjo'] : [],
    people: /\bcrowd\b/i.test(prompt) ? 10 : /\bfour friends\b/i.test(prompt) ? 4 : /woman.*\bman\b/i.test(prompt) ? 2 : 0,
    note: 'mock',
  };
}

async function solidImage(width: number, height: number, format: 'jpeg' | 'png'): Promise<Buffer> {
  const img = sharp({ create: { width, height, channels: 3, background: { r: 210, g: 120, b: 60 } } });
  return format === 'png' ? img.png().toBuffer() : img.jpeg({ quality: 80 }).toBuffer();
}

async function defaultImage(body: Record<string, unknown>): Promise<Reply> {
  const prompt = String(body.prompt ?? '');
  const size = String(body.size ?? '1024x1024');
  if (prompt.includes('[402]')) {
    return { status: 402, body: { status: 'failure', code: 'payment_required', message: 'Insufficient balance' } };
  }
  if (prompt.includes('[moderation]')) {
    return {
      status: 400,
      body: { error: { message: 'Your request was rejected as a result of our safety system.', type: 'image_generation_user_error', code: 'moderation_blocked' } },
    };
  }
  if (prompt.includes('[500]')) return { status: 502, body: { error: { message: 'upstream exploded', type: 'server_error' } } };
  if (prompt.includes('[no-wide]') && size !== '1024x1024') {
    return { status: 400, body: { error: { message: `Invalid size ${size}. Supported sizes: 1024x1024.`, type: 'invalid_request_error' } } };
  }
  const delay = prompt.match(/\[slow:(\d+)\]/);
  const [w, h] = prompt.includes('[square-only]') ? [1024, 1024] : size.split('x').map(Number);
  const format = body.model === 'gpt-image-2' ? 'png' : 'jpeg';
  // Small images keep tests fast; the ratio is what matters.
  const scale = 0.25;
  const bytes = await solidImage(Math.round(w * scale), Math.round(h * scale), format);
  return { status: 200, body: { created: 1764847990, data: [{ b64_json: bytes.toString('base64') }] }, delayMs: delay ? Number(delay[1]) : 0 };
}

function defaultChat(body: Record<string, unknown>): Reply {
  const prompt = promptOf(body);
  const system = systemOf(body);
  const usage = { prompt_tokens: 240, completion_tokens: 60, total_tokens: 300 };
  if (prompt.includes('[router-down]') && system.includes('You check prompts')) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  if (prompt.includes('[critic-down]') && system.includes('You check an AI-made picture')) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  let content: string;
  if (system.includes('You read the writing in images')) {
    content = JSON.stringify({ text: ['MOCK TEXT'] });
  } else if (system.includes('You check an AI-made picture')) {
    content = JSON.stringify({ fixes: ['Remove the stray red swirl before the word on the sign', 'Give the instrument a proper neck'], watermark: 'app' });
  } else if (system.includes('You check prompts')) {
    const inner = prompt.match(/<<<\n([\s\S]*)\n>>>/)?.[1] ?? prompt;
    content = 'Here is the JSON:\n```json\n' + JSON.stringify(fakeClassifier(inner)) + '\n```';
  } else if (system.includes('rewrite')) {
    const inner = prompt.match(/<<<\n([\s\S]*)\n>>>/)?.[1] ?? prompt;
    content = `${inner}, golden light, shallow depth of field, rich detail`;
  } else {
    content = 'ok';
  }
  return { status: 200, body: { id: 'chatcmpl-test', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }], usage } };
}

export async function startMockSingular() {
  const requests: Recorded[] = [];
  let imageHandler: (body: Record<string, unknown>) => Promise<Reply> | Reply = defaultImage;
  let chatHandler: (body: Record<string, unknown>) => Promise<Reply> | Reply = defaultChat;

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      /* leave empty */
    }
    requests.push({ path: req.url ?? '', body, auth: req.headers.authorization, at: Date.now() });
    const send = (reply: Reply) => {
      const go = () => {
        if (res.writableEnded) return;
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(reply.body));
      };
      if (reply.delayMs) setTimeout(go, reply.delayMs);
      else go();
    };
    if (req.headers.authorization !== `Bearer ${TEST_KEY}`) {
      return send({ status: 401, body: { status: 'failure', message: 'Invalid API key' } });
    }
    if (req.method === 'POST' && req.url === '/v1/images/generations') return send(await imageHandler(body));
    if (req.method === 'POST' && req.url === '/v1/chat/completions') return send(await chatHandler(body));
    send({ status: 404, body: { status: 'failure', message: 'not found' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    images: () => requests.filter((r) => r.path === '/v1/images/generations'),
    chats: () => requests.filter((r) => r.path === '/v1/chat/completions'),
    onImage(fn: typeof imageHandler) {
      imageHandler = fn;
    },
    onChat(fn: typeof chatHandler) {
      chatHandler = fn;
    },
    reset() {
      requests.length = 0;
      imageHandler = defaultImage;
      chatHandler = defaultChat;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type MockSingular = Awaited<ReturnType<typeof startMockSingular>>;
