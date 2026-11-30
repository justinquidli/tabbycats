// The Links feed comes from Linkcast (linkcast.xyz), a Farcaster client for discovering links.
// Its latest-links feed is paged; TabbyCats ranks the last 24 hours by engagement for the top of
// the feed, and polls the newest page for links posted since. Only cast ids go to the page (it
// loads the casts itself from Farcaster). Cached so Linkcast sees at most a few calls a minute.
const LATEST = 'https://linkcast.xyz/api/feed/latest';
const DAY = 24 * 3600 * 1000;
const HASH = /^(0x)?[0-9a-f]{40}$/i;

const reply = (data, maxAge) =>
  new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` } });

async function page(cursor) {
  const r = await fetch(`${LATEST}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, {
    headers: { accept: 'application/json', 'user-agent': 'TabbyCats (+https://tabbycats.party)' },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw new Error(`Linkcast answered ${r.status}`);
  const d = await r.json();
  return { casts: Array.isArray(d?.casts) ? d.casts : [], next: typeof d?.nextCursor === 'string' ? d.nextCursor : null };
}

const slim = (c) => {
  const fid = Number(c?.author?.fid);
  const hash = String(c?.hash ?? '');
  const ts = Date.parse(c?.createdAt ?? '');
  if (!Number.isSafeInteger(fid) || fid <= 0 || !HASH.test(hash) || !Number.isFinite(ts)) return null;
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return { fid, hash: hash.startsWith('0x') ? hash.toLowerCase() : `0x${hash.toLowerCase()}`, ts, score: n(c.likes) + 2 * n(c.recasts) + n(c.replies) };
};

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

// The last 24 hours of links, most liked and recast first
export const topLinks = () =>
  cached('top24h', 300, async () => {
    const since = Date.now() - DAY;
    const all = [];
    let cursor = null;
    for (let i = 0; i < 12; i++) {
      const { casts, next } = await page(cursor);
      const got = casts.map(slim).filter(Boolean);
      all.push(...got.filter((c) => c.ts >= since));
      if (!next || !got.length || got[got.length - 1].ts < since) break;
      cursor = next;
    }
    return { casts: all.sort((a, b) => b.score - a.score).slice(0, 40) };
  });

// The newest links (for ones posted after the feed opened)
export const latestLinks = () =>
  cached('latest', 120, async () => ({ casts: (await page(null)).casts.map(slim).filter(Boolean) }));
