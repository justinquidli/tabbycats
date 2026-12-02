// The Cats feed's memory, so it isn't only what arrived while you had TabbyCats open:
//  - Cat photos: every 5 minutes the server looks at the photos posted on both networks since the
//    last look, asks the cat check about each (answers shared with everyone, see catpics.js), and keeps
//    the cat ones for a day. Stored in KV only when a new cat turns up (a few writes a day).
//  - Cat words in many languages: one set of searches every 10 minutes, shared by every visitor
//    (instead of each visitor searching for themselves).
// GET /api/cats returns both as cast ids, newest first; the app loads the casts and re-checks them.
import { isCatPhoto } from './catpics.js';

const FARCASTER = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP = 'https://haatz.quilibrium.com';
const BLOCK_SHIFT = 16384;
const MAX_LOOK_BACK_BLOCKS = 1800; // about 30 minutes
const NEW_PHOTOS_PER_RUN = 4; // a Worker call may make 50 outside requests; each photo can take ~7
const SCAN_EVERY = 5 * 60_000;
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
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${r.status}`);
  return r.json();
}

// Cast adds with photos in the last few minutes on one node
async function recentPhotoCasts(node, lookBack) {
  const info = await getJson(`${node}/v1/info`);
  const out = [];
  for (const s of info.shardInfos ?? []) {
    if (!s.shardId) continue;
    let from = Math.max(0, s.maxHeight - lookBack) * BLOCK_SHIFT;
    for (let page = 0; page < 4; page++) {
      const d = await getJson(`${node}/v1/events?from_event_id=${from}&shard_index=${s.shardId}&pageSize=1000`);
      const events = d.events ?? [];
      for (const e of events) {
        const data = e.mergeMessageBody?.message?.data;
        if (e.type !== 'HUB_EVENT_TYPE_MERGE_MESSAGE' || data?.type !== 'MESSAGE_TYPE_CAST_ADD') continue;
        const urls = (data.castAddBody?.embeds ?? []).map((x) => x.url).filter((u) => typeof u === 'string' && (IMG.test(u) || u.includes('imagedelivery.net')));
        const hash = e.mergeMessageBody.message.hash;
        const fid = Number(data.fid);
        if (urls.length && Number.isSafeInteger(fid) && typeof hash === 'string') out.push({ fid, hash, ts: (FC_EPOCH + data.timestamp) * 1000, urls });
      }
      if (events.length < 1000) break;
      from = Number(events[events.length - 1].id) + 1;
    }
  }
  return out;
}

// When this location last looked (Cache API: free, no KV writes)
const lastScanKey = new Request('https://tabbycats.party/__cats/last-scan');

/** Look at photos posted since the last look (up to 30 minutes back). Runs at most every 5 minutes,
 *  started by visitors opening the Cats tab (or by a schedule, where one is set up). */
export async function scanCatPhotos(env, force = false) {
  const hit = await caches.default.match(lastScanKey);
  const last = hit ? Number(await hit.text()) || 0 : 0;
  const now = Date.now();
  if (!force && now - last < SCAN_EVERY) return;
  await caches.default.put(lastScanKey, new Response(String(now), { headers: { 'cache-control': 'max-age=7200' } }));
  const lookBack = Math.min(MAX_LOOK_BACK_BLOCKS, last ? Math.ceil((now - last) / 1000) + 60 : MAX_LOOK_BACK_BLOCKS);
  const found = (await Promise.all([FARCASTER, HYPERSNAP].map((n) => recentPhotoCasts(n, lookBack).catch(() => [])))).flat();
  const kept = (await env.FEEDS.get(PHOTOS, 'json').catch(() => null)) ?? [];
  const known = new Set(kept.map((c) => c.hash));
  const fresh = [...new Map(found.filter((c) => !known.has(c.hash)).map((c) => [c.hash, c])).values()].sort((a, b) => b.ts - a.ts).slice(0, NEW_PHOTOS_PER_RUN);
  const cats = [];
  for (const c of fresh) {
    for (const u of c.urls.slice(0, 2)) {
      if (await isCatPhoto(env, u)) {
        cats.push({ fid: c.fid, hash: c.hash, ts: c.ts });
        break;
      }
    }
  }
  console.log('cat scan', JSON.stringify({ lookBack, found: found.length, checked: fresh.length, cats: cats.length }));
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
