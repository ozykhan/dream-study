// A stand-in for Singular's OpenAI-compatible chat API, close to what it returned on 2026-12-04:
// chat completions with usage, and failure envelopes. The app makes no images on Singular, so
// /images/generations answers 404 here. Markers in the prompt pick the failure cases.

import http from 'node:http';
import type { AddressInfo } from 'node:net';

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

const STYLE_WORDS: Record<string, string> = { anime: 'anime', watercolour: 'watercolor', watercolor: 'watercolor', realistic: 'realistic', 'pixel art': 'pixel', 'oil painting': 'oil', comic: 'comic', neon: 'neon' };

/** Short names for the images the mock makes, so tests and local clicking read naturally. */
function mockSubject(text: string): string {
  const known = text.match(/\b(fox|lighthouse|cat|dog|ship|castle|robot|teapot|bicycle|city|forest|garden|mountain|portrait|photo)\b/i);
  if (known) return known[1].toLowerCase();
  return text.replace(/^(?:now|make|draw|a|an|the)\s+/gi, '').split(/\s+/).slice(0, 2).join(' ').toLowerCase() || 'image';
}

/**
 * Canned answers for the chat agent, chosen by keywords in the new message and the state lines
 * the server sends (apps/api/src/agent.ts, agentMessages). Markers pick the failure cases:
 * [agent-down] (a 503), [agent-garbage] (no JSON), [agent-many] (asks for four images),
 * [agent-stranger] (names a target that is not the visitor's), [agent-unsafe] (a prompt the word rules block).
 * [lang-tr] makes the answer say the visitor wrote in Turkish ("lang": "tr").
 * A photo shown with the message is "a blue test card" (the tests send a plain blue photo); "the photo I sent"
 * edits the latest photo listed under "Photos sent earlier".
 * A message about "the aesthetics of <Name>" asks for a web search when search is available; with
 * results in hand, the prompt is built from their traits ([agent-garbage-after-search] answers prose instead).
 * A message that asks for directions, routes, options, takes, concepts or frames (or the state line
 * "The visitor chose: a set of directions") gets a set of three routes, or the number it names;
 * [agent-one-route] answers with one route, and [agent-unsafe-route] makes the second one a prompt the
 * word rules block. With a "Chosen direction" line, prompts end in "in the route <name>". After an
 * open set, a change edits the route it names ("the second one") or leaves the target null.
 */
