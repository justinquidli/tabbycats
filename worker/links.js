import { nodeFetch } from './nodes.js';
// The Linkcast feed comes from Linkcast (linkcast.xyz), a client for discovering links shared on
// Farcaster:
//  - Top: its Top 24h API (api/v1/top/24h, which Linkcast pointed us to), the last 24 hours' most
//    popular links in Linkcast's own order, with each author's fid. If that doesn't answer: its Top
//    24h page, then the daily Top 24h RSS digest
//  - Latest: its Latest RSS, new links from its trusted users, for ones posted after the feed opened
// Neither gives authors' fids, which the page needs to load each cast, so each hash is looked up on
// the Hypersnap node (casts from both networks are there). Cached so Linkcast and the node see only
// a few requests.
const LATEST_RSS = 'https://linkcast.xyz/rss.xml';
const TOP_API = 'https://linkcast.xyz/api/v1/top/24h';
const TOP_PAGE = 'https://linkcast.xyz/top/24h';
const TOP_RSS = 'https://linkcast.xyz/top/24h/rss.xml';
const NODE = 'https://haatz.quilibrium.com';
const CAST_LINK = /linkcast\.xyz\/cast\/(?:0x)?([0-9a-f]{40})/gi;
const MAX_API = 50; // the API's whole list: no lookups needed
const MAX_TOP = 24; // a node lookup each (two if retried); Workers allow 50 outgoing requests per call

// Kept in the Worker's cache for maxAge; browsers keep it only a minute, so a reload is never far behind
const reply = (data) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' } });

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

async function rssItems(url) {
  const r = await fetch(url, { headers: { accept: 'application/rss+xml, application/xml', 'user-agent': 'TabbyCats (+https://tabbycats.party)' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Linkcast answered ${r.status}`);
  return [...(await r.text()).matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
}
const tag = (item, name) => item.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? '';

// Hash → { fid, hash, ts } from the Hypersnap node; null if it can't be found
async function castRef(hash) {
  try {
    const r = await nodeFetch(`${NODE}/v2/farcaster/cast?identifier=0x${hash}&type=hash`, {}, 6000);
    if (!r.ok) return null;
    const d = await r.json();
    const c = d.cast ?? d;
    const fid = Number(c?.author?.fid);
    const ts = Date.parse(c?.timestamp ?? '');
    return Number.isSafeInteger(fid) && fid > 0 ? { fid, hash: `0x${hash}`, ts: Number.isFinite(ts) ? ts : 0 } : null;
  } catch {
    return null;
  }
}

// Look up many hashes, 6 at a time (a Worker's open-connection limit), each tried twice, keeping order
async function castRefs(hashes) {
  const out = new Array(hashes.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < hashes.length) {
      const i = next++;
      out[i] = (await castRef(hashes[i])) ?? (await castRef(hashes[i]));
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return out.filter(Boolean);
}

// Cached for maxAge. The last good list is also kept for a week and served (marked stale) whenever
// Linkcast doesn't answer or answers with nothing, so the feed doesn't go blank during its outages.
const KEEP_LAST = 7 * 24 * 3600;
async function cached(key, maxAge, make) {
  const req = new Request(`https://links.tabbycats.party/${key}`);
  const lastReq = new Request(`https://links.tabbycats.party/${key}-last-good`);
  const hit = await caches.default.match(req);
  if (hit) return new Response(hit.body, { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' } });
  const store = async (r, res, age) => {
    const copy = res.clone();
    copy.headers.set('cache-control', `public, max-age=${age}`); // how long the Worker's own cache keeps it
    await caches.default.put(r, copy);
  };
  try {
    const data = await make();
    if (!data.casts?.length) throw new Error('Linkcast sent an empty list');
    const res = reply(data);
    await Promise.all([store(req, res, maxAge), store(lastReq, res, KEEP_LAST)]);
    return res;
  } catch (e) {
    console.log('links failed', String(e));
    const last = await caches.default.match(lastReq);
    if (last) {
      const data = await last.json();
      const res = reply({ ...data, stale: true });
      await store(req, res, 120); // try Linkcast again in a couple of minutes
      return res;
    }
    return new Response(JSON.stringify({ error: "Couldn't reach Linkcast right now" }), { status: 502, headers: { 'content-type': 'application/json' } });
  }
}

// Linkcast's Top 24h, ranked, straight from its API: authors' fids included, so no node lookups
async function topFromApi() {
  const r = await fetch(TOP_API, { headers: { accept: 'application/json', 'user-agent': 'TabbyCats (+https://tabbycats.party)' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Linkcast answered ${r.status}`);
  const d = await r.json();
  const seen = new Set();
  const casts = [];
  for (const c of d?.casts ?? []) {
    const hash = String(c?.hash ?? '').toLowerCase().replace(/^0x/, '');
    const fid = Number(c?.author?.fid);
    if (!/^[0-9a-f]{40}$/.test(hash) || !Number.isSafeInteger(fid) || fid <= 0 || seen.has(hash)) continue;
    seen.add(hash);
    const ts = Date.parse(c?.createdAt ?? '');
    casts.push({ fid, hash: `0x${hash}`, ts: Number.isFinite(ts) ? ts : 0 });
  }
  return casts.slice(0, MAX_API);
}

// The ranked casts on Linkcast's Top 24h page (each is an <li><article data-cast="hash">), in order
async function topFromPage() {
  const r = await fetch(TOP_PAGE, { headers: { accept: 'text/html', 'user-agent': 'TabbyCats (+https://tabbycats.party)' }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`Linkcast answered ${r.status}`);
  return [...(await r.text()).matchAll(/<li><article data-cast="([0-9a-f]{40})"/g)].map((m) => m[1]);
}

// Yesterday's top links from the daily digest (used if the live page can't be read)
async function topFromDigest() {
  const [newest] = await rssItems(TOP_RSS);
  return newest ? [...decode(tag(newest, 'description')).matchAll(CAST_LINK)].map((m) => m[1].toLowerCase()) : [];
}

// The last 24 hours' top links on Farcaster, in Linkcast's order
export const topLinks = () =>
  cached('top-24h-v4', 900, async () => {
    const fromApi = await topFromApi().catch((e) => (console.log('linkcast api failed', String(e)), []));
    if (fromApi.length) return { period: '24h', casts: fromApi };
    let hashes = await topFromPage().catch(() => []);
    let period = '24h';
    if (!hashes.length) {
      hashes = await topFromDigest().catch(() => []);
      period = 'yesterday';
    }
    if (!hashes.length) {
      // Linkcast's rankings aren't answering: its latest links are better than nothing
      hashes = await latestHashes();
      period = 'latest';
    }
    const unique = [...new Set(hashes)].slice(0, MAX_TOP);
    return { period, casts: await castRefs(unique) };
  });

// Cast hashes in Linkcast's Latest RSS, newest first
async function latestHashes() {
  const items = await rssItems(LATEST_RSS);
  return [...new Set(items.map((it) => (tag(it, 'guid').match(/\/cast\/(?:0x)?([0-9a-f]{40})/i) ?? [])[1]?.toLowerCase()).filter(Boolean))];
}

// The newest links from Linkcast's trusted users (for ones posted after the feed opened)
export const latestLinks = () =>
  cached('latest-rss-v2', 180, async () => {
    return { casts: await castRefs((await latestHashes()).slice(0, MAX_TOP)) };
  });
