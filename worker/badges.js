// The TabbyCats badge: accounts that have cast from TabbyCats in the last 7 days get a small TabbyCats
// paw beside their name, shown only in TabbyCats. KV cast:<fid> holds the day of the latest confirmed
// cast signed with a TabbyCats key (as metadata too, so one list reads every date). Signing in alone
// doesn't earn it, and it lapses after 7 days without a TabbyCats cast.
const DAYS = 7;
const sinceWindow = (at = Date.now()) => new Date(at - DAYS * 86400000).toISOString().slice(0, 10);
// It's public anyway (Farcaster sign-in keys name TabbyCats' app account onchain); an account can hide
// its own badge (nobadge:<fid>), asked with a message signed by one of its posting keys.
import { ed25519 } from '@noble/curves/ed25519.js';
import { keyActive } from './tips.js';
import { spendWrites } from './budget.js';
import { keyExists, tabbycatsKey } from './signins.js';
import { nodeFetch } from './nodes.js';

// The list is cached per Cloudflare data center, and clearing a cache only reaches the one data center
// that runs the request. So every badge change writes a new stamp (badges:v) and the cached copy is kept
// under that stamp: every data center sees the change within a minute (KV's own spread), not 2 hours.
const STAMP = 'badges:v';
const cacheFor = (v) => new Request(`https://badges.tabbycats.party/v6?v=${encodeURIComponent(v)}`); // v6: 7-day window
const changed = (env) => env.FEEDS.put(STAMP, String(Date.now()));
const reply = (data, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' } });

async function keys(env, prefix, keep = () => true) {
  const out = [];
  let cursor;
  do {
    const page = await env.FEEDS.list({ prefix, cursor });
    out.push(...page.keys.filter(keep).map((k) => k.name.slice(prefix.length)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

// GET /api/badges: every badged account number (cached 2 hours per Cloudflare data center: KV lists add up with visitors' locations)
export async function badges(env, ctx) {
  // Kept 2 hours at the edge, but browsers must ask again each time (Cloudflare had stretched their
  // copy to 4 hours, so a new badge took that long to show): an edge hit costs no KV reads
  const fresh = (res) => new Response(res.body, { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-cache' } });
  const CACHE = cacheFor((await env.FEEDS.get(STAMP, { cacheTtl: 60 })) ?? '0');
  const hit = await caches.default.match(CACHE);
  if (hit) return fresh(hit);
  const since = sinceWindow();
  const recent = (k) => typeof k.metadata?.d === 'string' && k.metadata.d >= since;
  const [casters, hidden] = await Promise.all([keys(env, 'cast:', recent), keys(env, 'nobadge:')]);
  const off = new Set(hidden);
  const fids = casters.filter((f) => !off.has(f)).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const res = reply({ fids }, 200, 7200);
  ctx.waitUntil(caches.default.put(CACHE, res.clone()));
  return fresh(res);
}

export const BADGE_MESSAGE = (fid, show, at) => `TabbyCats: ${show ? 'show' : 'hide'} the TabbyCats badge for account ${fid} (${at})`;

// POST /api/badges/me {fid, show, signer, at, signature}: only the account itself can hide or show its badge
export async function setBadge(request, env) {
  const body = await request.json().catch(() => null);
  const fid = Number(body?.fid);
  const show = body?.show === true;
  const signer = String(body?.signer ?? '').toLowerCase();
  const at = String(body?.at ?? '');
  const sig = String(body?.signature ?? '');
  if (!Number.isSafeInteger(fid) || fid <= 0 || !/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig)) return reply({ error: 'Bad request' }, 400);
  if (!(Math.abs(Date.now() - Date.parse(at)) < 10 * 60 * 1000)) return reply({ error: 'That took too long. Try again.' }, 400);
  const hex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((b) => parseInt(b, 16)));
  if (!ed25519.verify(hex(sig), new TextEncoder().encode(BADGE_MESSAGE(fid, show, at)), hex(signer), { zip215: false })) return reply({ error: "That signature didn't check out." }, 403);
  if (!(await keyActive(fid, signer))) return reply({ error: "That key isn't this account's." }, 403);
  const hiddenNow = !!(await env.FEEDS.get(`nobadge:${fid}`));
  if (hiddenNow !== show) return reply({ show }); // already that way: no write
  if (!(await spendWrites(request, 2))) return reply({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  if (show) await env.FEEDS.delete(`nobadge:${fid}`);
  else await env.FEEDS.put(`nobadge:${fid}`, '1');
  await changed(env);
  return reply({ show });
}

// GET /api/badges/me?fid=: is this account's badge hidden? (public: the badge itself is)
export async function badgeHidden(env, fid) {
  if (!Number.isSafeInteger(fid) || fid <= 0) return reply({ error: 'Bad request' }, 400);
  return reply({ hidden: !!(await env.FEEDS.get(`nobadge:${fid}`)) });
}

// POST /api/badges/cast {fid, network, hash}: the page says it just cast. Counted only if that cast is on
// the network and signed with a TabbyCats key (same checks as the sign-in count), at most once a day.
// Any one Farcaster node can fall behind (snap stalled for hours on Dec 8), so a cast missing from one is looked for on the next
const FARCASTER_NODES = ['https://snap.farcaster.xyz:3381', 'https://crackle.farcaster.xyz:3381', 'https://rho.farcaster.xyz:3381'];
const HYPERSNAP_NODE = 'https://haatz.quilibrium.com';
export async function noteCast(request, env) {
  const body = await request.json().catch(() => null);
  const fid = Number(body?.fid);
  const network = body?.network === 'hypersnap' ? 'hypersnap' : 'farcaster';
  const hash = String(body?.hash ?? '').toLowerCase();
  if (!Number.isSafeInteger(fid) || fid <= 0 || !/^0x[0-9a-f]{40}$/.test(hash)) return reply({}, 400);
  const today = new Date().toISOString().slice(0, 10);
  const had = await env.FEEDS.get(`cast:${fid}`);
  if (had === today) return reply({ ok: true }); // already counted today: no write
  // The page asks right after sending, often before the cast is in a block yet: look again after a short wait
  let m = null;
  for (const wait of [0, 2000, 5000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    for (const node of network === 'hypersnap' ? [HYPERSNAP_NODE] : FARCASTER_NODES) {
      m = await nodeFetch(`${node}/v1/castById?fid=${fid}&hash=${hash}`, {}, 4000).then((r) => (r.ok ? r.json() : null), () => null);
      if (m) break;
    }
    if (m) break;
  }
  const signer = String(m?.signer ?? '').toLowerCase();
  if (!m?.data?.castAddBody || !/^0x[0-9a-f]{64}$/.test(signer)) return reply({}, 404);
  if (!((await tabbycatsKey(fid, signer)) || (await keyExists(fid, signer)))) return reply({}, 404);
  if (!(await spendWrites(request, 2))) return reply({}, 429);
  await env.FEEDS.put(`cast:${fid}`, today, { metadata: { d: today } });
  // Only a new badge changes the list; a badge renewed for another day is already in it
  if (!had || had < sinceWindow()) await changed(env);
  return reply({ ok: true });
}

// ── The badge rule, applied by the Worker itself ──
// The page's report above gives the badge at once, but a report can be lost (a lagging node, a closed
// tab). So every signed-in account is also checked against the network on a schedule: one account per
// cron tick (every 2 minutes), each about every 2 hours. The rule: a cast signed with a TabbyCats key
// in the last 7 days. Nothing else gives or keeps it; it lapses on its own when the latest such cast
// is over 7 days old. KV writes only when an account's latest TabbyCats cast day moves forward.
const APP_FID = 3359500n; // TabbyCats' app account on Farcaster (requests its onchain keys)
const EPOCH = 1609459200; // Farcaster timestamps count seconds from 2021-01-01
const ACCOUNTS = new Request('https://badges.tabbycats.party/accounts-v1');

async function signedInFids(env) {
  const hit = await caches.default.match(ACCOUNTS);
  if (hit) return hit.json();
  const fids = [...new Set([...(await keys(env, 'fc:')), ...(await keys(env, 'hs:'))].map(Number))].filter((n) => Number.isSafeInteger(n) && n > 0).sort((a, b) => a - b);
  // Kept 6 hours, so new sign-ins join within a few hours and the lists stay a few a day
  await caches.default.put(ACCOUNTS, new Response(JSON.stringify(fids), { headers: { 'cache-control': 'max-age=21600' } }));
  return fids;
}

const getJson = (url) => nodeFetch(url, {}, 8000).then((r) => (r.ok ? r.json() : null), () => null);

// Casts from the last 7 days, newest first (a few pages at most)
async function recentCasts(base, fid, since) {
  const out = [];
  let token = '';
  for (let page = 0; page < 3; page++) {
    const d = await getJson(`${base}/v1/castsByFid?fid=${fid}&pageSize=100&reverse=true${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    if (!d?.messages) return out;
    for (const m of d.messages) {
      const ts = Number(m?.data?.timestamp);
      if (!Number.isFinite(ts) || ts + EPOCH < since) return out;
      if (m?.data?.castAddBody && typeof m.signer === 'string') out.push({ ts: (ts + EPOCH) * 1000, signer: m.signer.toLowerCase() });
    }
    token = d.nextPageToken;
    if (!token) return out;
  }
  return out;
}

// The day (YYYY-MM-DD) of this account's latest cast signed with a TabbyCats key, or null
export async function latestTabbyCast(fid) {
  const since = Math.floor(Date.now() / 1000) - DAYS * 86400;
  let latest = 0;
  // Farcaster: the onchain keys TabbyCats' app account asked for
  let fc = null;
  for (const node of FARCASTER_NODES) {
    fc = await getJson(`${node}/v1/onChainEventsByFid?fid=${fid}&event_type=EVENT_TYPE_SIGNER`);
    if (fc) {
      const mine = new Set();
      for (const e of fc.events ?? []) {
        const b = e?.signerEventBody;
        if (!b?.metadata || typeof b.key !== 'string') continue;
        const bytes = Uint8Array.from(atob(b.metadata), (c) => c.charCodeAt(0));
        if (bytes.slice(32, 64).reduce((n, x) => n * 256n + BigInt(x), 0n) === APP_FID) mine.add(b.key.toLowerCase());
      }
      if (mine.size) for (const c of await recentCasts(node, fid, since)) if (mine.has(c.signer)) { latest = Math.max(latest, c.ts); break; }
      break;
    }
  }
  // Hypersnap: TabbyCats' offchain keys, checked one distinct key at a time (an account uses few)
  const seen = new Map();
  for (const c of await recentCasts(HYPERSNAP_NODE, fid, since)) {
    if (c.ts <= latest) break;
    if (!seen.has(c.signer)) seen.set(c.signer, await keyExists(fid, c.signer));
    if (seen.get(c.signer)) { latest = c.ts; break; }
  }
  return latest ? new Date(latest).toISOString().slice(0, 10) : null;
}

// One cron tick: check the next account in turn
export async function sweepBadges(env, at = Date.now()) {
  const fids = await signedInFids(env);
  if (!fids.length) return null;
  const fid = fids[Math.floor(at / 120000) % fids.length];
  const had = await env.FEEDS.get(`cast:${fid}`);
  // Already recorded today: nothing newer to find, so no node reads
  if (had === new Date(at).toISOString().slice(0, 10)) return { fid, had, skipped: true };
  const day = await latestTabbyCast(fid);
  if (day && (!had || day > had)) {
    await env.FEEDS.put(`cast:${fid}`, day, { metadata: { d: day } });
    if (!had || had < sinceWindow(at)) await changed(env);
  }
  return { fid, day, had };
}
