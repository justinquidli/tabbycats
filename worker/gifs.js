// GIF search for the composer. Searches go through here, so people's browsers never talk to
// the GIF source directly. The source is a keyless Tenor mirror (the one Kite uses); swap
// SOURCE for https://tenor.googleapis.com plus a key if that ever changes.
const SOURCE = 'https://tenor.bhopp.ing/v2';

// Only accept plain Tenor media links, so a cast never embeds anything else
const tenorGif = (value) => {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && /^media\d*\.tenor\.com$/.test(u.hostname) && u.pathname.endsWith('.gif') && !u.port && !u.username && u.href.length <= 256
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
};

const reply = (status, body, maxAge = 0) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' },
  });

export async function searchGifs(request, ctx) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const pos = (url.searchParams.get('pos') ?? '').slice(0, 512);
  const target = new URL(`${SOURCE}/${q ? 'search' : 'featured'}`);
  target.search = new URLSearchParams({
    limit: '24',
    media_filter: 'gif,tinygif',
    contentfilter: 'medium',
    client_key: 'tabbycats',
    ...(q ? { q } : {}),
    ...(pos ? { pos } : {}),
  }).toString();

  const cache = caches.default;
  const cacheKey = new Request(`https://tabbycats.party/__gifs?${target.search}`);
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  try {
    const res = await fetch(target, { signal: AbortSignal.timeout(10000), redirect: 'manual' });
    if (!res.ok) throw new Error(`source ${res.status}`);
    const data = await res.json();
    if (!Array.isArray(data?.results)) throw new Error('bad results');
    const seen = new Set();
    const items = [];
    for (const r of data.results.slice(0, 24)) {
      const gif = tenorGif(r?.media_formats?.gif?.url);
      if (!gif || typeof r.id !== 'string' || seen.has(r.id)) continue;
      seen.add(r.id);
      const dims = r.media_formats?.tinygif?.dims;
      items.push({
        id: r.id,
        url: gif,
        preview: tenorGif(r.media_formats?.tinygif?.url) ?? gif,
        title: typeof r.content_description === 'string' && r.content_description ? r.content_description.slice(0, 120) : 'GIF',
        ratio: Array.isArray(dims) && dims[0] > 0 && dims[1] > 0 ? dims[1] / dims[0] : 1,
      });
    }
    const next = typeof data.next === 'string' && data.next && data.next !== '0' && data.next !== pos && data.next.length <= 512 ? data.next : '';
    const out = reply(200, { items, next }, 600);
    ctx.waitUntil(cache.put(cacheKey, out.clone()));
    return out;
  } catch (e) {
    console.log('gifs failed', String(e));
    return reply(502, { error: "GIFs aren't available right now" });
  }
}
