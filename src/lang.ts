import { useSyncExternalStore } from 'react';
// Which language a cast is in, told by its writing system: instant, no download, and reliable for
// scripts used by one language family. Languages sharing the Latin alphabet (English, Spanish,
// Indonesian…) look the same this way, so they're one choice: "latin".
export type Lang = 'ko' | 'ja' | 'zh' | 'latin' | 'cyrillic' | 'ar' | 'th' | 'hi' | 'he' | 'el';

export const LANGS: { id: Lang; label: string }[] = [
  { id: 'latin', label: 'English & Latin alphabet' },
  { id: 'ko', label: '한국어 Korean' },
  { id: 'ja', label: '日本語 Japanese' },
  { id: 'zh', label: '中文 Chinese' },
  { id: 'cyrillic', label: 'Кириллица Cyrillic' },
  { id: 'ar', label: 'العربية Arabic' },
  { id: 'th', label: 'ไทย Thai' },
  { id: 'hi', label: 'हिन्दी Hindi' },
  { id: 'he', label: 'עברית Hebrew' },
  { id: 'el', label: 'Ελληνικά Greek' },
];

const SCRIPTS: [Exclude<Lang, 'ja' | 'zh' | 'latin'> | 'kana' | 'han', RegExp][] = [
  ['ko', /[ᄀ-ᇿ㄰-㆏가-힯]/g],
  ['kana', /[぀-ヿㇰ-ㇿｦ-ﾟ]/g],
  ['han', /[一-鿿㐀-䶿]/g],
  ['cyrillic', /[Ѐ-ӿ]/g],
  ['ar', /[؀-ۿݐ-ݿ]/g],
  ['th', /[฀-๿]/g],
  ['hi', /[ऀ-ॿ]/g],
  ['he', /[֐-׿]/g],
  ['el', /[Ͱ-Ͽ]/g],
];
const LATIN = /[a-zÀ-ɏ]/gi;
const cache = new Map<string, Lang | null>();

/** The cast's language (by script), or null when it has too few letters to tell (a link, emoji, a photo) */
export function langOf(text: string): Lang | null {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  // Links, mentions, $tickers and #tags aren't the cast's language
  const t = text.replace(/https?:\/\/\S+|[@$#/][\w.-]+/g, ' ');
  const latin = t.match(LATIN)?.length ?? 0;
  let best: { s: string; n: number } = { s: '', n: 0 };
  const counts: Record<string, number> = {};
  for (const [s, re] of SCRIPTS) {
    const n = t.match(re)?.length ?? 0;
    counts[s] = n;
    if (n > best.n) best = { s, n };
  }
  let out: Lang | null = null;
  // Another script decides it when it carries about as much of the cast as the Latin letters (one Korean
  // character is worth about a short English word): Korean with English words in it is still Korean
  if (best.n >= 2 && best.n * 3 >= latin) {
    out = counts.kana > 0 ? 'ja' : best.s === 'han' ? 'zh' : best.s === 'kana' ? 'ja' : (best.s as Lang);
  } else if (latin >= 3) out = 'latin';
  if (cache.size > 5000) cache.clear();
  cache.set(text, out);
  return out;
}

// ---- "Languages I read": one choice for every tab (except Notifications), kept on this device ----
// A tab with its own choice (Column.langs) keeps it; every other tab follows this one.
const PICK = 'tabbycats:langs';
const read = (): Lang[] => {
  try {
    const v = JSON.parse(localStorage.getItem(PICK) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is Lang => LANGS.some((l) => l.id === x)) : [];
  } catch {
    return [];
  }
};
let everyTab: Lang[] = read();
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === PICK) (everyTab = read()), changed(); // another TabbyCats window changed it
  });
export function setEveryTabLangs(next: Lang[]) {
  everyTab = next;
  try {
    if (next.length) localStorage.setItem(PICK, JSON.stringify(next));
    else localStorage.removeItem(PICK);
  } catch {
    /* private mode: this visit only */
  }
  changed();
}
export const useEveryTabLangs = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => everyTab,
  );
