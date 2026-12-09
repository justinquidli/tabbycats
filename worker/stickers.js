// Sticker packs (community draft: farcaster-sticker-pack v1, see
// https://vibeshift.onchain.cooking/miniapps/vibeshift/stickers/INTEGRATION.md). The page can't
// fetch arbitrary pack links itself, so the Worker does, carefully: public https only, a capped
// read, the documented limits, and only the fields the picker needs. Cached ten minutes.
import { publicUrl } from './unfurl.js';
import { nodeFetch } from './nodes.js';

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

// Public https only, on every hop (a redirect to plain http is refused)
const httpsTarget = (href) => {
  const u = publicUrl(href);
  return u && u.protocol === 'https:' ? u : null;
};

async function fetchJson(url) {
  let target = httpsTarget(url);
  for (let hop = 0; hop < 3 && target; hop++) {
    const res = await fetch(target.href, { redirect: 'manual', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      res.body?.cancel();
      target = next ? httpsTarget(new URL(next, target).href) : null;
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

// ── Quilcast packs ──
// Quilcast has its own sticker format: { id, title, fid, stickers: [{ h, e }] }, with each image at
// quilcast.com/st/<pack>/<h>.webp. Turn it into the same shape as a farcaster-sticker-pack.
const QUILCAST_API = /^https:\/\/quilcast\.com\/api\/stickers\/pack\/([A-Za-z0-9_-]{4,32})$/;
const QUILCAST_SHARE = /^https:\/\/stickers\.quilcast\.com\/([A-Za-z0-9_-]{4,32})\/?$/;
export const quilcastPackUrl = (url) => {
  const id = url.match(QUILCAST_API)?.[1] ?? url.match(QUILCAST_SHARE)?.[1];
  return id ? `https://quilcast.com/api/stickers/pack/${id}` : null;
};

async function usernameOf(fid) {
  try {
    const r = await nodeFetch(`https://snap.farcaster.xyz:3381/v1/userDataByFid?fid=${fid}&user_data_type=6`, {}, 5000);
    const d = await r.json();
    const msgs = d.messages ?? (d.data ? [d] : []);
    return msgs.map((m) => m.data?.userDataBody).find((b) => b?.type === 'USER_DATA_TYPE_USERNAME')?.value ?? null;
  } catch {
    return null;
  }
}

async function quilcastPack(apiUrl) {
  const d = await fetchJson(apiUrl);
  const id = String(d?.id ?? apiUrl.match(QUILCAST_API)[1]);
  if (!/^[A-Za-z0-9_-]{4,32}$/.test(id) || !Array.isArray(d?.stickers)) throw new Error("That link isn't a sticker pack");
  const stickers = d.stickers
    .filter((s) => /^[0-9a-f]{8,64}$/.test(String(s?.h ?? '')))
    .slice(0, MAX_STICKERS)
    .map((s) => {
      const emoji = text(s.e, 16);
      return { id: s.h, name: emoji || 'Sticker', alt: emoji ? `Sticker ${emoji}` : 'Sticker', url: `https://quilcast.com/st/${id}/${s.h}.webp`, tags: emoji ? [emoji] : [] };
    });
  if (!stickers.length) throw new Error('That pack has no usable stickers');
  const fid = Number.isSafeInteger(d.fid) ? d.fid : null;
  const name = fid ? await usernameOf(fid) : null;
  return {
    id: `quilcast-${id}`,
    name: text(d.title, 60) || 'Quilcast stickers',
    description: '',
    author: fid ? { name: name ? `@${name}` : `fid ${fid}`, url: name ? `https://farcaster.xyz/${name}` : null, fid } : null,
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
      // Both kinds the directory lists: portable packs, then Quilcast packs (read through the adapter above)
      const [d, q] = await Promise.all([fetchJson(DIRECTORY), fetchJson(`${DIRECTORY}?format=quilcast-sticker-pack`).catch(() => ({}))]);
      const portable = (d.packs ?? d.entries ?? [])
        .filter((p) => p?.format === 'farcaster-sticker-pack' && httpsUrl(p.manifestUrl))
        .map((p) => ({ name: text(p.name, 60), manifestUrl: httpsUrl(p.manifestUrl), author: text(p.author?.name, 60) }));
      const quilcast = (q.packs ?? q.entries ?? [])
        .map((p) => ({ name: text(p.name, 60), manifestUrl: quilcastPackUrl(String(p.manifestUrl ?? p.importUrl ?? '')), author: text(p.author?.name, 60) }))
        .filter((p) => p.manifestUrl);
      return reply({ packs: [...portable, ...quilcast] });
    } catch {
      return reply({ error: "Couldn't load the sticker directory right now" }, 502);
    }
  });

export function stickerPack(url) {
  const quilcast = typeof url === 'string' ? quilcastPackUrl(url) : null;
  const target = quilcast ?? httpsUrl(url);
  if (!target) return reply({ error: 'Paste a public https link to a sticker pack' }, 400);
  return cached(`pack:${target}`, async () => {
    try {
      if (quilcast) return reply({ manifestUrl: quilcast, ...(await quilcastPack(quilcast)) });
      return reply({ manifestUrl: target, ...cleanPack(await fetchJson(target)) });
    } catch (e) {
      return reply({ error: e instanceof SyntaxError ? "That link isn't a sticker pack" : e.message }, 400);
    }
  });
}

// Every sticker image in the public directory's packs, so stickers posted without the
// #sticker=v1 marker (older apps, or the :pack:sticker: shortcode style) are still recognized,
// and each pack's id, for those shortcodes. Rebuilt hourly from cache.
export const knownStickers = () =>
  cached('known', async () => {
    try {
      const d = await fetchJson(DIRECTORY);
      const manifests = (d.packs ?? d.entries ?? []).filter((p) => p?.format === 'farcaster-sticker-pack').map((p) => httpsUrl(p.manifestUrl)).filter(Boolean);
      const images = {};
      const packs = {};
      await Promise.all(
        manifests.map(async (url) => {
          try {
            const pack = cleanPack(await fetchJson(url));
            packs[pack.id.toLowerCase()] = url;
            for (const st of pack.stickers) images[st.url] = url;
          } catch {
            /* skip a pack that won't load */
          }
        }),
      );
      // Nothing loaded is a failure, not an empty answer to keep for an hour
      if (!Object.keys(images).length) return reply({ error: "Couldn't load sticker packs right now" }, 502);
      return new Response(JSON.stringify({ images, packs }), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } });
    } catch {
      return reply({ error: "Couldn't load sticker packs right now" }, 502);
    }
  });
