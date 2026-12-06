// Keyword feeds: casts that contain words, phrases or hashtags you pick. The networks have no
// search, so these watch casts as they arrive (plus the last half hour TabbyCats already has).
import type { Cast } from './api';
import { locale } from './i18n';

export const MAX_WORDS = 10; // and as many minus words

// Minus words ("-airdrop") hide casts that have them
export const isMinus = (w: string) => w.length > 1 && w.startsWith('-');
export const plusWords = (words: string[] = []) => words.filter((w) => !isMinus(w));
export const minusWords = (words: string[] = []) => words.filter(isMinus).map((w) => w.slice(1));

// "gm, #base,  Onchain summer, - airdrop" -> ['gm', '#base', 'onchain summer', '-airdrop']
export function cleanWords(input: string | string[]): string[] {
  const parts = Array.isArray(input) ? input : input.split(',');
  const out: string[] = [];
  for (const p of parts) {
    const w = String(p).trim().replace(/\s+/g, ' ').replace(/^-+\s*/, '-').toLowerCase().slice(0, 40);
    if (w && w !== '#' && w !== '-' && w !== '-#' && !out.includes(w)) out.push(w);
  }
  return [...plusWords(out).slice(0, MAX_WORDS), ...out.filter(isMinus).slice(0, MAX_WORDS)];
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whole words only: "gm" matches "gm!" and "#gm" but not "gmx"; "#gm" matches only the hashtag.
// (Except Japanese, Chinese and Korean words: those match anywhere.)
// Emoji match anywhere ("cat🐈" has 🐈), and ❤️ matches ❤ (the invisible "show as emoji" mark is ignored).
const VS16 = /\uFE0F/g;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
function wordsRegex(words: string[]): RegExp {
  const parts = words.map((raw) => {
    const w = raw.replace(VS16, '');
    // Japanese, Chinese and Korean don't put spaces between words (and Korean adds particles right
    // after them), so a word in those scripts counts anywhere: "エアドロップ" in "エアドロップ配布中"
    if (CJK.test(w)) return esc(w);
    // "$eth" not inside "x$eth"; "eth" still catches "$ETH" (a $ before it is fine)
    const starts = w.startsWith('$') ? '(?<![\\p{L}\\p{N}_$])' : /^[#\p{L}\p{N}_]/u.test(w) ? '(?<![\\p{L}\\p{N}_])' : '';
    const ends = /[\p{L}\p{N}_]$/u.test(w) ? '(?![\\p{L}\\p{N}_])' : '';
    return starts + esc(w) + ends;
  });
  return new RegExp(parts.join('|'), 'iu');
}

// Casts with any of the words and none of the minus words. With only minus words: everything else
// (a filtered Straight from Tap), when allIfNoWords.
export function keywordMatcher(words: string[], allIfNoWords = false): (c: Cast) => boolean {
  const plus = plusWords(words);
  const minus = minusWords(words);
  if (!plus.length && !(allIfNoWords && minus.length)) return () => false;
  const re = plus.length ? wordsRegex(plus) : null;
  const not = minus.length ? wordsRegex(minus) : null;
  return (c) => {
    const text = (c.text ?? '').replace(VS16, '');
    if (re && !re.test(text)) return false;
    // spam dresses words up as 𝗯𝗼𝗹𝗱 or ｆｕｌｌｗｉｄｔｈ letters: check the plain version too
    return !not || !(not.test(text) || not.test(text.normalize('NFKC')));
  };
}

// "a, b or c" · "a・b・c" · "a, b 또는 c", then "(not x, y)"
export const describeWords = (all: string[]) => {
  const words = plusWords(all);
  const minus = minusWords(all);
  if (!words.length) return !minus.length ? '' : locale === 'ja' ? `${minus.join('・')}を除く` : locale === 'ko' ? `${minus.join(', ')} 제외` : `not ${minus.join(', ')}`;
  const not = !minus.length ? '' : locale === 'ja' ? `（${minus.join('・')}を除く）` : locale === 'ko' ? ` (${minus.join(', ')} 제외)` : ` (not ${minus.join(', ')})`;
  return listWords(words) + not;
};
const listWords = (words: string[]) =>
  words.length <= 1
    ? words[0] ?? ''
    : locale === 'ja'
      ? words.join('・')
      : `${words.slice(0, -1).join(', ')}${locale === 'ko' ? ' 또는 ' : ' or '}${words[words.length - 1]}`;

// Hashtags in cast text: a # followed by a letter, not inside a word ("a#b") or a link.
export const HASHTAG = /(?<![\p{L}\p{N}_&/#])#([\p{L}_][\p{L}\p{N}_]{0,39})/gu;

// Tickers in cast text: $ETH, $DEGEN (a $ then a letter, up to 10 letters or digits; not $5 or a$b)
export const CASHTAG = /(?<![\p{L}\p{N}_$&/#])\$([A-Za-z][A-Za-z0-9]{0,9})(?![\p{L}\p{N}_])/gu;

// Tapping a hashtag (or $ticker) anywhere opens (or finds) a keyword feed for it
export const openHashtag = (tag: string) => window.dispatchEvent(new CustomEvent('tabbycats:hashtag', { detail: tag.toLowerCase() }));
