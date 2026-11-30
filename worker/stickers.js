// Sticker packs (community draft: farcaster-sticker-pack v1, see
// https://vibeshift.onchain.cooking/miniapps/vibeshift/stickers/INTEGRATION.md). The page can't
// fetch arbitrary pack links itself, so the Worker does, carefully: public https only, a capped
// read, the documented limits, and only the fields the picker needs. Cached ten minutes.
import { publicUrl } from './unfurl.js';

const DIRECTORY = 'https://vibeshift.onchain.cooking/api/vibeshift/sticker-packs';
const MAX_BYTES = 128 * 1024;
const MAX_STICKERS = 100;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const IMAGE = /\.(webp|png|gif)$/i;
const TTL = 600;

const reply = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': status === 200 ? `public, max-age=${TTL}` : 'no-store' } });
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const httpsUrl = (v) => {
  const u = typeof v === 'string' ? publicUrl(v) : null;
  return u && u.protocol === 'https:' && !u.hash ? u.href : null;
};

async function fetchJson(url) {
  let target = publicUrl(url);
  for (let hop = 0; hop < 3 && target; hop++) {
    const res = await fetch(target.href, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      res.body?.cancel();
      target = next ? publicUrl(new URL(next, target).href) : null;
      continue;
    }
    if (!res.ok) throw new Error(`The pack link answered ${res.status}`);
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error('That pack is too big (over 128 KB)');
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw new Error('That pack is too big (over 128 KB)');
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder().decode(await new Blob(chunks).arrayBuffer()));
  }
  throw new Error("Couldn't reach that pack link");
}

// Keep only a valid manifest's picker fields; unknown fields are ignored, labels are plain text
function cleanPack(d) {
  if (d?.format !== 'farcaster-sticker-pack' || d?.version !== 1) throw new Error("That link isn't a sticker pack (farcaster-sticker-pack v1)");
  const seen = new Set();
  const stickers = [];
  for (const s of Array.isArray(d.stickers) ? d.stickers.slice(0, MAX_STICKERS) : []) {
    const url = httpsUrl(s?.url);
    if (!url || !ID.test(String(s?.id ?? '')) || seen.has(s.id) || !IMAGE.test(new URL(url).pathname)) continue;
    seen.add(s.id);
    const rule = s.rule && (s.rule.code || s.rule.title) ? { code: text(s.rule.code, 12), title: text(s.rule.title, 80) } : undefined;
    stickers.push({
      id: s.id,
      name: text(s.name, 60) || s.id,
      alt: text(s.alt, 200) || text(s.name, 60) || 'Sticker',
      url,
      tags: Array.isArray(s.tags) ? s.tags.map((t) => text(t, 30)).filter(Boolean).slice(0, 12) : [],
      ...(rule ? { rule } : {}),
    });
  }
  if (!stickers.length) throw new Error('That pack has no usable stickers');
  return {
    id: ID.test(String(d.id ?? '')) ? d.id : 'pack',
    name: text(d.name, 60) || 'Sticker pack',
    description: text(d.description, 200),
    author: d.author ? { name: text(d.author.name, 60), url: httpsUrl(d.author.url) } : null,
    stickers,
  };
}

async function cached(key, make) {
  const req = new Request(`https://stickers.tabbycats.party/${encodeURIComponent(key)}`);
  const hit = await caches.default.match(req);
  if (hit) return hit;
  const res = await make();
  if (res.status === 200) await caches.default.put(req, res.clone());
  return res;
}

// The public directory, in its own order (TabbyCats doesn't rank or hide packs)
export const stickerDirectory = () =>
  cached('directory', async () => {
    try {
      const d = await fetchJson(DIRECTORY);
      const packs = (d.packs ?? d.entries ?? [])
        .filter((p) => p?.format === 'farcaster-sticker-pack' && httpsUrl(p.manifestUrl))
        .map((p) => ({ name: text(p.name, 60), manifestUrl: httpsUrl(p.manifestUrl), author: text(p.author?.name, 60) }));
      return reply({ packs });
    } catch {
      return reply({ error: "Couldn't load the sticker directory right now" }, 502);
    }
  });

export function stickerPack(url) {
  const target = httpsUrl(url);
  if (!target) return reply({ error: 'Paste a public https link to a sticker pack' }, 400);
  return cached(`pack:${target}`, async () => {
    try {
      return reply({ manifestUrl: target, ...cleanPack(await fetchJson(target)) });
    } catch (e) {
      return reply({ error: e instanceof SyntaxError ? "That link isn't a sticker pack" : e.message }, 400);
    }
  });
}
