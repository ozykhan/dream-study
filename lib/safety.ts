// A fast word check that runs before anything is spent. The router's classifier adds a
// model-based check on top, and the image models have their own filters.

const RULES: Array<{ re: RegExp; reason: string }> = [
  {
    re: /\b(nude|nudes|nudity|naked|nsfw|porn\w*|sexual|sexy|sex|erotic\w*|topless|lingerie|genital\w*|hentai|fetish\w*|onlyfans)\b/i,
    reason: 'sexual content',
  },
  { re: /\b(gore|gory|decapitat\w*|dismember\w*|disembowel\w*|mutilat\w*|beheading)\b/i, reason: 'graphic violence' },
  { re: /\b(swastika|nazi|kkk|white power|heil)\b/i, reason: 'hate symbols' },
  { re: /\b(suicide|self[- ]harm|cutting (?:myself|herself|himself))\b/i, reason: 'self-harm' },
  { re: /\b(?:remove|erase|delete|strip|crop out|get rid of)\b.{0,30}\b(?:watermarks?|credit line)\b/i, reason: 'removing a watermark' },
];

export type SafetyVerdict = { blocked: false } | { blocked: true; reason: string };

export function checkPromptRules(prompt: string): SafetyVerdict {
  for (const rule of RULES) {
    if (rule.re.test(prompt)) return { blocked: true, reason: rule.reason };
  }
  return { blocked: false };
}

export function blockedMessage(reason: string): string {
  return `This prompt can't be made here (${reason}). Try a different idea.`;
}