export function fakeAgent(content: string): string {
  const text = content.match(/New message:\n<<<\n([\s\S]*?)\n>>>/)?.[1] ?? content;
  const results = content.match(/^Web search results for "[^"]*"[^\n]*\n<<<\n([\s\S]*?)\n>>>/m)?.[1] ?? null;
  const canSearch = /^Web search: available/m.test(content);
  const look = text.match(/\b(?:aesthetics?|look|style) of ([A-Z][\w']*(?: [A-Z][\w']*)*)/);
  const latest = content.match(/^Latest image: image (\S+)/m)?.[1] ?? null;
  const clicked = content.match(/^Clicked image: image (\S+)/m)?.[1] ?? null;
  const photo = /^Photo attached: yes/m.test(content);
  const photoShown = /^Photo attached: yes, shown below the message/m.test(content);
  const earlierPhotos = [...(content.match(/^Photos sent earlier: (.*)$/m)?.[1] ?? '').matchAll(/photo (photo-\d+) the visitor sent/g)].map((m) => m[1]);
  const marked = /^Marked area: /m.test(content);
  const lower = text.toLowerCase();
  const forcedSet = /^The visitor chose: a set of directions/m.test(content);
  const chosenRoute = content.match(/^Chosen direction: "([^"]+)"/m)?.[1] ?? null;
  const openSet = /^Latest image: none picked yet/m.test(content);
  // The routes of the latest set, from the conversation: route 1 "Name" is image <id>.
  const setLine = [...content.matchAll(/^agent \(directions: (.*?)\): /gm)].pop()?.[1] ?? '';
  const setIds = [...setLine.matchAll(/route \d+ "[^"]*" is image (\S+?)(?:;|$)/g)].map((m) => m[1]);
  if (text.includes('[agent-garbage]')) return 'Sure! I will make a lovely picture of that for you.';

  const settings: Record<string, string> = {};
  const ratio = text.match(/\b(1:1|3:4|4:3|9:16|16:9|2:3|3:2)\b/);
  if (ratio) settings.aspect = ratio[1];
  for (const [word, id] of Object.entries(STYLE_WORDS)) if (lower.includes(word)) settings.styleId = id;
  if (/\buse (?:the )?best\b|\bbest model\b/.test(lower)) settings.model = 'best';
  if (/\buse (?:the )?fast\b|\bfast model\b/.test(lower)) settings.model = 'fast';

  const answer = (action: string, extra: Record<string, unknown>) =>
    'Here is my answer:\n```json\n' +
    JSON.stringify({ action, prompt: '', target: null, settings, reply: '', alternative: null, suggestions: [], subject: '', ...(text.includes('[lang-tr]') ? { lang: 'tr' } : {}), ...extra }) +
    '\n```';

  if (marked && !/\?\s*$/.test(text)) {
    // A marked edit: what the area should show, and whether it is about the thing at the marks.
    const spot = /\b(add|put|place)\b/i.test(text);
    const thing = text.match(/\b(?:this|the|that)\s+([a-z]+)/i)?.[1]?.toLowerCase() ?? null;
    const markers = text.match(/\[[^\]]+\]/g)?.join(' ') ?? '';
    const words = text.replace(/\[[^\]]+\]/g, '').trim();
    return (
      'Here is my answer:\n```json\n' +
      JSON.stringify({
        action: 'edit',
        prompt: `${spot ? words.replace(/^(?:add|put|place)\s+/i, '').replace(/\s+(?:here|there)\b/i, '') : `a natural, well-formed ${thing ?? 'detail'}`}${markers ? ` ${markers}` : ''}`,
        target: clicked,
        settings: {},
        reply: spot ? 'Adding it in the marked spot.' : '',
        alternative: null,
        suggestions: ['Make it brighter', 'Add a shadow', 'Undo the change'],
        subject: '',
        area: text.includes('[agent-no-area]') ? undefined : spot ? 'spot' : 'object',
        object: spot || text.includes('[agent-no-area]') ? null : `${thing ?? 'detail'}${/sam-(fail|empty)/.exec(text)?.[0] ? ` ${/sam-(fail|empty)/.exec(text)![0]}` : ''}`,
      }) +
      '\n```'
    );
  }
  if (/\?\s*$/.test(text) || /^(why|what|how|which|who)\b/i.test(text)) {
    return answer('answer', {
      reply: 'GPT Image 2 is for fiddly objects such as instruments, or three or more people. This one comes out well on FLUX.2 [dev], at a third of the price and less than half the wait.',
    });
  }
  // Only settings when nothing is left once the named values and filler words are taken out ("make it 16:9").
  const rest = lower
    .replace(/\b(1:1|3:4|4:3|9:16|16:9|2:3|3:2)\b/g, ' ')
    .replace(new RegExp(`\\b(${Object.keys(STYLE_WORDS).join('|')}|best|fast)\\b`, 'g'), ' ')
    .replace(/\b(make|it|switch|to|use|try|at|in|style|the|model|please|now|set|change|aspect|ratio|instead|a)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, '');
  if (Object.keys(settings).length > 0 && !photo && rest === '') return answer('settings', { reply: '' });
  const suggestions = ['Make it night', 'Try it at 16:9', 'Add a ship'];
  if (!photo && earlierPhotos.length > 0 && /\b(?:photo|picture) I sent\b|\bmy photo\b/i.test(text)) {
    return answer('edit', {
      prompt: `${text.replace(/\[[^\]]+\]/g, '').trim()}, keep everything else the same`,
      target: earlierPhotos[earlierPhotos.length - 1],
      suggestions,
      subject: '',
    });
  }
  const editWords = /^(make|add|turn|change|give|remove|put|now make|zoom|swap)\b/i;
  if (!photo && (forcedSet || /\b(directions|routes|options|takes|concepts|frames)\b/.test(lower))) {
    const brief = text
      .replace(/\[[^\]]+\]/g, '')
      .replace(/^(?:give me |show me |explore )?(?:two|three|four|a few|some|\d)?\s*(?:more\s+)?(?:directions|routes|options|takes|concepts|frames)\s*(?:for|on|of)?\s*/i, '')
      .trim();
    const subject = brief || (chosenRoute ? 'the same subject' : 'an image');
    const count = text.includes('[agent-one-route]') ? 1 : /\btwo\b|\b2\b/.test(lower) ? 2 : /\bfour\b|\b4\b/.test(lower) ? 4 : 3;
    const tags = text.match(/\[[^\]]+\]/g)?.filter((m) => !m.startsWith('[agent-')).join(' ') ?? '';
    const routes = chosenRoute
      ? [
          { name: 'Wide scene', idea: 'The whole setting, with room for a headline.', look: 'wide establishing shot' },
          { name: 'Close detail', idea: 'One texture, close enough to touch.', look: 'macro detail, shallow focus' },
          { name: 'In use', idea: 'A hand brings it into daily life.', look: 'candid lifestyle moment' },
          { name: 'From above', idea: 'A calm flat lay.', look: 'top-down flat lay' },
        ]
      : [
          { name: 'Quiet morning', idea: 'Soft light and empty space make it feel calm.', look: 'pale morning light, generous negative space' },
          { name: 'Bold graphic', idea: 'Flat colour blocks make it read from across the street.', look: 'flat colour blocks, hard shadows' },
          { name: 'Night market', idea: 'Warm lamps and a crowd make it feel alive.', look: 'warm lantern light, busy street at night' },
          { name: 'Paper cut', idea: 'Layered paper makes it feel handmade.', look: 'layered cut paper, soft studio light' },
        ];
    const paletteLine = content.match(/^Palette: ([^(\n]+?) \(lean on/m)?.[1] ?? null;
    return answer('directions', {
      reply: chosenRoute ? `Three frames of ${chosenRoute}.` : 'Three routes: one calm, one graphic, one busy.',
      suggestions: ['Three bolder routes', 'Try them at 16:9', 'Make them warmer'],
      directions: routes.slice(0, count).map((r, i) => ({
        name: r.name,
        idea: r.idea,
        prompt: `${subject}, ${r.look}${text.includes('[agent-unsafe-route]') && i === 1 ? ', nude figure study' : ''}${chosenRoute ? `, in the route ${chosenRoute}` : ''}${paletteLine ? `, ${paletteLine} palette` : ''}${tags ? ` ${tags}` : ''}`,
      })),
    });
  }
  if (openSet && !clicked && !photo && editWords.test(text.trim())) {
    // A change after a set nobody picked from: the route it names, or none.
    const nth = /\bfirst\b/.test(lower) ? 0 : /\bsecond\b/.test(lower) ? 1 : /\bthird\b/.test(lower) ? 2 : -1;
    return answer('edit', { prompt: `${text.replace(/\[[^\]]+\]/g, '').trim()}, keep everything else the same`, target: nth >= 0 ? (setIds[nth] ?? null) : null, suggestions, subject: '' });
  }
  if (photo || ((clicked || latest) && editWords.test(text.trim()))) {
    return answer('edit', {
      prompt: `${text.replace(/\[[^\]]+\]/g, '').trim()}, keep everything else the same${text.match(/\[[^\]]+\]/g)?.join(' ') ?? ''}`,
      target: text.includes('[agent-stranger]') ? 'someone-elses-image' : (clicked ?? latest),
      alternative: 'create',
      suggestions,
      subject: photo ? 'photo' : '',
      ...(photoShown ? { photo: 'a blue test card' } : {}),
    });
  }
  const markers = text.match(/\[[^\]]+\]/g)?.filter((m) => !m.startsWith('[agent-')).join(' ') ?? '';
  const words = text.replace(/\[[^\]]+\]/g, '').replace(/^now\s+/i, '').trim();
  // A thread with a moodboard: the prompt takes the board's palette, and the reply says so.
  const palette = content.match(/^Palette: ([^(\n]+?) \(lean on/m)?.[1] ?? null;
  const boardBits = palette ? { look: `, ${palette} palette`, said: `I used the board's palette: ${palette}.` } : null;
  if (results !== null) {
    if (text.includes('[agent-garbage-after-search]')) return 'I read the pages and I think a desert would look great.';
    const subject = words.replace(/,?\s*(?:in|with) the (?:aesthetics?|look|style) of .*$/i, '').trim();
    const traits = /hazy amber light/.test(results) ? 'vast pale desert, hazy amber light, monumental brutalist stone, wind-worn hooded robes' : 'muted palette';
    return answer('create', {
      prompt: `${subject}, ${traits}${markers ? ` ${markers}` : ''}`,
      reply: 'I used a pale desert palette, hazy amber light and monumental stone.',
      suggestions,
      subject: mockSubject(subject),
    });
  }
  const searchFor = canSearch && look ? `${look[1]} film visual style${text.match(/\[(search-[a-z-]+)\]/)?.[1] ? ` ${text.match(/\[(search-[a-z-]+)\]/)![1]}` : ''}` : null;
  return answer('create', {
    prompt: text.includes('[agent-unsafe]')
      ? `${words}, nude figure study`
      : `${words}, soft natural light, rich detail${chosenRoute ? `, in the route ${chosenRoute}` : ''}${boardBits?.look ?? ''}${markers ? ` ${markers}` : ''}`,
    alternative: latest ? 'edit' : null,
    reply: latest
      ? `A new image rather than an edit, since this isn't a change to the ${content.match(/^Latest image: image \S+ \("([^"]+)"/m)?.[1] ?? 'last image'}.`
      : (boardBits?.said ?? ''),
    suggestions,
    subject: mockSubject(words),
    ...(searchFor ? { search: searchFor } : {}),
    ...(text.includes('[agent-many]') ? { count: 4, prompts: [words, words, words, words] } : {}),
  });
}

/** Prompts whose classifier call has already failed once ([router-once]). */
const failedOnce = new Set<string>();

function defaultChat(body: Record<string, unknown>): Reply {
  const prompt = promptOf(body);
  const system = systemOf(body);
  const usage = { prompt_tokens: 240, completion_tokens: 60, total_tokens: 300 };
  if (prompt.includes('[router-down]') && system.includes('You check prompts')) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  // [router-once]: the classifier fails the first time it sees this prompt, then answers.
  if (prompt.includes('[router-once]') && system.includes('You check prompts') && !failedOnce.has(prompt)) {
    failedOnce.add(prompt);
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  if (prompt.includes('[agent-down]') && system.includes('You are the image agent')) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  if (prompt.includes('[read-down]') && system.includes('You read reference images')) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  if (prompt.includes('[critic-down]') && system.includes('You check an AI-made picture')) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  let content: string;
  if (system.includes('You are the image agent')) {
    content = fakeAgent(prompt);
  } else if (system.includes('You read reference images')) {
    // A reference on a moodboard: [unsafe] in the visitor's line marks it unsafe, [read-garbage] answers prose.
    content = prompt.includes('[read-garbage]')
      ? 'What a moody picture!'
      : JSON.stringify({ caption: 'Warm amber lamp light cutting through cold navy fog', tag: 'lighting', safe: !prompt.includes('[unsafe]') });
  } else if (system.includes('You read the writing in images')) {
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
    if (req.method === 'POST' && req.url === '/v1/chat/completions') return send(await chatHandler(body));
    send({ status: 404, body: { status: 'failure', message: 'not found' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    chats: () => requests.filter((r) => r.path === '/v1/chat/completions'),
    onChat(fn: typeof chatHandler) {
      chatHandler = fn;
    },
    reset() {
      requests.length = 0;
      chatHandler = defaultChat;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type MockSingular = Awaited<ReturnType<typeof startMockSingular>>;
