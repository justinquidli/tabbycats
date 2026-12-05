// The Cats feed: casts that mention cats in words or emoji, photos with cats in them, plus
// everything in the cat channels.
// There's no search on the networks, so text matches only arrive live; the channels also load history.
import { useEffect, useMemo, useState } from 'react';
import type { Cast } from './api';
import { isStickerUrl, stickerPackOf } from './stickers';

// Checked Nov 2026: the only cat channels still posting. (Most others went quiet in 2024–25.)
export const CAT_CHANNELS = [
  'chain://eip155:7777777/erc721:0x038adac316a87c29c3acc8641e1d8320bb0144c2', // /cats
  'https://warpcast.com/~/channel/catwalk',
];

// Whole words only, so "catch", "category" and "concat" stay out. English, then the big languages on the
// networks: Spanish/Portuguese, Italian, French (not "chat": that's English too), German, Dutch, Polish,
// Russian, Turkish, Indonesian, Vietnamese.
const WORDS = new RegExp(
  '(^|[^\\p{L}\\p{N}_])(' +
    [
      'cats?|kitty|kitties|kittens?|kitteh|meow+s?|meowing|purr+s?|purring|feline|felines|tabby|tabbies|caturday|catto|catnip',
      'gat[oa]s?|gatit[oa]s?|gatinh[oa]s?|miau+', // Spanish, Portuguese
      'gatt[oi]|gattin[oi]|gattina|gattine|micio|miao+', // Italian
      'chaton|chatons|minou|miaou', // French (not "chatte": slang)
      'katzen?|kätzchen|mieze', // German (not "Kater": also a hangover)
      'poes|poezen|katten', // Dutch
      'kot|koty|kotek|kotki|kici', // Polish
      'кот|коты|котик|котики|кошка|кошки|котёнок|котенок|мяу', // Russian
      'kedi|kediler|kedicik|miyav', // Turkish
      'kucing', // Indonesian
      'mèo', // Vietnamese
    ].join('|') +
    ')(?=$|[^\\p{L}\\p{N}_])',
  'iu',
);
// Scripts written without spaces between words: the cat words themselves (Japanese, Chinese, Korean,
// Thai, Hindi, Arabic)
const SCRIPTS = /猫|貓|喵|ねこ|ネコ|にゃん|ニャン|にゃー|ニャー|고양이|야옹|냥이|แมว|बिल्ली|قطة|قطط/u;
const EMOJI = /🐈|🐱|😺|😸|😹|😻|😼|😽|🙀|😿|😾/u;
// Cats drawn in text: ᓚᘏᗢ, ᓚ₍ ^. .^₎
const TEXT_ART = /ᓚᘏᗢ|ᗢᘏᓗ|ᓚ₍/u;
// Fancy letters back to plain ones before matching: ᵐᵉᵒʷ, ｃａｔ and 𝓬𝓪𝓽 (Unicode's own folding), and
// small caps ᴍᴇᴏᴡ (which it leaves alone)
const SMALL_CAPS: Record<string, string> = Object.fromEntries([...'ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ'].map((ch, i) => [ch, 'abcdefghijklmnoprstuvwyz'[i]]));
const plain = (text: string) => text.normalize('NFKC').replace(/[ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢ]/gu, (ch) => SMALL_CAPS[ch] ?? ch);
const catText = (text: string) => {
  const t = plain(text);
  return WORDS.test(t) || SCRIPTS.test(t) || TEXT_ART.test(t);
};

// TabbyCats' own stickers are all cats
const TABBYCATS_STICKER = /^https:\/\/(www\.)?tabbycats?\.party\/stickers\/tabbycats\//i;
// Other packs count when their link says cat: Stabby Cats, Le Chat, kitty, neko, gato… (same rule on the
// server, worker/stickeruse.js)
const CAT_PACK = /(^|[^a-z])(cats?|kitty|kitties|kittens?|chat|chats|chaton|neko|gat[oa]s?|katzen?|meow)([^a-z]|$)/i;
export const isCatPack = (manifest: string) => {
  try {
    return CAT_PACK.test(decodeURIComponent(new URL(manifest).pathname));
  } catch {
    return false;
  }
};
const catSticker = (url: string, known?: Record<string, string>) => {
  if (!isStickerUrl(url) && !known?.[url.split('#')[0]]) return false;
  const pack = stickerPackOf(url) ?? known?.[url.split('#')[0]];
  return !!pack && isCatPack(pack);
};

/** `known`: sticker images from the public packs (image link -> pack), for stickers whose link doesn't name their pack */
export function isCatCast(c: Cast, known?: Record<string, string>): boolean {
  if (c.parentUrl && CAT_CHANNELS.includes(c.parentUrl)) return true;
  if (c.embeds.some((e) => e.url && (TABBYCATS_STICKER.test(e.url) || catSticker(e.url, known)))) return true;
  return !!c.text && (EMOJI.test(c.text) || catText(c.text));
}

