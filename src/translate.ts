// Translating a cast into the reader's language, only when asked (the "Translate" link under a cast in
// another language). Desktop Chrome's built-in translator does it on the device when it already has the
// language pair; everywhere else the Worker does (worker/translate.js), with the translation cached there.
import { type Cast, getProfile } from './api';
import { type Lang, langOf } from './lang';
import { type Locale, locale } from './i18n';

// The language a cast is in, when it isn't the reader's (by writing system, so Latin-alphabet
// languages count as English for an English reader)
const MINE: Record<Locale, Lang> = { en: 'latin', ja: 'ja', ko: 'ko' };
export function foreign(text: string): Lang | null {
  const l = text ? langOf(text) : null;
  if (l === 'latin' && locale === 'en') return notEnglish(text) ? 'latin' : null;
  return l && l !== MINE[locale] ? l : null;
}

// Dutch, Spanish, French… share English's alphabet, so for an English reader a Latin-alphabet cast
// counts as foreign when hardly any of its words are everyday English ones. Short casts ("gm frens",
// "wagmi ser") are left alone: too few words to tell, and mostly shorthand anyway.
const ENGLISH = new Set(
  ('the a an and or but if of to in on at for with from by as is are was were be been am it its this that these those ' +
    'i you he she we they me my your our their him her us them not no yes do does did have has had will would can could ' +
    'just so what who how why when where all some any more most very too also there here about up out get got like new ' +
    "one now then than only into over after before back good great love thanks thank today time day people im i'm it's " +
    "don't dont can't cant you're youre that's thats gonna want need know think see look make go going really much " +
    // Farcaster and crypto shorthand reads as English too
    'gm gn lfg ser wen moon degen szn based af ngmi wagmi fren frens lol lmao ngl fr tbh imo bro anon pump dump ape rekt alpha bullish bearish').split(' '),
);
function notEnglish(text: string): boolean {
  const words = text
    .replace(/https?:\/\/\S+|[@$#/][\w.-]+/g, ' ')
    .toLowerCase()
    .match(/[\p{L}']+/gu);
  if (!words || words.length < 6) return false;
  const hits = words.filter((w) => ENGLISH.has(w)).length;
  return hits / words.length < 0.12;
}

// The cast's text with mentions written in ("@name"), so the translation keeps them
async function plainText(cast: Cast): Promise<string> {
  if (!cast.mentions.length) return cast.text;
  const bytes = new TextEncoder().encode(cast.text);
  const dec = new TextDecoder();
  const names = await Promise.all(cast.mentions.map((fid) => getProfile(cast.network, fid).then((p) => (p.username ? `@${p.username}` : `@${fid}`), () => `@${fid}`)));
  let out = '';
  let last = 0;
  cast.mentionsPositions.forEach((pos, i) => {
    out += dec.decode(bytes.slice(last, pos)) + names[i];
    last = pos;
  });
  return out + dec.decode(bytes.slice(last));
}

// Chrome's Translator API, only for a pair it has already downloaded (no waiting on a download)
const BCP: Partial<Record<Lang, string>> = { ja: 'ja', ko: 'ko', zh: 'zh', ar: 'ar', th: 'th', hi: 'hi', he: 'he', el: 'el' };
async function onDevice(text: string, from: Lang): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const T = (globalThis as any).Translator;
  const sourceLanguage = BCP[from];
  if (!T || !sourceLanguage) return null;
  try {
    const pair = { sourceLanguage, targetLanguage: locale };
    if ((await T.availability(pair)) !== 'available') return null;
    const tr = await T.create(pair);
    return String(await tr.translate(text));
  } catch {
    return null;
  }
}

const done = new Map<string, string>();
// onText: the translation so far, as it streams in from the Worker
export async function translateCast(cast: Cast, from: Lang, onText?: (text: string) => void): Promise<string> {
  const key = `${locale}:${cast.hash}`;
  const hit = done.get(key);
  if (hit) return hit;
  const text = await plainText(cast);
  let out = await onDevice(text, from);
  if (!out) {
    const res = await fetch('/api/translate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, to: locale }) });
    if (!res.ok) throw new Error(res.status === 429 ? 'busy' : 'failed');
    if ((res.headers.get('content-type') ?? '').includes('application/json')) {
      // already translated (cached): the whole thing at once
      const d = await res.json().catch(() => ({}));
      if (typeof d.text !== 'string') throw new Error('failed');
      out = d.text as string;
    } else {
      const reader = res.body!.getReader();
      const dec = new TextDecoder();
      out = '';
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        out += dec.decode(value, { stream: true });
        onText?.(out.replace(/<\/?post>/gi, '').trimStart());
      }
      out = out.replace(/<\/?post>/gi, '').trim();
      if (!out) throw new Error('failed');
    }
  }
  done.set(key, out);
  return out;
}
