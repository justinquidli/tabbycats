// How often each sticker pack gets used, on both networks and from every app (stickers are ordinary
// image links in casts). Every 2 minutes the scan looks at the casts of the last ~2 minutes, the
// same window the cat-photo scan uses, and counts stickers per pack per day.
//
// Kept per pack per day: how many uses, of which stickers, and from which apps. Never who used them
// or in which casts (a sticker is aimed at someone else, not at its maker).
//
// Who made a pack: the fid the pack names (Quilcast), else its author's @handle, else the first
// account seen casting the pack's own link. Pack creators get one grouped line a day in their
// Notifications tab ("Your stickers were used 18 times today").
//
// KV: one record per day (stk:day:<date>) plus the pack register (stk:packs), each written only
// when something changed: a few dozen writes a day at most.
import { recentCasts } from './cats.js';
import { nodeFetch } from './nodes.js';

const FARCASTER = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP = 'https://haatz.quilibrium.com';
const PACKS = 'stk:packs';
const dayKey = (d) => `stk:day:${d}`;
const today = () => new Date().toISOString().slice(0, 10);
const MAX_NEW_PACKS = 3;
// Packs whose link says cat (Stabby Cats, Le Chat…): their stickers go in the Cats feed (same rule as src/cats.ts)
const CAT_PACK = /(^|[^a-z])(cats?|kitty|kitties|kittens?|chat|chats|chaton|neko|gat[oa]s?|katzen?|meow)([^a-z]|$)/i;
const isCatPack = (m) => {
  try {
    return /\/stickers\/tabbycats\//.test(m) || CAT_PACK.test(decodeURIComponent(new URL(m).pathname));
  } catch {
    return false;
  }
}; // pack lookups per run (each is a separate small call)

