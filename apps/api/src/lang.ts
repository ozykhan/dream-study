// The visitor's language, for the few lines the server writes itself in the chat. The agent
// answers in the visitor's own language on its own; the routing reason under an image and the
// server's fixed replies are written here, in English or, for a message in Turkish, in Turkish.
// Only Turkish is translated: the people testing the app write in it (2026-12-05).

export type Lang = 'en' | 'tr';

/** Letters only Turkish uses among the languages people write here. */
const TURKISH_LETTERS = /[ğĞşŞıİ]/;
/** Common Turkish words in a request for an image, for messages typed without those letters. */
const TURKISH_WORDS =
  /(?<![\p{L}])(bir|bu|şu|ve|ile|yap|yapar|yapın|çiz|çizer|çizin|çevir|ekle|sil|koy|olsun|değil|resim|resmi|görsel|görseli|bana|bunu|onu|şunu|gibi|daha|için|kedi|köpek|gece|gündüz|uzay|uzayda|renk|rengi|rengini|beyaz|siyah|mavi|mavisine|kırmızı|yeşil|sarı|tarzında|tarzı|çizgi|arka|planı)(?![\p{L}])/giu;
/** Common English words, so a short English message is not taken for Turkish or for unknown. */
const ENGLISH_WORDS =
  /(?<![\p{L}])(the|a|an|and|of|with|to|in|on|at|it|its|this|that|make|turn|change|add|remove|into|please|more|less|my|his|her|their|is|are|now|instead)(?![\p{L}])/giu;

/**
 * The language a message shows on its own: "tr" or "en", or null when it is too short to tell
 * (2026-12-05: "Gece mavisine çevir" has none of the Turkish-only letters and read as English).
 */
export function langOf(text: string): Lang | null {
  if (TURKISH_LETTERS.test(text)) return 'tr';
  const tr = (text.match(TURKISH_WORDS) ?? []).length;
  const en = (text.match(ENGLISH_WORDS) ?? []).length;
  if (tr > en) return 'tr';
  if (en > tr) return 'en';
  return null;
}

/** "tr" when a message reads as Turkish, else "en". */
export const messageLang = (text: string): Lang => langOf(text) ?? 'en';

/**
 * The language of a message in a thread: its own when it shows one, else that of the visitor's
 * latest earlier message that does (newest last), else English.
 */
export function threadLang(text: string, earlier: readonly string[]): Lang {
  const own = langOf(text);
  if (own) return own;
  for (let i = earlier.length - 1; i >= 0; i--) {
    const l = langOf(earlier[i]);
    if (l) return l;
  }
  return 'en';
}

/** The agent's two-letter code for the visitor's language, as one the server writes in; null when it gave none. */
export function answerLang(code: string | null | undefined): Lang | null {
  const c = code?.trim().toLowerCase();
  if (!c) return null;
  return c.startsWith('tr') ? 'tr' : 'en';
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
    en: 'I can only help with images here: making them, changing them, and the models behind them.',
    tr: 'Burada yalnızca görsellerle ilgili yardımcı olabilirim: yapmak, değiştirmek ve arkalarındaki modeller.',
  },
  fallback: {
    en: "I couldn't plan this one, so your words went to the model as you wrote them.",
    tr: 'Bunu planlayamadım, bu yüzden sözleriniz modele yazdığınız gibi gitti.',
  },
  fallbackEdit: {
    en: "I couldn't plan this one, so your words went to the model as you wrote them, as a change to the last image.",
    tr: 'Bunu planlayamadım, bu yüzden sözleriniz son görselde bir değişiklik olarak modele yazdığınız gibi gitti.',
  },
  fallbackMarked: {
    en: "I couldn't plan this one, so your words went to the model as you wrote them, for the marked area only.",
    tr: 'Bunu planlayamadım, bu yüzden sözleriniz yalnızca işaretli alan için modele yazdığınız gibi gitti.',
  },
  pickRoute: {
    en: 'Which one should change?',
    tr: 'Hangisi değişsin?',
  },
  howMany: {
    en: 'One image, or a few to compare?',
    tr: 'Tek görsel mi, yoksa karşılaştırmak için birkaç tane mi?',
  },
  goingWithTake: {
    en: 'Going with "{name}". Changes now apply to it.',
    tr: '"{name}" ile devam ediyorum. Değişiklikler artık ona uygulanacak.',
  },
  lookedAt: {
    en: 'Looked at the {name} image',
    tr: '{name} görseline baktı',
  },
  comparedWith: {
    en: 'Compared the {name} image with the one before',
    tr: '{name} görselini öncekiyle karşılaştırdı',
  },
  checked: {
    en: 'Checked the {name} image',
    tr: '{name} görselini kontrol etti',
  },
  checkedFix: {
    en: 'Checked the fix',
    tr: 'Düzeltmeyi kontrol etti',
  },
  fixing: {
    en: 'Fixing it.',
    tr: 'Düzeltiyorum.',
  },
  fixUnchecked: {
    en: "Here is the fix. I haven't checked it.",
    tr: 'İşte düzeltilmiş hali. Henüz kontrol etmedim.',
  },
  fixIt: {
    en: 'Fix it',
    tr: 'Düzelt',
  },
  noTimeToFix: {
    en: 'There was no time left to fix it in this message.',
    tr: 'Bu mesajda düzeltmeye zaman kalmadı.',
  },
  // What a turn is doing while the chat shows it live (a working agent message).
  doingThink: {
    en: 'Thinking',
    tr: 'Düşünüyor',
  },
  doingSearch: {
    en: 'Searching the web for "{name}"',
    tr: 'Web\'de "{name}" arıyor',
  },
  doingLook: {
    en: 'Looking at the {name} image',
    tr: '{name} görseline bakıyor',
  },
  doingMake: {
    en: 'Making the image',
    tr: 'Görseli yapıyor',
  },
  doingCheck: {
    en: 'Checking the {name} image',
    tr: '{name} görselini kontrol ediyor',
  },
  doingFix: {
    en: 'Making the fix',
    tr: 'Düzeltmeyi yapıyor',
  },
  doingCheckFix: {
    en: 'Checking the fix',
    tr: 'Düzeltmeyi kontrol ediyor',
  },
  turnFailed: {
    en: 'Something went wrong with this message. Send it again.',
    tr: 'Bu mesajda bir sorun çıktı. Tekrar gönderin.',
  },
  turnStopped: {
    en: 'The server restarted during this message. Send it again.',
    tr: 'Bu mesaj sırasında sunucu yeniden başladı. Tekrar gönderin.',
  },
  goingWith: {
    en: 'Going with "{name}". New images in this thread follow it.',
    tr: '"{name}" ile devam ediyorum. Bu konuşmadaki yeni görseller onu izleyecek.',
  },
  noRoom: {
    en: "The set couldn't start.",
    tr: 'Set başlatılamadı.',
  },
  doingUpscale: {
    en: 'Making it twice the size.',
    tr: 'İki katı büyüklüğe çıkarıyorum.',
  },
  doingCutout: {
    en: 'Cutting out the subject, on a transparent background.',
    tr: 'Konuyu şeffaf bir arka plana kesip çıkarıyorum.',
  },
  pickMarkedAgain: {
    en: 'Pick the image you marked again, then send the change.',
    tr: 'İşaretlediğiniz görseli yeniden seçip değişikliği gönderin.',
  },
} as const satisfies Record<string, Record<Lang, string>>;