// The cat animal emoji; the cat faces (😿 😹 😻…) are moods, not someone pointing at a cat
const ANIMAL_EMOJI = /🐈|🐱/u;
/** Does this cast actually call something a cat (words, 🐈, 🐱, or posted in a cat channel)? A bare 😿 or a
 *  cat sticker in reply to a sad screenshot isn't about the picture. */
export const talksAboutCats = (c: Cast) =>
  (!!c.parentUrl && CAT_CHANNELS.includes(c.parentUrl)) || (!!c.text && (ANIMAL_EMOJI.test(c.text) || catText(c.text)));

// ── Photos ──────────────────────────────────────────────────────────────────────────
// Images in casts that didn't mention cats go to the Worker, which asks an image classifier
// whether there's a cat in them. Answers are shared by everyone and kept for 30 days there,
// and for this visit here.
const IMG = /\.(png|jpe?g|gif|webp)(\?|#|$)/i;
const imageUrls = (c: Cast) =>
  c.embeds.map((e) => e.url).filter((u): u is string => !!u && (IMG.test(u) || u.includes('imagedelivery.net')));

const verdicts = new Map<string, boolean>();
const queued = new Set<string>();
const listeners = new Set<() => void>();
let flushing = false;
let timer: ReturnType<typeof setTimeout> | undefined;

async function flush() {
  if (flushing || !queued.size) return;
  flushing = true;
  const batch = [...queued].slice(0, 6); // the server checks up to 6 photos per call
  batch.forEach((u) => queued.delete(u));
  try {
    const r = await fetch('/api/catpics', { method: 'POST', body: JSON.stringify({ urls: batch }) });
    const cats = new Set<string>(r.ok ? ((await r.json()).cats ?? []) : []);
    batch.forEach((u) => verdicts.set(u, cats.has(u)));
  } catch {
    batch.forEach((u) => verdicts.set(u, false)); // don't keep retrying this visit
  }
  flushing = false;
  listeners.forEach((l) => l());
  if (queued.size) setTimeout(flush, 500);
}

// Hashes of casts whose photos have a cat in them (only checks while `on`).
export function useCatPhotos(casts: Cast[], on: boolean): Set<string> {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!on) return;
    const l = () => setVersion((v) => v + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, [on]);
  useEffect(() => {
    if (!on) return;
    for (const c of casts) if (!isCatCast(c)) for (const u of imageUrls(c)) if (!verdicts.has(u)) queued.add(u);
    if (queued.size && !timer) timer = setTimeout(() => ((timer = undefined), flush()), 1500); // gather a batch first
  }, [casts, on]);
  return useMemo(
    () => new Set(on ? casts.filter((c) => imageUrls(c).some((u) => verdicts.get(u))).map((c) => c.hash) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [casts, on, version],
  );
}

// ── Pictures people call cats ───────────────────────────────────────────────────────
// A cast that talks about cats while replying to (or quoting) a cast with a picture, like "the cat in
// that window light is lovely" under a drawing: the picture's cast joins the Cats feed too. The photo
// check misses drawings and art; the conversation doesn't.
const targets = new Map<string, Cast | null>(); // target hash -> the cast if it has a picture
const targetWatchers = new Set<() => void>();
const asking = new Set<string>();
const hasPicture = (c: Cast) => imageUrls(c).some((u) => !isStickerUrl(u));

export function useCatTargets(catCasts: Cast[], on: boolean, find: (id: { fid: number; hash: string }, network: Cast['network']) => Promise<Cast | null>): Cast[] {
  const [version, redraw] = useState(0);
  const ids = useMemo(() => {
    if (!on) return [];
    const out = new Map<string, { id: { fid: number; hash: string }; network: Cast['network'] }>();
    for (const c of catCasts) {
      if (c.parent) out.set(c.parent.hash, { id: c.parent, network: c.network });
      for (const e of c.embeds) if (e.castId) out.set(e.castId.hash, { id: e.castId, network: c.network });
    }
    return [...out.values()].slice(0, 80);
  }, [catCasts, on]);
  useEffect(() => {
    if (!on) return;
    const f = () => redraw((n) => n + 1);
    targetWatchers.add(f);
    for (const { id, network } of ids) {
      if (targets.has(id.hash) || asking.has(id.hash)) continue;
      asking.add(id.hash);
      find(id, network)
        .then((c) => targets.set(id.hash, c && hasPicture(c) ? c : null))
        .catch(() => targets.set(id.hash, null))
        .finally(() => {
          asking.delete(id.hash);
          targetWatchers.forEach((w) => w());
        });
    }
    return () => {
      targetWatchers.delete(f);
    };
  }, [ids, on, find]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ids.map(({ id }) => targets.get(id.hash)).filter((c): c is Cast => !!c), [ids, version]);
}
