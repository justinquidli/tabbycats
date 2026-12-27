import { castPreview } from './casts.js';
import { signedCurator } from './lists.js';
// Link previews: fetch a page's title, description and image for cards in the feed.
// Browsers can't read other sites' pages, so the Worker does it, carefully:
// public http(s) addresses only, a few checked redirects, a capped read, and a day of caching.

const MAX_BYTES = 300_000;
const MAX_REDIRECTS = 3;
const UA = 'Mozilla/5.0 (compatible; TabbyCatsBot/1.0; +https://tabbycats.party)';

// Refuse anything that isn't an ordinary public web address
export function publicUrl(raw) {
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || (u.port && u.port !== '80' && u.port !== '443')) return null;
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost') || h === 'localhost') return null;
  if (/^[\d.]+$/.test(h) || h.includes(':') || h.startsWith('[')) return null; // no raw IP addresses
  if (h === 'tabbycats.party' || h.endsWith('.tabbycats.party')) return null;
  return u;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
// Decoded twice: some sites (Vimeo) encode their titles twice, which showed as &quot; in cards
const clean = (s, max) => (typeof s === 'string' ? decode(decode(s)).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

// Players that can play a link inside the cast: only these services' own embed players, never a page a
// link picks for itself (any site can put a twitter:player tag on its page). Nothing loads from them
// until the reader presses play (src/CastCard.tsx). kind 'audio' plays at a fixed height, 'video' at a ratio.
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
export function playerFor(pageUrl, meta = {}) {
  let page;
  try {
    page = new URL(pageUrl);
  } catch {
    return undefined;
  }
  const h = page.hostname.toLowerCase().replace(/^www\./, '');
  // Spotify and Apple Music: the embed address follows from the link itself
  if (h === 'open.spotify.com') {
    const m = page.pathname.match(/^\/(?:intl-[a-z-]+\/)?(track|album|playlist|episode|show|artist)\/([A-Za-z0-9]{22})$/);
    if (m) return { src: `https://open.spotify.com/embed/${m[1]}/${m[2]}`, kind: 'audio', height: m[1] === 'track' || m[1] === 'episode' ? 152 : 352 };
  }
  if (h === 'music.apple.com') {
    const m = page.pathname.match(/^\/([a-z]{2})\/(album|playlist|song|station)\/([^/]+)\/([A-Za-z0-9.-]+)$/);
    if (m) {
      const song = m[2] === 'song' || page.searchParams.has('i');
      const i = page.searchParams.get('i');
      return { src: `https://embed.music.apple.com/${m[1]}/${m[2]}/${encodeURIComponent(decodeURIComponent(m[3]))}/${m[4]}${i && /^\d+$/.test(i) ? `?i=${i}` : ''}`, kind: 'audio', height: song ? 175 : 450 };
    }
  }
  // SoundCloud and Vimeo: the player their page names (twitter:player), checked and rebuilt
  let tag;
  try {
    tag = meta['twitter:player'] ? new URL(decode(meta['twitter:player'])) : null;
  } catch {
    tag = null;
  }
  if (!tag || tag.protocol !== 'https:') return undefined;
  if ((h === 'soundcloud.com' || h === 'm.soundcloud.com') && tag.hostname === 'w.soundcloud.com' && tag.pathname === '/player/') {
    const track = tag.searchParams.get('url') ?? '';
    if (!/^https:\/\/api\.soundcloud\.com\/(tracks|playlists)\//.test(track)) return undefined;
    const q = new URLSearchParams({ url: track, auto_play: 'true', visual: 'false', show_artwork: 'true', hide_related: 'true', show_comments: 'false', show_reposts: 'false', show_teaser: 'false', color: '#cc5500' });
    return { src: `https://w.soundcloud.com/player/?${q}`, kind: 'audio', height: track.includes('/playlists/') ? 300 : 166 };
  }
  if (h === 'vimeo.com' && tag.hostname === 'player.vimeo.com') {
    const m = tag.pathname.match(/^\/video\/(\d+)$/);
    if (!m) return undefined;
    const hash = tag.searchParams.get('h');
    const w = num(meta['twitter:player:width']);
    const ht = num(meta['twitter:player:height']);
    const ratio = w && ht ? Math.min(Math.max(w / ht, 0.5), 2.5) : 16 / 9;
    return { src: `https://player.vimeo.com/video/${m[1]}?autoplay=1${hash && /^[0-9a-f]+$/i.test(hash) ? `&h=${hash}` : ''}`, kind: 'video', ratio: Math.round(ratio * 1000) / 1000 };
  }
  return undefined;
}

function parse(html, base) {
  const head = html.slice(0, MAX_BYTES);
  const meta = {};
  for (const tag of head.match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = {};
    for (const m of tag.matchAll(/([a-zA-Z_:.-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
    const key = (attrs.property || attrs.name || '').toLowerCase();
    if (key && attrs.content !== undefined && !(key in meta)) meta[key] = attrs.content;
  }
  const titleTag = head.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1];
  // Farcaster mini apps describe their card in JSON
  let mini = {};
  try {
    mini = JSON.parse(decode(meta['fc:miniapp'] || meta['fc:frame'] || '{}'));
  } catch {
    /* not JSON (old-style frames) */
  }
  const image = [meta['og:image'], meta['og:image:url'], meta['twitter:image'], mini?.imageUrl, meta['fc:frame:image']].find(
    (v) => typeof v === 'string' && v,
  );
  let imageUrl = '';
  if (image) {
    try {
      const u = new URL(decode(image), base);
      if (u.protocol === 'https:' && u.href.length <= 1000) imageUrl = u.href;
    } catch {
      /* skip */
    }
  }
  return {
    title: clean(meta['og:title'] || meta['twitter:title'] || mini?.button?.action?.name || titleTag, 200),
    description: clean(meta['og:description'] || meta['twitter:description'] || meta.description, 300),
    site: clean(meta['og:site_name'] || mini?.button?.action?.name, 60),
    image: imageUrl,
    ...((p) => (p ? { player: p } : {}))(
      (() => {
        try {
          return playerFor(base.href, meta);
        } catch {
          return undefined;
        }
      })(),
    ),
    // The page asks for a small picture beside the text (twitter:card summary): an icon or avatar, not a banner
    ...(meta['twitter:card'] === 'summary' && imageUrl && !(meta['fc:miniapp'] || meta['fc:frame']) ? { small: true } : {}),
    // A Farcaster mini app: its name and where it opens, so a reader can mute it (src/mutedApps.ts)
    ...(meta['fc:miniapp'] || meta['fc:frame']
      ? { app: { name: clean(mini?.button?.action?.name || meta['og:title'] || titleTag, 60), url: typeof mini?.button?.action?.url === 'string' && /^https:\/\//.test(mini.button.action.url) ? mini.button.action.url.slice(0, 500) : '' } }
      : {}),
  };
}

async function readCapped(res) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) all.set(c.subarray(0, Math.min(c.length, size - at)), at), (at += c.length);
  return new TextDecoder().decode(all);
}

const BUSY = new Set([408, 425, 429, 500, 502, 503, 504]);

// A page that's busy or slow gets one more try a moment later
async function lookup(start) {
  const first = await lookupOnce(start).catch(() => ({ busy: true }));
  if (!first.busy) return first;
  await new Promise((r) => setTimeout(r, 1200));
  return lookupOnce(start).catch(() => ({ busy: true }));
}

async function lookupOnce(start) {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(url.href, {
      redirect: 'manual',
      headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
      signal: AbortSignal.timeout(5000),
      cf: { cacheTtlByStatus: { '200-299': 3600 } }, // only good pages: a refusal must not be kept
    });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      res.body?.cancel();
      url = next ? publicUrl(new URL(next, url).href) : null;
      if (!url) return {};
      continue;
    }
    if (!res.ok) {
      res.body?.cancel();
      // Busy or refusing for now (Substack sends 429s to Cloudflare's shared addresses now and then): say so, so it isn't kept
      return BUSY.has(res.status) ? { busy: true } : {};
    }
    const type = res.headers.get('content-type') ?? '';
    if (!/text\/html|application\/xhtml/i.test(type)) {
      res.body?.cancel();
      // A picture or audio file with no file extension (an IPFS upload, say)
      if (/^image\/(png|jpeg|gif|webp|avif)/i.test(type)) return { picture: true, image: url.href };
      if (/^audio\/(mpeg|mp4|x-m4a|ogg|wav|x-wav|webm|flac|aac)/i.test(type)) return { audio: true };
      return {};
    }
    return parse(await readCapped(res), url);
  }
  return {};
}

// YouTube doesn't give its pages to bots, but has an official preview service
async function youtube(url) {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url.href)}`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) return {};
  const d = await res.json();
  const image = typeof d.thumbnail_url === 'string' && d.thumbnail_url.startsWith('https://') ? d.thumbnail_url : '';
  return { title: clean(d.title, 200), description: clean(d.author_name, 300), site: 'YouTube', image };
}
const isYouTube = (h) => /(^|\.)youtube\.com$/.test(h) || h === 'youtu.be';

// X (Twitter) doesn't give its pages to bots either. FxTwitter's public API returns a post's text and
// media, so the card can show the post and play its video in TabbyCats. Only X's own media hosts.
const X_STATUS = /^\/(?:[A-Za-z0-9_]{1,15}|i(?:\/web)?)\/status(?:es)?\/(\d{5,25})/;
const isX = (h) => /^(www\.|mobile\.)?(x|twitter)\.com$/.test(h);
const xMedia = (u, host) => {
  try {
    const url = new URL(u);
    return url.protocol === 'https:' && url.hostname === host && u.length <= 1000 ? url.href : '';
  } catch {
    return '';
  }
};
async function xPost(url) {
  const id = url.pathname.match(X_STATUS)?.[1];
  if (!id) return {};
  const res = await fetch(`https://api.fxtwitter.com/status/${id}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) return {};
  const t = (await res.json())?.tweet;
  if (!t?.author) return {};
  const media = t.media?.all ?? [];
  const vid = media.find((m) => m.type === 'video' || m.type === 'gif');
  const photo = media.find((m) => m.type === 'photo');
  let video = '';
  let ratio = 0;
  if (vid) {
    // A plain mp4 around 720p: sharp enough in a column, light enough on a phone
    const mp4s = (vid.formats ?? vid.variants ?? []).filter((f) => f.container === 'mp4' || /\.mp4(\?|$)/.test(f.url ?? ''));
    mp4s.sort((a, b) => (a.bitrate ?? 0) - (b.bitrate ?? 0));
    const pick = mp4s.filter((f) => (f.bitrate ?? 0) <= 2_500_000).pop() ?? mp4s[0] ?? { url: vid.url };
    video = xMedia(pick.url ?? '', 'video.twimg.com');
    if (vid.width && vid.height) ratio = Math.round((vid.width / vid.height) * 1000) / 1000;
  }
  const photos = media.filter((m) => m.type === 'photo').map((m) => xMedia(m.url ?? '', 'pbs.twimg.com')).filter(Boolean).slice(0, 4);
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : undefined);
  const when = Date.parse(t.created_at ?? '');
  return {
    title: clean(`${t.author.name ?? ''} (@${t.author.screen_name ?? ''})`, 200),
    description: clean(t.text, 300),
    site: 'X',
    // The whole post, for a card that looks like one (TabbyCats draws it; nothing from X runs on the page)
    x: {
      name: clean(t.author.name, 80),
      handle: /^[A-Za-z0-9_]{1,15}$/.test(t.author.screen_name ?? '') ? t.author.screen_name : '',
      avatar: xMedia(t.author.avatar_url ?? '', 'pbs.twimg.com'),
      text: typeof t.text === 'string' ? t.text.replace(/[\u0000-\u0008\u000b-\u001f]/g, '').slice(0, 1000) : '',
      photos: vid ? [] : photos,
      ...(Number.isFinite(when) ? { date: new Date(when).toISOString() } : {}),
      likes: n(t.likes),
      reposts: n(t.retweets),
      replies: n(t.replies),
    },
    image: xMedia(vid?.thumbnail_url ?? photo?.url ?? '', 'pbs.twimg.com'),
    ...(video ? { video, ratio: ratio > 0.2 && ratio < 5 ? ratio : 16 / 9 } : {}),
  };
}

