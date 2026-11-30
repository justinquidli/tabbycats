// Cat photo check for the Cats feed: is there a cat in this picture? Runs Cloudflare's
// image classifier (resnet-50) once per image and remembers the answer for everyone.
import { publicUrl } from './unfurl.js';

const MODEL = '@cf/microsoft/resnet-50';
const MAX_BYTES = 4_000_000;
const MAX_URLS = 20;
const DAY = 86400;
// ImageNet's house cats (not lynx, lions or tigers)
const CAT = /tabby|tiger cat|persian cat|siamese|egyptian cat/i;
const THRESHOLD = 0.25;

async function fetchImage(start) {
  let url = start;
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetch(url.href, { redirect: 'manual', signal: AbortSignal.timeout(6000), cf: { cacheTtl: DAY } });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      res.body?.cancel();
      url = next ? publicUrl(new URL(next, url).href) : null;
      if (!url) return null;
      continue;
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^image\/(jpeg|png|webp|gif)/i.test(type) || Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) {
      res.body?.cancel();
      return null;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) return reader.cancel().catch(() => {}), null;
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) all.set(c, at), (at += c.length);
    return all;
  }
  return null;
}

export async function classify(env, raw) {
  const url = publicUrl(raw);
  if (!url) return { cat: false };
  const bytes = await fetchImage(url).catch(() => null);
  if (!bytes) return { cat: false };
  const labels = await env.AI.run(MODEL, { image: [...bytes] });
  const score = labels.filter((l) => CAT.test(l.label)).reduce((s, l) => s + l.score, 0);
  return { cat: score >= THRESHOLD, score, top: labels[0]?.label };
}

// Answers live in Cloudflare's cache (free and unlimited), not KV: thousands of images a day
// would blow through KV's 1,000 free writes. Each data center keeps its own copy, which is fine.
const cacheKey = (key) => new Request(`https://catpics.tabbycats.party/${key}`);

async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function catPics(request, env) {
  let urls;
  try {
    urls = (await request.json())?.urls;
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!Array.isArray(urls)) return new Response(null, { status: 400 });
  urls = [...new Set(urls.filter((u) => typeof u === 'string' && u.length < 1000))].slice(0, MAX_URLS);
  const results = await Promise.all(
    urls.map(async (u) => {
      const key = `cp:${await sha(u)}`;
      const hit = await caches.default.match(cacheKey(key));
      if (hit) return [u, (await hit.text()) === '1'];
      try {
        const { cat } = await classify(env, u);
        await caches.default.put(cacheKey(key), new Response(cat ? '1' : '0', { headers: { 'cache-control': `max-age=${30 * DAY}` } }));
        return [u, cat];
      } catch (e) {
        console.log('catpics failed', u, String(e));
        return [u, false]; // not remembered, so it's tried again later
      }
    }),
  );
  return new Response(JSON.stringify({ cats: results.filter(([, c]) => c).map(([u]) => u) }), {
    headers: { 'content-type': 'application/json' },
  });
}