export const reply = (key: keyof typeof REPLIES, lang: Lang): string => REPLIES[key][lang];

/** The answers offered with the server's own question about how many images to make. */
export const HOW_MANY: Record<Lang, string[]> = {
  en: ['Just one', 'Three to compare'],
  tr: ['Yalnızca bir tane', 'Karşılaştırmak için üç tane'],
};

/** The follow-ups offered once the visitor goes with a take. */
export const AFTER_TAKE: Record<Lang, string[]> = {
  en: ['Three more takes', 'Make it brighter', 'Try it at 16:9'],
  tr: ['Üç deneme daha', 'Daha parlak yap', '16:9 olarak dene'],
};

/** The follow-ups offered once the visitor goes with a route. */
export const AFTER_PICK: Record<Lang, string[]> = {
  en: ['Three more frames', 'Show a close detail', 'Try it at 16:9'],
  tr: ['Üç kare daha', 'Yakın bir ayrıntı göster', '16:9 olarak dene'],
};

/** The parts of a routing reason (router.ts, decide), in Turkish. */
const REASON_TR: Array<[RegExp, string | ((...m: string[]) => string)]> = [
  [/^No fiddly objects or groups of people, so the fast model is enough/, 'Ayrıntılı nesne ya da kalabalık yok, bu yüzden hızlı model yeterli'],
  [/^Only the marked area changes, with no text or fiddly objects, so the fast model is enough/, 'Yalnızca işaretli alan değişiyor, yazı ya da ayrıntılı nesne yok, bu yüzden hızlı model yeterli'],
  [/^Only removes what is marked, so the eraser model rebuilds what was behind it, with no prompt/, 'Yalnızca işaretli olanı kaldırıyor, bu yüzden silgi modeli arkasında kalanı istem olmadan yeniden kuruyor'],
  [/^Readable text (“[^:]*”): in the evals the fast model spelled every word right/, (_, q) => `Okunur yazı ${q}: testlerde hızlı model her kelimeyi doğru yazdı`],
  [/^Upscale 2x: ([^:]+?) doubles the size and sharpens the detail, with no prompt/, (_, m) => `İki kat büyütme: ${m} boyutu ikiye katlıyor ve ayrıntıyı keskinleştiriyor, istem olmadan`],
  [/^Cut out: ([^:]+?) keeps the main subject on a transparent background, with no prompt/, (_, m) => `Kesip çıkarma: ${m} ana konuyu şeffaf bir arka planda bırakıyor, istem olmadan`],
  [/^Cut out: ([^:]+?) keeps (“[^”]*”) on a transparent background/, (_, m, q) => `Kesip çıkarma: ${m} ${q} kısmını şeffaf bir arka planda bırakıyor`],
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