const IMG = /\.(png|webp|gif)(\?|#|$)/i;
const QUILCAST_STICKER = /^https:\/\/quilcast\.com\/st\/([A-Za-z0-9_-]{4,32})\/[0-9a-f]{8,64}\.webp(?:[?#].*)?$/;
const OWN_STICKER = /^https:\/\/(?:www\.)?tabbycats?\.party\/stickers\/([a-z0-9-]+)\/[a-z0-9-]+\.(?:png|webp|gif)(?:[?#].*)?$/i;
const base = (u) => u.split('#')[0];

const fragment = (u) => {
  const i = u.indexOf('#');
  return i < 0 ? null : new URLSearchParams(u.slice(i + 1));
};
// The pack a sticker link names itself (marker with pack=, Quilcast's path, our own), if any
function namedPack(u) {
  const q = u.match(QUILCAST_STICKER)?.[1];
  if (q) return `https://quilcast.com/api/stickers/pack/${q}`;
  const own = u.match(OWN_STICKER)?.[1];
  if (own) return `https://tabbycats.party/stickers/${own.toLowerCase()}/pack.json`;
  const p = fragment(u)?.get('pack');
  return p && /^https:\/\//.test(p) ? p : null;
}
const isSticker = (u, images) => QUILCAST_STICKER.test(u) || OWN_STICKER.test(u) || fragment(u)?.get('sticker') === 'v1' || (IMG.test(u) && !!images[base(u)]);

// A link to a pack itself: its .json, a TabbyCats "add this pack" link, or a Quilcast pack page
function packLink(u) {
  try {
    const url = new URL(u);
    if (/^(www\.)?tabbycats?\.party$/i.test(url.hostname) && url.searchParams.get('stickers')) return url.searchParams.get('stickers');
    const q = (/^stickers\.quilcast\.com$/i.test(url.hostname) && url.pathname.match(/^\/([A-Za-z0-9_-]{4,32})\/?$/)) || (/^(www\.)?quilcast\.com$/i.test(url.hostname) && url.pathname.match(/^\/stickers\/([A-Za-z0-9_-]{4,32})\/?$/));
    if (q) return `https://quilcast.com/api/stickers/pack/${q[1]}`;
    if (url.protocol === 'https:' && /\.json$/i.test(url.pathname)) return url.href;
  } catch {
    /* not a link */
  }
  return null;
}

// Our own endpoints, each called separately so they get their own request budget
const self = (env, path) =>
  env.SELF.fetch(`https://tabbycats.party${path}`, { headers: { 'sec-fetch-site': 'same-origin' } })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

async function fidOfName(name) {
  try {
    const r = await nodeFetch(`${FARCASTER}/v1/userNameProofByName?name=${encodeURIComponent(name)}`, {}, 5000);
    const fid = Number((await r.json())?.fid);
    return Number.isSafeInteger(fid) && fid > 0 ? fid : null;
  } catch {
    return null;
  }
}

// Look a pack up once: its name, sticker images and maker
async function describePack(env, manifest, castBy) {
  const p = await self(env, `/api/stickers/pack?url=${encodeURIComponent(manifest)}`);
  if (!p?.stickers) return null;
  const handle = /^@([a-z0-9][a-z0-9.-]{0,40})$/i.exec(p.author?.name ?? '')?.[1];
  const owner = p.author?.fid ?? (handle ? await fidOfName(handle.toLowerCase()) : null) ?? castBy ?? null;
  return { n: p.name, i: p.stickers.map((s) => base(s.url)), ...(owner ? { o: owner } : {}) };
}

export async function countStickers(env) {
  const [casts, known, packs, record] = await Promise.all([
    Promise.all([FARCASTER, HYPERSNAP].map((n) => recentCasts(n).catch(() => []))).then((a) => a.flat()),
    self(env, '/api/stickers/known'),
    env.FEEDS.get(PACKS, 'json').catch(() => null),
    env.FEEDS.get(dayKey(today()), 'json').catch(() => null),
  ]);
  const register = packs ?? {};
  const day = record ?? { seen: [], p: {} };
  const images = { ...(known?.images ?? {}) };
  for (const [m, p] of Object.entries(register)) for (const i of p.i ?? []) images[i] = m;
  let registerChanged = false;
  let lookups = 0;

  // New packs: a cast linking a pack (its first caster may be its maker), or a pack seen in use
  const learn = async (manifest, castBy) => {
    const have = register[manifest];
    if (have?.i && (have.o || !castBy)) return;
    if (lookups++ >= MAX_NEW_PACKS) return;
    const d = await describePack(env, manifest, castBy);
    if (!d) return;
    register[manifest] = { ...d, ...(have?.o ? { o: have.o } : {}) };
    for (const i of d.i) images[i] = manifest;
    registerChanged = true;
  };
  const seen = new Set(day.seen);
  // The same cast often arrives from both networks: count it once
  const fresh = [...new Map(casts.filter((c) => !seen.has(c.hash)).map((c) => [c.hash, c])).values()].sort((a, b) => a.ts - b.ts);
  for (const c of fresh) {
    const links = [...c.embeds, ...(c.text.match(/https:\/\/\S+/g) ?? [])];
    for (const l of links) {
      const m = packLink(l);
      if (m) await learn(m, c.fid);
    }
  }

  // Which app each sticker cast came from (the same lookup cast cards use), in one call
  const withStickers = fresh.filter((c) => c.embeds.some((u) => isSticker(u, images)));
  const keys = [...new Set(withStickers.filter((c) => /^0x[0-9a-f]{64}$/i.test(c.signer)).map((c) => `${c.fid}:${c.signer.toLowerCase()}`))].slice(0, 10);
  const apps = keys.length ? ((await self(env, `/api/via?k=${keys.join(',')}`)) ?? {}) : {};
  const appOf = (c) => apps[`${c.fid}:${c.signer.toLowerCase()}`]?.name ?? 'Other';

  let counted = false;
  const catCasts = [];
  for (const c of withStickers) {
    const used = c.embeds.filter((u) => isSticker(u, images));
    for (const u of used) {
      const manifest = namedPack(u) ?? images[base(u)];
      if (!manifest) continue;
      if (!register[manifest]) await learn(manifest, null);
      if (isCatPack(manifest) && !catCasts.some((x) => x.hash === c.hash)) catCasts.push({ fid: c.fid, hash: c.hash, ts: c.ts });
      if (register[manifest]?.o === c.fid) continue; // a maker using their own stickers isn't counted
      const p = (day.p[manifest] ??= { n: 0, s: {}, a: {} });
      p.n++;
      p.s[base(u)] = (p.s[base(u)] ?? 0) + 1;
      p.a ??= {};
      p.a[appOf(c)] = (p.a[appOf(c)] ?? 0) + 1;
      p.t = Math.max(p.t ?? 0, c.ts);
      counted = true;
    }
    day.seen.push(c.hash);
  }
  // Only the latest sticker casts' ids are kept, just so the next run (which overlaps) doesn't count them twice
  day.seen = day.seen.slice(-300);
  for (const p of Object.values(day.p)) delete p.u, delete p.c; // older records kept who and which casts: not any more
  if (counted) await env.FEEDS.put(dayKey(today()), JSON.stringify(day), { expirationTtl: 9 * 86400 });
  if (registerChanged) await env.FEEDS.put(PACKS, JSON.stringify(register));
  // Cat stickers join the Cats feed's day of cat photos (cats.js keeps that list)
  if (catCasts.length) {
    const kept = (await env.FEEDS.get('cats:photos', 'json').catch(() => null)) ?? [];
    const have = new Set(kept.map((x) => x.hash));
    const add = catCasts.filter((x) => !have.has(x.hash));
    if (add.length) await env.FEEDS.put('cats:photos', JSON.stringify([...add, ...kept].sort((a, b) => b.ts - a.ts).slice(0, 300)));
  }
  console.log('sticker count', JSON.stringify({ casts: fresh.length, counted, packs: Object.keys(register).length }));
}

const json = (body, maxAge) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}` } });
const lastDays = (n) => [...Array(n)].map((_, i) => new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10));

/** GET /api/stickers/week: uses per pack over the last 7 days (for the pack page) */
export async function stickerWeek(env) {
  const days = await Promise.all(lastDays(7).map((d) => env.FEEDS.get(dayKey(d), 'json').catch(() => null)));
  const packs = {};
  for (const d of days) for (const [m, p] of Object.entries(d?.p ?? {})) packs[m] = (packs[m] ?? 0) + p.n;
  return json({ packs }, 600); // seven small reads, no server cache (so new counts show right away)
}

/** GET /api/stickers/mine?fid=: today's uses of the packs this account made (for its Notifications) */
export async function stickerMine(env, fid) {
  if (!Number.isSafeInteger(fid) || fid <= 0) return json({ owner: false, packs: [] }, 60);
  const [register, day] = await Promise.all([env.FEEDS.get(PACKS, 'json').catch(() => null), env.FEEDS.get(dayKey(today()), 'json').catch(() => null)]);
  const owned = Object.entries(register ?? {}).filter(([, p]) => p.o === fid);
  const packs = owned
    .map(([m, p]) => {
      const d = day?.p?.[m] ?? { n: 0, s: {}, a: {} };
      return { manifest: m, name: p.n, n: d.n, s: d.s, a: d.a ?? {}, t: d.t }; // counts only: never who, or which casts
    })
    .filter((p) => p.n > 0);
  return json({ owner: owned.length > 0, packs }, 120);
}

/** GET /api/stickers/uses[?pack=<pack link>]: open to any app (CORS). Counts only, never who or which casts.
 *  With a pack: { pack, today, week, days: { date: n }, stickers: { image link: n }, apps: { app: n } } (this week).
 *  Without: { packs: { <pack link>: { today, week } } }. Rebuilt at most every 5 minutes. */
export async function stickerUsesPublic(env, ctx, pack) {
  const key = new Request('https://tabbycats.party/__stickers/uses/v2');
  let all = await caches.default.match(key).then((r) => r?.json());
  if (!all) {
    const dates = lastDays(7);
    const days = await Promise.all(dates.map((d) => env.FEEDS.get(dayKey(d), 'json').catch(() => null)));
    all = {};
    days.forEach((d, i) => {
      for (const [m, p] of Object.entries(d?.p ?? {})) {
        const a = (all[m] ??= { today: 0, week: 0, days: {}, stickers: {}, apps: {} });
        a.week += p.n;
        if (i === 0) a.today = p.n;
        a.days[dates[i]] = p.n;
        for (const [img, n] of Object.entries(p.s ?? {})) a.stickers[img] = (a.stickers[img] ?? 0) + n;
        for (const [app, n] of Object.entries(p.a ?? {})) a.apps[app] = (a.apps[app] ?? 0) + n;
      }
    });
    ctx.waitUntil(caches.default.put(key, new Response(JSON.stringify(all), { headers: { 'cache-control': 'max-age=300' } })));
  }
  const body = pack
    ? { pack, ...(all[pack] ?? { today: 0, week: 0, days: {}, stickers: {}, apps: {} }) }
    : { packs: Object.fromEntries(Object.entries(all).map(([m, a]) => [m, { today: a.today, week: a.week }])) };
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300', 'access-control-allow-origin': '*' },
  });
}
