// The Cats feed's memory, so it isn't only what arrived while you had TabbyCats open:
//  - Cat photos: every 2 minutes the server looks at the photos posted on both networks in the last
//    ~2 minutes, asks the cat check about each (answers shared with everyone, see catpics.js), and
//    keeps the cat ones for a day. Stored in KV only when a new cat turns up (a few writes a day).
//  - Cat words in many languages: one set of searches every 10 minutes, shared by every visitor
//    (instead of each visitor searching for themselves).
// GET /api/cats returns both as cast ids, newest first; the app loads the casts and re-checks them.
import { isCatPhoto } from './catpics.js';
import { nodeFetch } from './nodes.js';

const FARCASTER = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP = 'https://haatz.quilibrium.com';
const BLOCK_SHIFT = 16384;
const LOOK_BACK_BLOCKS = 140; // about 2 minutes and 20 seconds, so runs 2 minutes apart overlap a little
const MAX_PHOTOS_PER_RUN = 30; // checked in batches of 6, each in its own call
const KEEP = 24 * 3600_000;
const MAX_KEPT = 300;
const PHOTOS = 'cats:photos';
const FC_EPOCH = 1609459200;
const IMG = /\.(png|jpe?g|gif|webp)(\?|#|$)/i;

// Whole-word searches (the app re-checks every result with its own cat rules)
const TERMS = [
  'cat', 'cats', 'kitten', 'kittens', 'kitty', 'meow', 'caturday',
  'gato', 'gatos', 'gatito', 'gatinho', 'gatto', 'gatti', 'chaton', 'katze', 'katzen',
  'kot', 'kotek', 'кот', 'котик', 'кошка', 'kedi', 'kucing', '猫', '고양이',
];

const json = (body, maxAge) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` } });

async function getJson(url) {
  const r = await nodeFetch(url, {}, 8000);
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

// Cast adds with links or pictures in the last few minutes on one node (also used to count stickers)
export async function recentCasts(node, lookBack = LOOK_BACK_BLOCKS) {
  const info = await getJson(`${node}/v1/info`);
  const out = [];
  for (const s of info.shardInfos ?? []) {
    if (!s.shardId) continue;
    let from = Math.max(0, s.maxHeight - lookBack) * BLOCK_SHIFT;
    for (let page = 0; page < 2; page++) {
      const d = await getJson(`${node}/v1/events?from_event_id=${from}&shard_index=${s.shardId}&pageSize=1000`);
      const events = d.events ?? [];
      for (const e of events) {
        const data = e.mergeMessageBody?.message?.data;
        if (e.type !== 'HUB_EVENT_TYPE_MERGE_MESSAGE' || data?.type !== 'MESSAGE_TYPE_CAST_ADD') continue;
        const embeds = (data.castAddBody?.embeds ?? []).map((x) => x.url).filter((u) => typeof u === 'string');
        const text = typeof data.castAddBody?.text === 'string' ? data.castAddBody.text : '';
        const hash = e.mergeMessageBody.message.hash;
        const fid = Number(data.fid);
        const signer = typeof e.mergeMessageBody.message.signer === 'string' ? e.mergeMessageBody.message.signer : '';
        if ((embeds.length || text.includes('https://')) && Number.isSafeInteger(fid) && typeof hash === 'string') out.push({ fid, hash, ts: (FC_EPOCH + data.timestamp) * 1000, embeds, text, signer });
      }
      if (events.length < 1000) break;
      from = Number(events[events.length - 1].id) + 1;
    }
  }
  return out;
}

// Check a batch of photos in a separate call (the Worker calling itself), so every batch gets its own
// request budget: a call may make 50 outside requests, and each photo can take ~7.
async function checkBatch(env, urls) {
  try {
    const r = await env.SELF.fetch('https://tabbycats.party/__internal/catpics', {
      method: 'POST',
      headers: { 'x-internal-key': env.INTERNAL_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ urls }),
    });
    return new Set(r.ok ? (await r.json()).cats ?? [] : []);
  } catch {
    return new Set();
  }
}

/** Every 2 minutes: check the photos posted in the last ~2 minutes for cats, and keep the cat ones. */
export async function scanCatPhotos(env) {
  const found = (await Promise.all([FARCASTER, HYPERSNAP].map((n) => recentCasts(n).catch(() => []))))
    .flat()
    .map((c) => ({ ...c, urls: c.embeds.filter((u) => (IMG.test(u) || u.includes('imagedelivery.net')) && !u.includes('sticker=v1')) }))
    .filter((c) => c.urls.length);
  const kept = (await env.FEEDS.get(PHOTOS, 'json').catch(() => null)) ?? [];
  const known = new Set(kept.map((c) => c.hash));
  const fresh = [...new Map(found.filter((c) => !known.has(c.hash)).map((c) => [c.hash, c])).values()].slice(0, MAX_PHOTOS_PER_RUN);
  const urls = [...new Set(fresh.flatMap((c) => c.urls.slice(0, 2)))];
  const batches = [];
  for (let i = 0; i < urls.length; i += 6) batches.push(urls.slice(i, i + 6));
  const yes = new Set((await Promise.all(batches.map((b) => checkBatch(env, b)))).flatMap((s) => [...s]));
  const cats = fresh.filter((c) => c.urls.some((u) => yes.has(u))).map(({ fid, hash, ts }) => ({ fid, hash, ts }));
  console.log('cat scan', JSON.stringify({ photos: fresh.length, checked: urls.length, cats: cats.length }));
  const cutoff = Date.now() - KEEP;
  const stale = kept.some((c) => c.ts < cutoff);
  if (!cats.length && !stale) return;
  const next = [...cats, ...kept].filter((c) => c.ts >= cutoff).sort((a, b) => b.ts - a.ts).slice(0, MAX_KEPT);
  await env.FEEDS.put(PHOTOS, JSON.stringify(next));
}

/** GET /api/cats: cat photos from the last day plus recent cat-word casts, as ids (newest first). */
export async function catsHistory(env, ctx) {
  const cache = caches.default;
  const key = new Request('https://tabbycats.party/__cats/v2');
  const hit = await cache.match(key);
  if (hit) return hit;
  const [photos, ...lists] = await Promise.all([
    env.FEEDS.get(PHOTOS, 'json').catch(() => null),
    ...TERMS.map((q) =>
      getJson(`${HYPERSNAP}/v2/farcaster/cast/search?q=${encodeURIComponent(q)}&limit=25&sort_type=desc_chronological`)
        .then((d) => (d.result?.casts ?? d.casts ?? []).map((c) => ({ fid: Number(c?.author?.fid), hash: typeof c?.hash === 'string' ? (c.hash.startsWith('0x') ? c.hash : `0x${c.hash}`) : '', ts: Date.parse(c?.timestamp) })))
        .catch((e) => (console.log('cat search failed', q, String(e)), [])),
    ),
  ]);
  const words = lists.flat().filter((c) => Number.isSafeInteger(c.fid) && /^0x[0-9a-f]{40}$/i.test(c.hash ?? '') && c.ts > 0);
  const byHash = new Map();
  for (const c of [...(photos ?? []).map((p) => ({ ...p, photo: true })), ...words]) if (!byHash.has(c.hash)) byHash.set(c.hash, c);
  const casts = [...byHash.values()].sort((a, b) => b.ts - a.ts).slice(0, 120);
  const res = json({ casts }, casts.length ? 600 : 30);
  if (casts.length) ctx.waitUntil(cache.put(key, res.clone())); // never remember an empty answer
  return res;
}
