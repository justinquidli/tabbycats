import { nodeFetch } from './nodes.js';
// "via Terminus": which app a cast was posted from. Every cast is signed by a key, and every key was added
// by an app (its "request fid"): Farcaster's onchain keys carry it in their metadata, Hypersnap's
// offchain keys say it directly. Looked up once per key and kept in Cloudflare's cache for everyone
// (free; no KV writes): a key never changes app.
const FARCASTER = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP = ['https://haatz.quilibrium.com', 'https://hypersnap.imgnai.com'];
const WEEK = 7 * 86400;
const KEY = /^(\d{1,20}):(0x[0-9a-f]{64})$/;
// TabbyCats' own Hypersnap keys are approved by the account itself (no app vouches for them), but we know
// exactly how we make them: 90 days, and only these permissions. Same check as the sign-in counter.
const TABBYCATS = 3359500;
const TABBYCATS_HYPERSNAP = 4294967372; // the same app's native Hypersnap account, which vouches for its keys there
const TABBY_SCOPES = [
  'MESSAGE_TYPE_CAST_ADD,MESSAGE_TYPE_CAST_REMOVE,MESSAGE_TYPE_REACTION_ADD,MESSAGE_TYPE_REACTION_REMOVE',
  'MESSAGE_TYPE_CAST_ADD,MESSAGE_TYPE_CAST_REMOVE,MESSAGE_TYPE_REACTION_ADD,MESSAGE_TYPE_REACTION_REMOVE,MESSAGE_TYPE_LINK_ADD,MESSAGE_TYPE_LINK_REMOVE',
];

// Quilcast's keys are also approved by the account itself, always for 90 days with these permissions
// (straight from Quilcast's own code): counted as Quilcast, its account @quilcast.
const QUILCAST = 3356316;
const QUILCAST_SCOPES = 'MESSAGE_TYPE_CAST_ADD,MESSAGE_TYPE_CAST_REMOVE,MESSAGE_TYPE_REACTION_ADD,MESSAGE_TYPE_REACTION_REMOVE,MESSAGE_TYPE_LINK_ADD,MESSAGE_TYPE_LINK_REMOVE,MESSAGE_TYPE_USER_DATA_ADD';

// Terminus's early keys (before it vouched for them as @terminusapp, in early Nov 2026) were approved by the
// account itself: 90 days with these permissions, frame actions included. Confirmed by a Terminus user.
const TERMINUS = 3356928;
const TERMINUS_SCOPES = QUILCAST_SCOPES + ',MESSAGE_TYPE_FRAME_ACTION';
// …and, from the same days, the same set plus compact follow state (what its vouched 90-day keys carry):
// only keys made before November, since later self-approved keys like these may be another app's
const TERMINUS_SCOPES_2 = TERMINUS_SCOPES + ',MESSAGE_TYPE_LINK_COMPACT_STATE';
const TERMINUS_EARLY = 1793491200; // 2026-11-01

const cacheReq = (path) => new Request(`https://via.tabbycats.party/v1/${path}`);
async function cached(path, maxAge, make) {
  const hit = await caches.default.match(cacheReq(path));
  if (hit) return hit.json();
  const value = await make();
  if (value !== undefined) await caches.default.put(cacheReq(path), new Response(JSON.stringify(value ?? null), { headers: { 'cache-control': `max-age=${value === null ? 86400 : maxAge}` } }));
  return value ?? null;
}

// Any failure (a slow node timing out mid-answer, a body that isn't JSON) is just "no answer"
const getJson = (url) =>
  nodeFetch(url, {}, 5000)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

// The app (fid) that added this key, or null if no node knows the key
async function requestFid(fid, signer) {
  const nodes = BigInt(fid) >= 4294967296n ? HYPERSNAP : [FARCASTER, ...HYPERSNAP];
  for (const node of nodes) {
    const s = (await getJson(`${node}/v1/signer?fid=${fid}&signer=${signer}`))?.signer;
    if (!s) continue;
    if (s.requestFid !== undefined && s.requestFid !== null) {
      // offchain keys
      if (Number(s.requestFid) === TABBYCATS_HYPERSNAP) return TABBYCATS; // vouched for by TabbyCats' Hypersnap account
      const own = Number(s.requestFid) === Number(fid);
      if (own && Number(s.ttl) === 7776000 && TABBY_SCOPES.includes((s.scopes ?? []).join(','))) return TABBYCATS;
      if (own && Number(s.ttl) === 7776000 && (s.scopes ?? []).join(',') === QUILCAST_SCOPES) return QUILCAST;
      if (own && Number(s.ttl) === 7776000 && (s.scopes ?? []).join(',') === TERMINUS_SCOPES) return TERMINUS;
      if (own && Number(s.ttl) === 7776000 && (s.scopes ?? []).join(',') === TERMINUS_SCOPES_2 && Number(s.addedAt) < TERMINUS_EARLY) return TERMINUS;
      return Number(s.requestFid);
    }
    const meta = s.onChainEvent?.signerEventBody?.metadata; // onchain: SignedKeyRequest metadata (ABI)
    if (meta) {
      const bytes = Uint8Array.from(atob(meta), (c) => c.charCodeAt(0));
      if (bytes.length >= 64) return Number(bytes.slice(32, 64).reduce((n, b) => n * 256n + BigInt(b), 0n));
    }
    return null;
  }
  return undefined; // nobody knows it (yet): try again tomorrow
}

// Names that changed since the app's profile was written
const RENAMED = { 9152: 'Farcaster' }; // the Farcaster app's account still says "Warpcast"

// An app's name: its display name, else its username
async function appName(fid) {
  if (RENAMED[fid]) return RENAMED[fid];
  return cached(`name2/${fid}`, WEEK, async () => {
    const node = fid >= 4294967296 ? HYPERSNAP[0] : FARCASTER;
    const d = await getJson(`${node}/v1/userDataByFid?fid=${fid}`);
    if (!d) return undefined; // no answer (a node down or slow): ask again next time, never remember it as "no name"
    const get = (t) => d?.messages?.find((m) => m.data?.userDataBody?.type === t)?.data.userDataBody.value;
    const name = get('USER_DATA_TYPE_DISPLAY') || get('USER_DATA_TYPE_USERNAME');
    return typeof name === 'string' ? name.slice(0, 40) : null;
  });
}

/** GET /api/via?k=fid:signer,fid:signer… → { "fid:signer": { fid, name } | null } (null: posted by the
 *  account's own key, or unknown) */
export async function viaApps(url) {
  const keys = [...new Set((url.searchParams.get('k') ?? '').toLowerCase().split(','))].filter((k) => KEY.test(k)).slice(0, 40);
  const out = {};
  await Promise.all(
    keys.map(async (k) => {
      const [, fid, signer] = k.match(KEY);
      try {
        const app = await cached(`key5/${fid}/${signer}`, WEEK, () => requestFid(fid, signer)); // key5: since Terminus's early keys are named too
        out[k] = app && app !== Number(fid) ? { fid: app, name: await appName(app) } : null;
      } catch (e) {
        // one bad lookup shouldn't sink the batch: this key just goes unlabelled (and isn't remembered)
        console.log('via failed', k, String(e));
        out[k] = null;
      }
    }),
  );
  return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' } });
}

/** The app (fid) that added this key, cached like the "via" labels: for the weekly streak check */
export const appOfKey = (fid, signer) => cached(`key5/${fid}/${signer}`, WEEK, () => requestFid(fid, signer));
export const TABBYCATS_APP = TABBYCATS;
