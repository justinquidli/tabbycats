// Keyword feeds: casts that contain words, phrases or hashtags you pick. The networks have no
// search, so these watch casts as they arrive (plus the last half hour TabbyCats already has).
import type { Cast } from './api';

export const MAX_WORDS = 10;

// "gm, #base,  Onchain summer" -> ['gm', '#base', 'onchain summer']
export function cleanWords(input: string | string[]): string[] {
  const parts = Array.isArray(input) ? input : input.split(',');
  const out: string[] = [];
  for (const p of parts) {
    const w = String(p).trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 40);
    if (w && w !== '#' && !out.includes(w)) out.push(w);
  }
  return out.slice(0, MAX_WORDS);
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Whole words only: "gm" matches "gm!" and "#gm" but not "gmx"; "#gm" matches only the hashtag.
export function keywordMatcher(words: string[]): (c: Cast) => boolean {
  if (!words.length) return () => false;
  const parts = words.map((w) => `(?<![\\p{L}\\p{N}_])${esc(w)}` + '(?![\\p{L}\\p{N}_])');
  const re = new RegExp(parts.join('|'), 'iu');
  return (c) => !!c.text && re.test(c.text);
}

export const describeWords = (words: string[]) =>
  words.length <= 1 ? words[0] ?? '' : `${words.slice(0, -1).join(', ')} or ${words[words.length - 1]}`;

// Hashtags in cast text: a # followed by a letter, not inside a word ("a#b") or a link.
export const HASHTAG = /(?<![\p{L}\p{N}_&/#])#([\p{L}_][\p{L}\p{N}_]{0,39})/gu;

// Tapping a hashtag anywhere opens (or finds) a keyword feed for it
export const openHashtag = (tag: string) => window.dispatchEvent(new CustomEvent('tabbycats:hashtag', { detail: tag.toLowerCase() }));
