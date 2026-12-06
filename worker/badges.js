// The TabbyCats badge: accounts that have cast from TabbyCats (KV cast:<fid>, written the first time one
// of their casts signed with a TabbyCats key is confirmed on a node) get a small TabbyCats mark beside
// their name, shown only in TabbyCats. Signing in alone doesn't earn it.
// It's public anyway (Farcaster sign-in keys name TabbyCats' app account onchain); an account can hide
// its own badge (nobadge:<fid>), asked with a message signed by one of its posting keys.
import { ed25519 } from '@noble/curves/ed25519.js';
import { keyActive } from './tips.js';
import { spendWrites } from './budget.js';
import { keyExists, tabbycatsKey } from './signins.js';

const CACHE = new Request('https://badges.tabbycats.party/v2'); // v2: casters only
const reply = (data, status = 200, maxAge = 0) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store' } });

async function keys(env, prefix) {
  const out = [];
  let cursor;
  do {
    const page = await env.FEEDS.list({ prefix, cursor });
    out.push(...page.keys.map((k) => k.name.slice(prefix.length)));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

// GET /api/badges: every badged account number (cached 30 minutes at the edge: three KV lists, not one per visit)
export async function badges(env, ctx) {
  const hit = await caches.default.match(CACHE);
  if (hit) return hit;
  const [casters, hidden] = await Promise.all([keys(env, 'cast:'), keys(env, 'nobadge:')]);
  const off = new Set(hidden);
  const fids = casters.filter((f) => !off.has(f)).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const res = reply({ fids }, 200, 1800);
  ctx.waitUntil(caches.default.put(CACHE, res.clone()));
  return res;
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
  await caches.default.delete(CACHE); // this location sees it right away; others within 30 minutes
  return reply({ show });
}

// GET /api/badges/me?fid=: is this account's badge hidden? (public: the badge itself is)
export async function badgeHidden(env, fid) {
  if (!Number.isSafeInteger(fid) || fid <= 0) return reply({ error: 'Bad request' }, 400);
  return reply({ hidden: !!(await env.FEEDS.get(`nobadge:${fid}`)) });
}

// POST /api/badges/cast {fid, network, hash}: the page says it just cast. Counted only if that cast is on
// the network and signed with a TabbyCats key (same checks as the sign-in count), once per account ever.
const FARCASTER_NODE = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP_NODE = 'https://haatz.quilibrium.com';
export async function noteCast(request, env) {
  const body = await request.json().catch(() => null);
  const fid = Number(body?.fid);
  const network = body?.network === 'hypersnap' ? 'hypersnap' : 'farcaster';
  const hash = String(body?.hash ?? '').toLowerCase();
  if (!Number.isSafeInteger(fid) || fid <= 0 || !/^0x[0-9a-f]{40}$/.test(hash)) return reply({}, 400);
  if (await env.FEEDS.get(`cast:${fid}`)) return reply({ ok: true }); // already counted: no write
  const node = network === 'hypersnap' ? HYPERSNAP_NODE : FARCASTER_NODE;
  const m = await fetch(`${node}/v1/castById?fid=${fid}&hash=${hash}`).then((r) => (r.ok ? r.json() : null), () => null);
  const signer = String(m?.signer ?? '').toLowerCase();
  if (!m?.data?.castAddBody || !/^0x[0-9a-f]{64}$/.test(signer)) return reply({}, 404);
  if (!((await tabbycatsKey(fid, signer)) || (await keyExists(fid, signer)))) return reply({}, 404);
  if (!(await spendWrites(request))) return reply({}, 429);
  await env.FEEDS.put(`cast:${fid}`, new Date().toISOString().slice(0, 10));
  await caches.default.delete(CACHE);
  return reply({ ok: true });
}
