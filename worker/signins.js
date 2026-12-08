import { spendWrites } from './budget.js';
// Counts Hypersnap sign-ins. They leave no record that names TabbyCats (unlike Farcaster's,
// which are onchain), so after one succeeds the page tells us the fid. We keep only the fid
// and dates (plus the public posting key, to count what it signs): no IP, no browser details.
// List them with: wrangler kv key list --binding FEEDS --prefix hs: --remote
const HYPERSNAP_NODES = ['https://haatz.quilibrium.com', 'https://hypersnap.rainonmeproductions.com'];
const HEX_KEY = /^0x[0-9a-f]{64}$/;

// Only count it if the node really has that posting key for that fid AND it looks like one TabbyCats
// made (added through Hypersnap by the account itself, casts and reactions only, 90 days), so other
// apps' public keys can't pad the tally.
// TabbyCats keys: casts and reactions, and (since Dec 2026) follows too
const TABBY_SCOPES = [
  'MESSAGE_TYPE_CAST_ADD,MESSAGE_TYPE_CAST_REMOVE,MESSAGE_TYPE_REACTION_ADD,MESSAGE_TYPE_REACTION_REMOVE',
  'MESSAGE_TYPE_CAST_ADD,MESSAGE_TYPE_CAST_REMOVE,MESSAGE_TYPE_REACTION_ADD,MESSAGE_TYPE_REACTION_REMOVE,MESSAGE_TYPE_LINK_ADD,MESSAGE_TYPE_LINK_REMOVE',
];
const TABBY_HYPERSNAP = 4294967372; // @tabbycats on Hypersnap
export async function keyExists(fid, signer) {
  for (const node of HYPERSNAP_NODES) {
    try {
      const r = await fetch(`${node}/v1/signer?fid=${fid}&signer=${signer}`);
      if (r.ok) {
        const k = (await r.json())?.signer;
        if (k?.source !== 'SIGNER_SOURCE_OFFCHAIN') return false;
        if (Number(k.requestFid) === TABBY_HYPERSNAP) return true; // vouched for by TabbyCats (since Dec 2026)
        return Number(k.requestFid) === fid && Number(k.ttl) === 7776000 && TABBY_SCOPES.includes((k.scopes ?? []).join(','));
      }
      if (r.status < 500) return false;
    } catch {
      /* try the other node */
    }
  }
  return false;
}

export async function noteSignin(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const fid = Number(body?.fid);
  const signer = String(body?.signer ?? '').toLowerCase();
  if (!Number.isSafeInteger(fid) || fid <= 0 || !HEX_KEY.test(signer)) return new Response(null, { status: 400 });
  const key = `hs:${fid}`;
  const prev = JSON.parse((await env.FEEDS.get(key)) ?? 'null');
  if (prev?.keys?.includes(signer)) return new Response(null, { status: 204 }); // already counted: no write
  if (!(await keyExists(fid, signer))) return new Response(null, { status: 404 });
  if (!(await spendWrites(request))) return new Response(null, { status: 429 });

  const today = new Date().toISOString().slice(0, 10);
  // keys: the public posting keys TabbyCats made for this account, so activity signed with them can
  // be counted (like Farcaster's, whose keys name the app onchain). Public, nothing secret.
  const keys = [...new Set([...(prev?.keys ?? []), signer])].slice(-5);
  await env.FEEDS.put(key, JSON.stringify({ first: prev?.first ?? today, last: today, times: (prev?.times ?? 0) + 1, keys }));
  return new Response(null, { status: 204 });
}

// ── Farcaster sign-ins, for the sign-in race (the logo cat wears the leading network's emoji) ──
// Farcaster keys are onchain, but scanning the chain on every visit is slow, so the page reports a
// finished sign-in too. Only counted if Farcaster has that key for that fid AND TabbyCats' app
// account (fid 3359500) requested it, so other apps' keys can't pad the tally.
// snap first; crackle and rho when snap doesn't have it (any one node can fall behind)
const FARCASTER_NODES = ['https://snap.farcaster.xyz:3381', 'https://crackle.farcaster.xyz:3381', 'https://rho.farcaster.xyz:3381'];
const APP_FID = 3359500;

export async function tabbycatsKey(fid, signer) {
  try {
    let r;
    for (const node of FARCASTER_NODES) {
      r = await fetch(`${node}/v1/signer?fid=${fid}&signer=${signer}`, { signal: AbortSignal.timeout(4000) }).catch(() => null);
      if (r?.ok) break;
    }
    if (!r?.ok) return false;
    const meta = (await r.json())?.signer?.onChainEvent?.signerEventBody?.metadata;
    if (!meta) return false;
    const bytes = Uint8Array.from(atob(meta), (c) => c.charCodeAt(0));
    // SignedKeyRequestMetadata (ABI): offset word, then requestFid as the next 32-byte word
    const requestFid = bytes.slice(32, 64).reduce((n, b) => n * 256n + BigInt(b), 0n);
    return requestFid === BigInt(APP_FID);
  } catch {
    return false;
  }
}

export async function noteFarcasterSignin(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return new Response(null, { status: 400 });
  }
  const fid = Number(body?.fid);
  const signer = String(body?.signer ?? '').toLowerCase();
  if (!Number.isSafeInteger(fid) || fid <= 0 || fid === APP_FID || !HEX_KEY.test(signer)) return new Response(null, { status: 400 });
  if (await env.FEEDS.get(`fc:${fid}`)) return new Response(null, { status: 204 }); // already counted: no write
  if (!(await tabbycatsKey(fid, signer))) return new Response(null, { status: 404 });
  if (!(await spendWrites(request))) return new Response(null, { status: 429 });
  await env.FEEDS.put(`fc:${fid}`, JSON.stringify({ first: new Date().toISOString().slice(0, 10) }));
  return new Response(null, { status: 204 });
}

async function countKeys(env, prefix) {
  let n = 0;
  let cursor;
  do {
    const page = await env.FEEDS.list({ prefix, cursor });
    n += page.keys.length;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return n;
}

// GET /api/race: how many accounts signed in each way (accounts that did both count for both).
// Cached for 6 hours (per Cloudflare data center, so lists add up with visitors' locations): an easter egg doesn't need fresher.
export async function signinRace(request, env, ctx) {
  const cache = caches.default;
  const key = new Request('https://tabbycats.party/api/race-v1');
  const hit = await cache.match(key);
  if (hit) return hit;
  const [farcaster, hypersnap] = await Promise.all([countKeys(env, 'fc:'), countKeys(env, 'hs:')]);
  const res = new Response(JSON.stringify({ farcaster, hypersnap }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=21600' },
  });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}
