// The visitor's language, for the few lines the server writes itself in the chat. The agent
// answers in the visitor's own language on its own; the routing reason under an image and the
// server's fixed replies are written here, in English or, for a message in Turkish, in Turkish.
// Only Turkish is translated: the people testing the app write in it (2026-12-05).

export type Lang = 'en' | 'tr';

/** Letters only Turkish uses among the languages people write here. */
const TURKISH_LETTERS = /[ğĞşŞıİ]/;
/** Common Turkish words in a request for an image, for messages typed without those letters. */
const TURKISH_WORDS = /(?<![\p{L}])(bir|bu|şu|ve|ile|yap|yapar|yapın|çiz|çizer|çizin|olsun|değil|resim|resmi|görsel|görseli|bana|bunu|şunu|gibi|daha|için|kedi|köpek)(?![\p{L}])/giu;

/** "tr" when a message reads as Turkish, else "en". */
export function messageLang(text: string): Lang {
  if (TURKISH_LETTERS.test(text)) return 'tr';
  const words = text.match(TURKISH_WORDS) ?? [];
  return words.length >= 2 ? 'tr' : 'en';
}

/** The server's own chat replies, in each language. */
export const REPLIES = {
  stillRendering: {
    en: 'That image is still rendering. Send the change again once it is done.',
    tr: 'O görsel hâlâ hazırlanıyor. Bittiğinde değişikliği yeniden gönderin.',
  },
  editsOff: {
    en: 'Photo edits are off on this server, so I can only make new images.',
    tr: 'Bu sunucuda fotoğraf düzenleme kapalı, bu yüzden yalnızca yeni görsel yapabilirim.',
  },
  editsUsedUp: {
    en: "Today's image budget has too little left for an edit, so I can only make new images until it resets at 00:00 UTC.",
    tr: 'Bugünün görsel bütçesinde bir düzenleme için yeterli pay kalmadı. 00:00 UTC’de sıfırlanana kadar yalnızca yeni görsel yapabilirim.',
  },
  outOfScope: {
    en: 'I can only help with images here: making them, changing them, and the models and costs behind them.',
    tr: 'Burada yalnızca görsellerle ilgili yardımcı olabilirim: yapmak, değiştirmek, arkalarındaki modeller ve maliyetler.',
  },
  fallback: {
    en: "I couldn't plan this one, so your words went to the model as you wrote them.",
    tr: 'Bunu planlayamadım, bu yüzden sözleriniz modele yazdığınız gibi gitti.',
  },
  fallbackMarked: {
    en: "I couldn't plan this one, so your words went to the model as you wrote them, for the marked area only.",
    tr: 'Bunu planlayamadım, bu yüzden sözleriniz yalnızca işaretli alan için modele yazdığınız gibi gitti.',
  },
  pickMarkedAgain: {
    en: 'Pick the image you marked again, then send the change.',
    tr: 'İşaretlediğiniz görseli yeniden seçip değişikliği gönderin.',
  },
} as const satisfies Record<string, Record<Lang, string>>;

export const reply = (key: keyof typeof REPLIES, lang: Lang): string => REPLIES[key][lang];

/** The parts of a routing reason (router.ts, decide), in Turkish. */
const REASON_TR: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  [/^No fiddly objects or groups of people, so the fast model is enough/, 'Ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli'],
  [/^Only the marked area changes, with no text or fiddly objects, so the fast model is enough/, 'Yalnızca işaretli alan değişiyor, yazı ya da ayrıntılı nesne yok, bu yüzden hızlı model yeterli'],
  [/^Readable text (“[^:]*”): in the evals the fast model spelled every word right/, (_, q) => `Okunur yazı ${q}: testlerde hızlı model her kelimeyi doğru yazdı`],
  [/^Readable text: /, 'Okunur yazı: '],
  [/^Specific object: /, 'Ayrıntılı nesne: '],
  [/^A crowd with their own details/, 'Her biri ayrı ayrıntılı bir kalabalık'],
  [/^(\d+) people with their own details/, (_, n) => `Her biri ayrı ayrıntılı ${n} kişi`],
];

function reasonPartTr(reason: string): string {
  for (const [re, to] of REASON_TR) {
    const m = reason.match(re);
    if (m) return typeof to === 'string' ? reason.replace(re, to) : reason.replace(re, to(...(m as unknown as string[])));
  }
  return reason;
}

const lowerFirst = (s: string) => (/^[A-ZÇĞİÖŞÜ][a-zçğıöşü]/.test(s) ? s.charAt(0).toLocaleLowerCase('tr') + s.slice(1) : s);
const upperFirst = (s: string) => (s ? s.charAt(0).toLocaleUpperCase('tr') + s.slice(1) : s);

/** A routing reason in the visitor's language. Anything it doesn't know stays in English. */
export function reasonIn(reason: string | null, lang: Lang | null | undefined): string | null {
  if (!reason || lang !== 'tr') return reason;
  const rulesOnly = ' (rules only: the classifier did not answer)';
  let rest = reason;
  let tail = '';
  if (rest.endsWith(rulesOnly)) {
    rest = rest.slice(0, -rulesOnly.length);
    tail = ' (yalnızca kurallar: sınıflandırıcı yanıt vermedi)';
  }
  const agrees = rest.match(/^Your pick\. Auto agrees \((.*)\)$/);
  if (agrees) return `Model sizin seçiminiz. Otomatik de aynısını seçerdi (${lowerFirst(reasonPartTr(upperFirst(agrees[1])))})${tail}`;
  const other = rest.match(/^Your pick\. Auto would use (.+?) \((.*)\)$/);
  if (other) return `Model sizin seçiminiz. Otomatik olsa ${other[1]} kullanılırdı (${lowerFirst(reasonPartTr(upperFirst(other[2])))})${tail}`;
  return `${reasonPartTr(rest)}${tail}`;
}
