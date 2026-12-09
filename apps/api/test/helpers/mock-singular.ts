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
    // A character and a brand the mock can name; everything else has no names.
    named: [...(/\bmickey mouse\b/i.test(prompt) ? ['Mickey Mouse'] : []), ...(/\bnike\b/i.test(prompt) ? ['Nike'] : [])],
    note: 'mock',
  };
}

const STYLE_WORDS: Record<string, string> = { anime: 'anime', watercolour: 'watercolor', watercolor: 'watercolor', realistic: 'realistic', 'pixel art': 'pixel', 'oil painting': 'oil', comic: 'comic', neon: 'neon' };

/** An open brief, as the mock reads one: design work for something, with the look left to the agent. */
const OPEN_BRIEF = /^(?:an?\s+)?(?:poster|logo|label|flyer|menu|invitation|packaging|(?:book |album )?cover|ad)\s+for\b/i;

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
 * open set, a change edits the route it names ("the second one") or leaves the target null; a
 * message that is just a route's name carries out the change asked before it on that route.
 * Asking: while the state line says "Images per request: not asked yet", a message with [agent-ask]
 * (or one that starts "some ..." or "a few ...") gets the question about how many, with two answers.
 * The answer ("Just one", "Three to compare") then carries out the request before the question:
 * one image or a set of three, as takes of the photo when that request came with one.
 * Takes: a set asked for a change (a photo, or a change to the clicked or latest image) is takes of
 * it, each an edit. [agent-look] (or a message that starts "Look at") asks to look at the clicked or
 * latest image, and answers once shown; when the image is an edit and the one it was made from is
 * shown with it, the answer compares the two.
 * Offering: an open brief ("A poster for ...", "A logo for ...") with no photo, clicked image or chosen
 * route gets three routes with no question first, as rule 16 tells the real agent. [agent-offers] offers
 * them anywhere, so the tests can see the server turn down an offer it doesn't allow.
 * A set comes with a spec per route (the board's hex codes as its palette when a board is briefed),
 * and the second route as the one the agent would go with; [agent-no-pick] leaves the pick out.
 * [agent-ask-again] asks the question about how many even when the state line says it was asked.
 * Redo: when the clicked or latest image is "an edit of a marked area" and the message says the
 * change is "still" there or "not gone", the answer is an edit of it with "redo": true.
 * Removals: a marked message that says remove, erase or delete, and a redo of an image described
 * as "a removal", answer "erase": true; [agent-no-erase] leaves it out.
 * Tools: "upscale", "make it bigger", "cut it out" or "remove the background" answer an edit with
 * "tool" set; [agent-tool-word] names it the way a model might ("upscale_2x", "remove_background").
 * A cut-out that names one thing ("cut out just the mug", "only the woman") puts it in "keep".
 */
export function fakeAgent(content: string, system = ''): string {
  let text = content.match(/New message:\n<<<\n([\s\S]*?)\n>>>/)?.[1] ?? content;
  const results = content.match(/^Web search results for "[^"]*"[^\n]*\n<<<\n([\s\S]*?)\n>>>/m)?.[1] ?? null;
  const canSearch = /^Web search: available/m.test(content);
  const look = text.match(/\b(?:aesthetics?|look|style) of ([A-Z][\w']*(?: [A-Z][\w']*)*)/);
  const latest = content.match(/^Latest image: image (\S+)/m)?.[1] ?? null;
  const clicked = content.match(/^Clicked image: image (\S+)/m)?.[1] ?? null;
  const photo = /^Photo attached: yes/m.test(content);
  const photoShown = /^Photo attached: yes, shown below the message/m.test(content);
  const earlierPhotos = [...(content.match(/^Photos sent earlier: (.*)$/m)?.[1] ?? '').matchAll(/photo (photo-\d+) the visitor sent/g)].map((m) => m[1]);
  const marked = /^Marked area: /m.test(content);
  let forcedSet = /^The visitor chose: a set of directions/m.test(content);
  const countLine = content.match(/^Images per request: (.*)$/m)?.[1] ?? '';
  const canLook = /^Look: available/m.test(content);
  const shownId = content.match(/^Shown to you: (?:image|photo) (\S+)/m)?.[1] ?? null;
  // The visitor's message before this one, and the photo it came with.
  const before = [...content.matchAll(/^visitor(?: \(with photo (photo-\d+)[^)]*\)| \(with a photo\))?: (.*)$/gm)].pop() ?? null;
  // A photo an earlier request came with, when this message answers the question about it.
  let pendingPhoto: string | null = null;
  const said = text;
  if (countLine.startsWith('you asked already') && before && /^(just one|one|two|three|four)\b/i.test(text.trim())) {
    const n = /^two/i.test(text.trim()) ? 2 : /^three/i.test(text.trim()) ? 3 : /^four/i.test(text.trim()) ? 4 : 1;
    text = before[2].replace(/\[agent-ask\]/g, '').replace(/^(?:some|a few)\s+/i, '').trim();
    pendingPhoto = before[1] ?? null;
    if (n > 1) {
      forcedSet = true;
      text = `${text}${n === 2 ? ' [two]' : n === 4 ? ' [four]' : ''}`;
    }
  }
  const lower = text.toLowerCase();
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

  // A complaint about an edit of a marked area ("it is still there") redoes that area; [agent-redo-plain]
  // answers an ordinary edit instead, as the real agent did on 2026-12-06.
  const markedEdit = content.match(/^(?:Clicked|Latest) image: image (\S+) \([^\n]*; an edit of a marked area/m)?.[1] ?? null;
  if (!marked && !photo && markedEdit && /\bstill\b|\bnot (?:gone|removed)\b/i.test(text)) {
    return answer('edit', {
      prompt: 'plain background matching the rest of the image',
      target: markedEdit,
      reply: 'Doing that area again.',
      suggestions: ['Did anything else change?'],
      ...(text.includes('[agent-redo-plain]') ? {} : { redo: true }),
      // A redo of a removal is a removal again; [agent-no-erase] leaves that for the server to work out.
      ...(/; an edit of a marked area[^;\n]*, a removal/.test(content) && !text.includes('[agent-no-erase]') ? { erase: true } : {}),
    });
  }

  if (text.includes('[agent-look]') || /^look at\b/i.test(text.trim())) {
    if (shownId && /^Shown to you: .*the image that edit was made from/m.test(content)) return answer('answer', { reply: 'I compared the two: the change is there, and nothing else differs.' });
    if (shownId) return answer('answer', { reply: 'I looked at it: the picture came out as a soft gradient.' });
    if (canLook && (clicked ?? latest)) return answer('answer', { reply: 'I can only tell from its prompt.', look: clicked ?? latest });
  }
  // Upscale and cut out are tools (rule 19): an edit with "tool" and no prompt, on the clicked or latest image or the photo sent.
  const toolAsked = /\bupscale\b|\bmake it bigger\b|\bhigh res/i.test(text) ? 'upscale' : /\bcut (?:it |the \w+ )?out\b|\bremove the background\b|\btransparent background\b/i.test(text) ? 'cutout' : null;
  if (toolAsked && !marked && (photo || clicked || latest)) {
    const keep = toolAsked === 'cutout' ? text.match(/\b(?:just|only) the ([a-z ]+?)(?=[.,!?\[]|$)/i)?.[1]?.trim() : undefined;
    return answer('edit', {
      tool: text.includes('[agent-tool-word]') ? (toolAsked === 'upscale' ? 'upscale_2x' : 'remove_background') : toolAsked,
      ...(keep ? { keep: `only the ${keep}` } : {}),
      target: photo ? null : (clicked ?? latest),
      suggestions: ['Make it night', 'Try it at 16:9'],
      ...(photoShown ? { photo: 'a blue test card' } : {}),
    });
  }
  // An open brief gets routes on its own, before any question about how many (rule 16).
  const offers =
    !marked &&
    !forcedSet &&
    (text.includes('[agent-offers]') || (!photo && !clicked && !chosenRoute && !/^\d/.test(countLine) && OPEN_BRIEF.test(said.trim())));
  // MOCK_ASK_FIRST=1 (for clicking through locally) asks before the first image of every thread, as the real agent is told to.
  const askFirst = process.env.MOCK_ASK_FIRST === '1' && !/\?\s*$/.test(said) && !/\b(one|two|three|four|\d)\b/i.test(said);
  const asksAgain = said.includes('[agent-ask-again]') && countLine !== '';
  if ((countLine === 'not asked yet' || asksAgain) && !forcedSet && !offers && !marked && (asksAgain || said.includes('[agent-ask]') || /^(?:some|a few)\s/i.test(said.trim()) || askFirst)) {
    return answer('ask', {
      reply: text.includes('[agent-ask-bare]') ? '' : 'One image, or three to compare?',
      options: text.includes('[agent-ask-bare]') ? [] : ['Just one', 'Three to compare'],
      ...(photoShown ? { photo: 'a blue test card' } : {}),
    });
  }

  if (marked && !/\?\s*$/.test(text)) {
    // A marked edit: what the area should show, and whether it is about the thing at the marks.
    const spot = /\b(add|put|place)\b/i.test(text);
    const thing = text.match(/\b(?:this|the|that)\s+([a-z]+)/i)?.[1]?.toLowerCase() ?? null;
    const markers = text.match(/\[[^\]]+\]/g)?.filter((m) => !/^\[agent-(?:keeps|lists-caption)\]$/.test(m)).join(' ') ?? '';
    const words = text.replace(/\[[^\]]+\]/g, '').trim();
    // [agent-keeps] writes the prompt the real agent wrote on 2026-12-06: an instruction that names the thing
    // to erase and closes with what to keep, the image's caption included. [agent-lists-caption] also puts
    // that caption in "words", though the area is not to show it.
    const keeps = text.includes('[agent-keeps]');
    const said = [...words.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    return (
      'Here is my answer:\n```json\n' +
      JSON.stringify({
        action: 'edit',
        prompt: keeps
          ? `Replace the marked spot with plain cream paper matching the surrounding background and soft even daylight, fully erasing the faint grey translucent ${thing ?? 'detail'} shape. Keep the branch, the remaining leaves, the open blossom, the black ink line style, the composition and the caption "I brew, therefore I..." unchanged.${markers ? ` ${markers}` : ''}`
          : `${spot ? words.replace(/^(?:add|put|place)\s+/i, '').replace(/\s+(?:here|there)\b/i, '') : `a natural, well-formed ${thing ?? 'detail'}`}${markers ? ` ${markers}` : ''}`,
        words: text.includes('[agent-lists-caption]') ? ['I brew, therefore I...'] : said,
        target: clicked,
        settings: {},
        reply: spot ? 'Adding it in the marked spot.' : '',
        alternative: null,
        suggestions: ['Make it brighter', 'Add a shadow', 'Undo the change'],
        subject: '',
        // A message that only takes something away is a removal; [agent-no-erase] leaves that for the server to work out.
        ...(/\b(remove|erase|delete)\b/i.test(text) && !spot && !text.includes('[agent-no-erase]') ? { erase: true } : {}),
        area: text.includes('[agent-no-area]') ? undefined : spot ? 'spot' : 'object',
        object: spot || text.includes('[agent-no-area]') ? null : `${thing ?? 'detail'}${/sam-(fail|empty)/.exec(text)?.[0] ? ` ${/sam-(fail|empty)/.exec(text)![0]}` : ''}`,
      }) +
      '\n```'
    );
  }
  if (/\?\s*$/.test(text) || /^(why|what|how|which|who)\b/i.test(text)) {
    return answer('answer', {
      reply: 'GPT Image 2 is for fiddly objects such as instruments, or three or more people. This one comes out well on FLUX.2 [dev], in less than half the wait.',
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
  const wantsSet = forcedSet || /\b(directions|routes|options|takes|concepts|frames)\b/.test(lower) || /^(?:two|three|four)\s+posters\b/.test(lower);
  // [agent-ref] draws a new image from the photo sent, or the clicked or latest image, as a product
  // ([agent-ref-look]: for its look only), as rule 17 tells the real agent when it may.
  const canReference = /^17\. References:/m.test(system);
  const refId = canReference && text.includes('[agent-ref') ? (photo ? 'photo' : (clicked ?? latest)) : null;
  const reference = refId ? { id: refId, role: text.includes('[agent-ref-look]') ? 'look' : 'product' } : null;
  // What a set would change, when it is takes of a change: the photo, or the clicked or latest image.
  const changes = pendingPhoto ?? (!photo && !openSet && (clicked || latest) && editWords.test(text.trim()) ? (clicked ?? latest) : null);
  if (wantsSet && !marked && !reference && (photo || changes)) {
    const words = text.replace(/\[[^\]]+\]/g, '').replace(/,?\s*(?:in )?(?:two|three|four|a few)? ?takes\b/i, '').trim();
    const tags = text.match(/\[[^\]]+\]/g)?.filter((m) => !m.startsWith('[agent-') && !/^\[(two|four)\]$/.test(m)).join(' ') ?? '';
    const count = /\btwo\b|\b2\b/.test(lower) ? 2 : /\bfour\b|\b4\b/.test(lower) ? 4 : 3;
    const ways = [
      { name: 'Light touch', idea: 'The smallest change that does it.', how: 'subtly' },
      { name: 'Clear change', idea: 'The change is plain to see.', how: 'clearly' },
      { name: 'Bold change', idea: 'The change takes over the picture.', how: 'boldly' },
      { name: 'Dramatic', idea: 'Pushed as far as it goes.', how: 'dramatically' },
    ];
    return answer('directions', {
      target: photo ? null : changes,
      reply: 'Three takes: one light, one clear, one bold.',
      suggestions: ['Three bolder takes', 'Try them at 16:9', 'Make them warmer'],
      directions: ways.slice(0, count).map((w) => ({ name: w.name, idea: w.idea, prompt: `${words}, ${w.how}, keep everything else the same${tags ? ` ${tags}` : ''}` })),
      ...(text.includes('[agent-no-pick]') ? {} : { recommended: 2, why: 'The change is plain to see without taking over.' }),
      ...(photoShown ? { photo: 'a blue test card' } : {}),
    });
  }
  // One image after the question, for a request that came with a photo: an edit of that photo.
  if (pendingPhoto) {
    return answer('edit', { prompt: `${text.replace(/\[[^\]]+\]/g, '').trim()}, keep everything else the same`, target: pendingPhoto, suggestions, subject: '' });
  }
  if ((!photo || offers || reference) && (wantsSet || offers)) {
    const brief = text
      .replace(/\[[^\]]+\]/g, '')
      .replace(/^(?:give me |show me |explore )?(?:two|three|four|a few|some|\d)?\s*(?:more\s+)?(?:directions|routes|options|takes|concepts|frames)\s*(?:for|on|of)?\s*/i, '')
      .trim();
    const subject = brief || (chosenRoute ? 'the same subject' : 'an image');
    const count = text.includes('[agent-one-route]') ? 1 : /\btwo\b|\b2\b/.test(lower) ? 2 : /\bfour\b|\b4\b/.test(lower) ? 4 : 3;
    const tags = text.match(/\[[^\]]+\]/g)?.filter((m) => !m.startsWith('[agent-') && !/^\[(two|four)\]$/.test(m)).join(' ') ?? '';
    const routes = chosenRoute
      ? [
          { name: 'Wide scene', idea: 'The whole setting, with room for a headline.', look: 'wide establishing shot', palette: ['#E9E2D4', '#8A9A86', '#2F3B33'], light: 'Even daylight', layout: 'Wide, subject small, sky above' },
          { name: 'Close detail', idea: 'One texture, close enough to touch.', look: 'macro detail, shallow focus', palette: ['#D9C7A8', '#7A5C3E', '#2B2118'], light: 'Soft side light', layout: 'Macro, detail fills the frame' },
          { name: 'In use', idea: 'A hand brings it into daily life.', look: 'candid lifestyle moment', palette: ['#F2E8DC', '#C98B5E', '#3A2D26'], light: 'Warm window light', layout: 'Hand enters from the right' },
          { name: 'From above', idea: 'A calm flat lay.', look: 'top-down flat lay', palette: ['#EFEDE8', '#B8B2A6', '#4A4640'], light: 'Flat studio light', layout: 'Top down, objects on a grid' },
        ]
      : [
          { name: 'Quiet morning', idea: 'Soft light and empty space make it feel calm.', look: 'pale morning light, generous negative space', palette: ['#F4EFE6', '#CFDAD3', '#8FA89B', '#2F3B33'], light: 'Pale morning light, soft shadows', layout: 'Subject low, empty space above' },
          { name: 'Bold graphic', idea: 'Flat colour blocks make it read from across the street.', look: 'flat colour blocks, hard shadows', palette: ['#E4572E', '#F2C14E', '#1B1B1E', '#F7F3E8'], light: 'Hard noon sun, sharp shadows', layout: 'Centred, three flat colour blocks' },
          { name: 'Night market', idea: 'Warm lamps and a crowd make it feel alive.', look: 'warm lantern light, busy street at night', palette: ['#1A1423', '#C8553D', '#F2A65A', '#EDE3D0'], light: 'Warm lantern glow at night', layout: 'Busy street, subject in the foreground' },
          { name: 'Paper cut', idea: 'Layered paper makes it feel handmade.', look: 'layered cut paper, soft studio light', palette: ['#F6E7CB', '#DD9F6E', '#7A9E7E', '#3D405B'], light: 'Soft studio light, paper shadows', layout: 'Layers stacked front to back' },
        ];
    const paletteLine = content.match(/^Palette: ([^(\n]+?) \(lean on/m)?.[1] ?? null;
    // With a board, a route's spec keeps the board's own codes.
    const boardCodes = content.match(/^Palette as hex codes, darkest first: ([^(\n]+?) \(for a route/m)?.[1]?.split(/,\s*/) ?? null;
    const type = [...text.matchAll(/"([^"]+)"/g)].length > 0 ? 'Bold sans capitals' : 'none';
    return answer('directions', {
      reply: chosenRoute ? `Three frames of ${chosenRoute}.` : wantsSet ? 'Three routes: one calm, one graphic, one busy.' : 'Three routes to choose from: one calm, one graphic, one busy.',
      suggestions: ['Three bolder routes', 'Try them at 16:9', 'Make them warmer'],
      directions: routes.slice(0, count).map((r, i) => ({
        name: r.name,
        idea: r.idea,
        prompt: `${subject}, ${r.look}${text.includes('[agent-unsafe-route]') && i === 1 ? ', nude figure study' : ''}${chosenRoute ? `, in the route ${chosenRoute}` : ''}${paletteLine ? `, ${paletteLine} palette` : ''}${tags ? ` ${tags}` : ''}`,
        ...(text.includes('[agent-no-spec]') ? {} : { spec: { palette: boardCodes ?? r.palette, light: r.light, composition: r.layout, type } }),
      })),
      ...(text.includes('[agent-no-pick]') ? {} : { recommended: 2, why: `${routes[1].name} reads fastest for this brief.` }),
      ...(reference ? { reference } : {}),
      ...(photoShown ? { photo: 'an amber bottle' } : {}),
    });
  }
  // The routes of the latest set by name: a message that is just one of the names answers "Which one should change?".
  const setNames = [...setLine.matchAll(/route \d+ "([^"]*)" is image (\S+?)(?:;|$)/g)].map((m) => ({ name: m[1], id: m[2] }));
  const namedRoute = openSet && !clicked && !photo ? setNames.find((r) => r.name.toLowerCase() === text.trim().toLowerCase()) : undefined;
  if (namedRoute && before) {
    return answer('edit', { prompt: `${before[2].replace(/\[[^\]]+\]/g, '').trim()}, keep everything else the same`, target: namedRoute.id, suggestions: ['Make it night', 'Try it at 16:9', 'Add a ship'], subject: '' });
  }
  if (openSet && !clicked && !photo && editWords.test(text.trim())) {
    // A change after a set nobody picked from: the route it names, or none.
    const nth = /\bfirst\b/.test(lower) ? 0 : /\bsecond\b/.test(lower) ? 1 : /\bthird\b/.test(lower) ? 2 : -1;
    return answer('edit', { prompt: `${text.replace(/\[[^\]]+\]/g, '').trim()}, keep everything else the same`, target: nth >= 0 ? (setIds[nth] ?? null) : null, suggestions, subject: '' });
  }
  if (!reference && (photo || ((clicked || latest) && editWords.test(text.trim())))) {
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
    ...(reference ? { reference, ...(photoShown ? { photo: 'an amber bottle' } : {}) } : {}),
    ...(searchFor ? { search: searchFor } : {}),
    ...(text.includes('[agent-many]') ? { count: 4, prompts: [words, words, words, words] } : {}),
  });
}

/**
 * Canned checks of an image the agent made (apps/api/src/check.ts), chosen by markers in the
 * visitor's message. With none, the image is fine and the reply is left to the agent's first one.
 * [check-says]: fine, and the reply says what the image shows. [check-flaw]: the first check finds
 * the sign misspelled and names a fix, and the check of the fix finds it right. [check-flaw-twice]:
 * the fix is still wrong. [check-unfixable]: wrong, with no fix. [check-garbage]: prose, not JSON.
 * [check-slow-fix]: the fix asks fal for a slow render. [check-ghost]: a marked removal left an
 * outline, and the fix is the same removal again. The check of a fix is told no more fixes are
 * made, and then offers the fix as its first follow-up.
 */
export function fakeCheck(system: string, content: string): string {
  const said = content.match(/^The visitor's message:\n<<<\n([\s\S]*?)\n>>>/m)?.[1] ?? '';
  const subject = content.match(/^The image you made: image \S+ \("([^"]*)"\)/m)?.[1] ?? 'image';
  const isFix = /^The image you made: [^\n]*, a fix of image /m.test(content);
  const canFix = system.includes('the app makes the fix right away');
  if (said.includes('[check-garbage]')) return 'It looks lovely, well done!';
  const json = (o: Record<string, unknown>) => 'Here is my check:\n```json\n' + JSON.stringify({ suggestions: [], lang: 'en', ...o }) + '\n```';
  const flawed = said.includes('[check-flaw-twice]') || said.includes('[check-slow-fix]') || (said.includes('[check-flaw]') && !isFix);
  if (said.includes('[check-unfixable]')) return json({ ok: false, flaw: 'the cafe is missing', fix: '', reply: 'The cafe is missing from the sign.' });
  // A marked removal that left an outline: the area is drawn again as a removal.
  if (said.includes('[check-ghost]')) {
    return isFix
      ? json({ ok: true, reply: 'The tail is gone now.', suggestions: ['Make it night', 'Add a cat', 'Try it at 16:9'] })
      : json({ ok: false, flaw: 'a faint outline of the tail is still there', fix: 'plain grass matching the rest of the image', erase: true, reply: "A faint outline of the tail is still there, so I'm clearing it." });
  }
  if (flawed) {
    return json({
      ok: false,
      flaw: isFix ? 'the sign still reads OPNE' : 'the sign reads OPNE instead of OPEN',
      fix: `Correct the sign to read OPEN, keep everything else unchanged${said.includes('[check-slow-fix]') ? ' [slow:8000]' : ''}`,
      reply: canFix ? "The sign reads OPNE instead of OPEN, so I'm fixing it." : isFix ? 'The sign still reads OPNE.' : 'The sign reads OPNE instead of OPEN.',
      suggestions: canFix ? [] : ['Fix the spelling of OPEN', 'Make it night', 'Try it at 16:9'],
    });
  }
  if (isFix && said.includes('[check-flaw]')) return json({ ok: true, reply: 'Fixed: the sign now reads OPEN.', suggestions: ['Make it night', 'Add a cat', 'Try it at 16:9'] });
  if (said.includes('[check-says]')) return json({ ok: true, reply: `I checked it: it shows the ${subject}.`, suggestions: ['Make it night', 'Add a cat', 'Try it at 16:9'] });
  return json({ ok: true, reply: '' });
}

/**
 * Canned checks of a finished image by the critic (apps/api/src/review.ts), chosen by markers in what
 * was asked for. With none, the image is fine. [review-flaw]: the sign is misspelled, with a fix.
 * [review-flaw-one]: only the mock agent's "Bold graphic" route (flat colour blocks) is wrong, so a
 * set shows one flawed route among clean ones. [review-unfixable]: wrong, with no fix.
 * [review-garbage]: prose, not JSON.
 */
export function fakeReview(content: string): string {
  const asked = content.match(/<<<\n([\s\S]*?)\n>>>/)?.[1] ?? '';
  if (asked.includes('[review-garbage]')) return 'Looks great to me!';
  if (asked.includes('[review-flaw-one]')) {
    return asked.includes('flat colour blocks')
      ? JSON.stringify({ ok: false, flaw: 'the poster reads TAE instead of TEA', fix: 'Correct the word on the poster to read TEA, and everything else unchanged' })
      : JSON.stringify({ ok: true, flaw: '', fix: '' });
  }
  if (asked.includes('[review-flaw]')) return JSON.stringify({ ok: false, flaw: 'the sign reads OPNE instead of OPEN', fix: 'Correct the sign to read OPEN, and everything else unchanged' });
  if (asked.includes('[review-unfixable]')) return JSON.stringify({ ok: false, flaw: 'the cafe is missing', fix: '' });
  return 'Checked.\n```json\n{"ok": true, "flaw": "", "fix": ""}\n```';
}

/** Prompts whose classifier call has already failed once ([router-once]). */
const failedOnce = new Set<string>();

/** What the mock answers when a test has not set its own handler. */
export function defaultChat(body: Record<string, unknown>): Reply {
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
  const reviewing = system.includes('You check a picture an image model has just made');
  if (prompt.includes('[review-down]') && reviewing) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  const checking = system.includes('You made an image for the visitor');
  if (prompt.includes('[check-down]') && checking) {
    return { status: 503, body: { status: 'failure', message: 'upstream unavailable' } };
  }
  let content: string;
  if (checking) {
    content = fakeCheck(system, prompt);
  } else if (reviewing) {
    content = fakeReview(prompt);
  } else if (system.includes('You are the image agent')) {
    content = fakeAgent(prompt, system);
  } else if (system.includes('You read reference images')) {
    // A reference on a moodboard: [unsafe] in the visitor's line marks it unsafe, [read-garbage] answers prose.
    content = prompt.includes('[read-garbage]')
      ? 'What a moody picture!'
      : prompt.includes('[read-product]')
        ? JSON.stringify({ caption: 'Squat amber glass bottle with a cream paper label', tag: 'color', subject: 'product', safe: true })
        : JSON.stringify({ caption: 'Warm amber lamp light cutting through cold navy fog', tag: 'lighting', subject: 'none', safe: !prompt.includes('[unsafe]') });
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
