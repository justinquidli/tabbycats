// The Cats feed: casts that mention cats in words or emoji, plus everything in the cat channels.
// There's no search on the networks, so text matches only arrive live; the channels also load history.
import type { Cast } from './api';

// Checked Nov 2026: the only cat channels still posting. (Most others went quiet in 2024–25.)
export const CAT_CHANNELS = [
  'chain://eip155:7777777/erc721:0x038adac316a87c29c3acc8641e1d8320bb0144c2', // /cats
  'https://warpcast.com/~/channel/catwalk',
];

// Whole words only, so "catch", "category" and "concat" stay out.
const WORDS =
  /(^|[^\p{L}\p{N}_])(cats?|kitty|kitties|kittens?|kitteh|meow+s?|meowing|purr+s?|purring|feline|felines|tabby|tabbies|caturday|catto|catnip)(?=$|[^\p{L}\p{N}_])/iu;
const EMOJI = /🐈|🐱|😺|😸|😹|😻|😼|😽|🙀|😿|😾/u;

export function isCatCast(c: Cast): boolean {
  if (c.parentUrl && CAT_CHANNELS.includes(c.parentUrl)) return true;
  return !!c.text && (EMOJI.test(c.text) || WORDS.test(c.text));
}
