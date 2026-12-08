// The TabbyCats badge: accounts that have cast from TabbyCats in the last 14 days get a small TabbyCats
// paw beside their name, shown only in TabbyCats. KV cast:<fid> holds the day of the latest confirmed
// cast signed with a TabbyCats key (as metadata too, so one list reads every date). Signing in alone
// doesn't earn it, and it lapses after 14 days without a TabbyCats cast.
const DAYS = 14;
// It's public anyway (Farcaster sign-in keys name TabbyCats' app account onchain); an account can hide
// its own badge (nobadge:<fid>), asked with a message signed by one of its posting keys.
import { ed25519 } from '@noble/curves/ed25519.js';
import { keyActive } from './tips.js';
import { spendWrites } from './budget.js';
import { keyExists, tabbycatsKey } from './signins.js';

const CACHE = new Request('https://badges.tabbycats.party/v4'); // v4: cast in the last 14 days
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
  const hit = await caches.default.match(CACHE);
  if (hit) return fresh(hit);
  const since = new Date(Date.now() - DAYS * 86400000).toISOString().slice(0, 10);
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
  if (!(await spendWrites(request))) return reply({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  if (show) await env.FEEDS.delete(`nobadge:${fid}`);
  else await env.FEEDS.put(`nobadge:${fid}`, '1');
  await caches.default.delete(CACHE); // this location sees it right away; others within 2 hours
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
  if ((await env.FEEDS.get(`cast:${fid}`)) === today) return reply({ ok: true }); // already counted today: no write
  // The page asks right after sending, often before the cast is in a block yet: look again after a short wait
  let m = null;
  for (const wait of [0, 2000, 5000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    for (const node of network === 'hypersnap' ? [HYPERSNAP_NODE] : FARCASTER_NODES) {
      m = await fetch(`${node}/v1/castById?fid=${fid}&hash=${hash}`, { signal: AbortSignal.timeout(4000) }).then((r) => (r.ok ? r.json() : null), () => null);
      if (m) break;
    }
    if (m) break;
  }
  const signer = String(m?.signer ?? '').toLowerCase();
  if (!m?.data?.castAddBody || !/^0x[0-9a-f]{64}$/.test(signer)) return reply({}, 404);
  if (!((await tabbycatsKey(fid, signer)) || (await keyExists(fid, signer)))) return reply({}, 404);
  if (!(await spendWrites(request))) return reply({}, 429);
  await env.FEEDS.put(`cast:${fid}`, today, { metadata: { d: today } });
  await caches.default.delete(CACHE);
  return reply({ ok: true });
}