// TabbyCats' own links (shared feeds especially) are read straight from storage
async function ownLink(url, env, channel) {
  // The app icon, small beside the text (the big banner says nothing about the link itself)
  const base = { site: 'TabbyCats', image: 'https://tabbycats.party/icon-512.png', small: true };
  // A cast link: show the cast
  const [, castFid, cast] = url.pathname.match(/^\/c\/(?:(\d{1,20})\/)?(?:0x)?([0-9a-fA-F]{40})$/) ?? [];
  if (cast) {
    const fid = Number(castFid);
    const c = await castPreview(cast.toLowerCase(), Number.isSafeInteger(fid) && fid > 0 ? fid : undefined);
    if (c) return { ...base, title: `${c.name}${c.username ? ` (@${c.username})` : ''}`, description: c.text || 'A cast on TabbyCats', ...(c.image ? { image: c.image, small: undefined } : c.pfp ? { image: c.pfp } : {}) };
  }
  // A channel link: the channel's name and picture
  const ch = url.pathname.match(/^\/ch\/([a-z0-9-]{1,32})$/)?.[1];
  const c = ch && channel ? await channel(ch).catch(() => null) : null;
  if (c) return { ...base, title: `/${c.id}${c.n && c.n.toLowerCase() !== c.id ? ` · ${c.n}` : ''}`, description: `Casts from /${c.id}${c.f ? `, ${c.f.toLocaleString('en-US')} followers` : ''}. Add it as a tab in one click, meow!`, ...(/^https:\/\//.test(c.i ?? '') ? { image: c.i } : {}) };
  const id = url.pathname.match(/^\/f\/([A-Za-z0-9]{8})$/)?.[1];
  const raw = id ? await env.FEEDS.get(id) : null;
  if (raw) {
    const f = JSON.parse(raw);
    const count = `${f.m.length} ${f.m.length === 1 ? 'account' : 'accounts'}`;
    const curator = await signedCurator(env, id, f).catch(() => null);
    return { ...base, site: curator ? `List by @${curator.username} ✓` : 'List on TabbyCats', ...(f.e ? { emoji: f.e } : {}), title: f.e ? f.n : `${f.e} ${f.n}`, description: f.d || `A TabbyCats feed, ${count}. Add it to your board in one click, meow!` };
  }
  return { ...base, title: 'TabbyCats', description: 'Curate multiple feeds on Farcaster & Hypersnap as tabs in a single client, meow!' };
}

export async function unfurl(request, env, ctx, channel) {
  const asked = new URL(request.url).searchParams.get('url') ?? '';
  const reply = (data, maxAge) =>
    new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` } });
  try {
    const own = new URL(asked);
    if (own.protocol === 'https:' && /^(www\.)?tabbycats?\.party$/.test(own.hostname)) return reply(await ownLink(own, env, channel), 60);
  } catch {
    /* checked below */
  }
  const target = publicUrl(asked);
  if (!target) return reply({}, 86400);
  const cacheKey = new Request(`https://tabbycats.party/api/unfurl?v=8&url=${encodeURIComponent(target.href)}`);
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached;
  let data = {};
  try {
    const h = target.hostname.toLowerCase();
    data = isYouTube(h) ? await youtube(target) : isX(h) ? await xPost(target) : await lookup(target);
  } catch {
    data = { busy: true };
  }
  // The site was busy or slow: an empty answer the page may ask again for soon, and nothing kept
  if (data.busy) return new Response(JSON.stringify({ retry: true }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const res = reply(data, data.title ? 86400 : 600); // retry empty ones sooner
  ctx.waitUntil(caches.default.put(cacheKey, res.clone()));
  return res;
}
