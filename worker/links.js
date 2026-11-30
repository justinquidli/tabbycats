// The Linkcast feed comes from Linkcast (linkcast.xyz), a client for discovering links shared by its
// trusted Farcaster users. TabbyCats reads only what Linkcast publishes for outside use, its RSS
// feeds (its robots.txt asks tools to stay off its API):
//  - Top: the newest item of the daily Top 24h digest, the previous UTC day's most popular links
//    across Farcaster in Linkcast's own order
//  - Latest: the newest links from Linkcast's trusted users, for ones posted after the feed opened
// RSS gives cast hashes but not authors' fids, which the page needs to load each cast, so each hash
// is looked up on the Hypersnap node (casts from both networks are there). Cached so Linkcast and
// the node see only a few requests.
const LATEST_RSS = 'https://linkcast.xyz/rss.xml';
const TOP_RSS = 'https://linkcast.xyz/top/24h/rss.xml';
const NODE = 'https://haatz.quilibrium.com';
const CAST_LINK = /linkcast\.xyz\/cast\/(?:0x)?([0-9a-f]{40})/gi;
const MAX_TOP = 40; // one node lookup each; Workers allow 50 outgoing requests per call

const reply = (data, maxAge) =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` } });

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
    const r = await fetch(`${NODE}/v2/farcaster/cast?identifier=0x${hash}&type=hash`, { signal: AbortSignal.timeout(6000) });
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

async function cached(key, maxAge, make) {
  const req = new Request(`https://links.tabbycats.party/${key}`);
  const hit = await caches.default.match(req);
  if (hit) return hit;
  try {
    const res = reply(await make(), maxAge);
    await caches.default.put(req, res.clone());
    return res;
  } catch (e) {
    console.log('links failed', String(e));
    return new Response(JSON.stringify({ error: "Couldn't reach Linkcast right now" }), { status: 502, headers: { 'content-type': 'application/json' } });
  }
}

// Yesterday's top links on Farcaster, in Linkcast's order (the digest changes once a day)
export const topLinks = () =>
  cached('top-daily', 3600, async () => {
    const [newest] = await rssItems(TOP_RSS);
    if (!newest) return { casts: [] };
    const hashes = [...new Set([...decode(tag(newest, 'description')).matchAll(CAST_LINK)].map((m) => m[1].toLowerCase()))].slice(0, MAX_TOP);
    return { day: decode(tag(newest, 'title')), casts: (await Promise.all(hashes.map(castRef))).filter(Boolean) };
  });

// The newest links from Linkcast's trusted users (for ones posted after the feed opened)
export const latestLinks = () =>
  cached('latest-rss', 180, async () => {
    const items = await rssItems(LATEST_RSS);
    const hashes = [...new Set(items.map((it) => (tag(it, 'guid').match(/\/cast\/(?:0x)?([0-9a-f]{40})/i) ?? [])[1]?.toLowerCase()).filter(Boolean))].slice(0, 30);
    return { casts: (await Promise.all(hashes.map(castRef))).filter(Boolean) };
  });
