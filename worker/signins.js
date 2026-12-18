import { spendWrites } from './budget.js';
import { decodeAbiParameters, decodeEventLog, encodeEventTopics, parseAbiItem, toHex } from 'viem';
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

// ── Farcaster sign-ins, counted ──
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

// ── Farcaster sign-ins, from the chain ──
// The page only reports a sign-in it sees finish, so one approved after its tab closed (or whose report
// never got through) went uncounted, and with it the badge and weekly rewards. Every 30 minutes the cron
// reads the last 2 hours of KeyRegistry Add events on Optimism (a block every 2 seconds) and counts any key
// TabbyCats requested. The overlap rides out a few failed runs; nothing is written unless an account is new.
const KEY_REGISTRY = '0x00000000Fc1237824fb747aBDE0FF18990E59b7e';
const ADD_EVENT = parseAbiItem('event Add(uint256 indexed fid, uint32 indexed keyType, bytes indexed key, bytes keyBytes, uint8 metadataType, bytes metadata)');
const OPTIMISM_RPC = ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com'];
const SCAN_BLOCKS = 3600n;

async function rpc(method, params) {
  for (const url of OPTIMISM_RPC) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10000) });
      const j = await r.json();
      if (j.result !== undefined) return j.result;
    } catch {
      /* try the other one */
    }
  }
  throw new Error(`${method} failed on every Optimism RPC`);
}

export async function syncFarcasterSignins(env) {
  const head = BigInt(await rpc('eth_blockNumber', []));
  const logs = await rpc('eth_getLogs', [{ address: KEY_REGISTRY, topics: [encodeEventTopics({ abi: [ADD_EVENT], eventName: 'Add' })[0]], fromBlock: toHex(head - SCAN_BLOCKS), toBlock: toHex(head) }]);
  const added = [];
  for (const log of logs) {
    try {
      const { args } = decodeEventLog({ abi: [ADD_EVENT], data: log.data, topics: log.topics });
      const fid = Number(args.fid);
      if (fid === APP_FID) continue;
      const [meta] = decodeAbiParameters([{ type: 'tuple', components: [{ type: 'uint256' }, { type: 'address' }, { type: 'bytes' }, { type: 'uint256' }] }], args.metadata);
      if (meta[0] !== BigInt(APP_FID) || (await env.FEEDS.get(`fc:${fid}`))) continue;
      await env.FEEDS.put(`fc:${fid}`, JSON.stringify({ first: new Date().toISOString().slice(0, 10), chain: true }));
      added.push(fid);
    } catch {
      /* not a key request we can read: skip it */
    }
  }
  return { scanned: logs.length, added };
}
