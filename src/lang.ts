import { useSyncExternalStore } from 'react';
// Which language a cast is in, told by its writing system: instant, no download, and reliable for
// scripts used by one language family. The Latin alphabet is split three ways without any AI:
//  - Vietnamese has letters of its own (ơ ư ạ ế ộ…), so it's told apart at any length;
//  - English vs other Latin-alphabet languages (Spanish, Indonesian, Tagalog…) by how many everyday
//    English words a cast has. Short casts (under 6 words) can't be told apart, so they count as English.
export type Lang = 'ko' | 'ja' | 'zh' | 'en' | 'vi' | 'xlatin' | 'cyrillic' | 'ar' | 'th' | 'hi' | 'he' | 'el';

export const LANGS: { id: Lang; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'vi', label: 'Tiếng Việt Vietnamese' },
  { id: 'xlatin', label: 'Other Latin alphabet' },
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

const SCRIPTS: [Exclude<Lang, 'ja' | 'zh' | 'en' | 'vi' | 'xlatin'> | 'kana' | 'han', RegExp][] = [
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
const LATIN = /[a-zÀ-ɏ\u1EA0-\u1EF9]/gi;
// Vietnamese-only letters: ơ ư and the stacked-accent vowels (Unicode's Vietnamese block)
const VIET = /[ơưƠƯ\u1EA0-\u1EF9]/g;
// Everyday English words (and Farcaster shorthand): a Latin-alphabet cast with hardly any is another language
const ENGLISH = new Set(
  ('the a an and or but if of to in on at for with from by as is are was were be been am it its this that these those ' +
    'i you he she we they me my your our their him her us them not no yes do does did have has had will would can could ' +
    'just so what who how why when where all some any more most very too also there here about up out get got like new ' +
    "one now then than only into over after before back good great love thanks thank today time day people im i'm it's " +
    "don't dont can't cant you're youre that's thats gonna want need know think see look make go going really much " +
    'gm gn lfg ser wen moon degen szn based af ngmi wagmi fren frens lol lmao ngl fr tbh imo bro anon pump dump ape rekt alpha bullish bearish').split(' '),
);
export function notEnglish(text: string): boolean {
  const words = text
    .replace(/https?:\/\/\S+|[@$#/][\w.-]+/g, ' ')
    .toLowerCase()
    .match(/[\p{L}']+/gu);
  if (!words || words.length < 6) return false;
  return words.filter((w) => ENGLISH.has(w)).length / words.length < 0.12;
}
// Choices saved before English, Vietnamese and other Latin languages were split: "latin" meant all three
export const upgradeLangs = (list: string[]): Lang[] => [...new Set(list.flatMap((l) => (l === 'latin' ? ['en', 'vi', 'xlatin'] : [l])))].filter((x): x is Lang => LANGS.some((l) => l.id === x));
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
  } else if (latin >= 3) out = (t.match(VIET)?.length ?? 0) >= 2 ? 'vi' : notEnglish(t) ? 'xlatin' : 'en';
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
    return Array.isArray(v) ? upgradeLangs(v.filter((x) => typeof x === 'string')) : [];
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
/** The languages picked for every tab (outside React) */
export const everyTabLangs = () => everyTab;
// Shared lists name languages with standard tags (BCP 47) so any app can match them: a language's own code,
// or for our script groups, "undetermined language in this script"
const TAGS: Partial<Record<Lang, string>> = { xlatin: 'und-Latn', cyrillic: 'und-Cyrl' };
export const langTag = (l: Lang) => TAGS[l] ?? l;
export const langFromTag = (tag: string): Lang | undefined => {
  const l = (Object.entries(TAGS).find(([, v]) => v === tag)?.[0] ?? tag) as Lang;
  return LANGS.some((x) => x.id === l) ? l : undefined;
};
export const useEveryTabLangs = () =>
  useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => everyTab,
  );
