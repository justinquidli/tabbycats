// Translating a cast into the reader's language, only when asked (the "Translate" link under a cast in
// another language). Desktop Chrome's built-in translator does it on the device when it already has the
// language pair; everywhere else the Worker does (worker/translate.js), with the translation cached there.
import { type Cast, getProfile } from './api';
import { type Lang, langOf } from './lang';
import { type Locale, locale } from './i18n';

// The language a cast is in, when it isn't the reader's (by writing system, so Latin-alphabet
// languages count as English for an English reader)
// For an English reader, Vietnamese and other Latin-alphabet languages are foreign; for Japanese and
// Korean readers, everything not in their own language is
const MINE: Record<Locale, Lang[]> = { en: ['en'], ja: ['ja'], ko: ['ko'] };
export function foreign(text: string): Lang | null {
  const l = text ? langOf(text) : null;
  return l && !MINE[locale].includes(l) ? l : null;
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
const BCP: Partial<Record<Lang, string>> = { ja: 'ja', ko: 'ko', zh: 'zh', vi: 'vi', en: 'en', ar: 'ar', th: 'th', hi: 'hi', he: 'he', el: 'el' };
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
