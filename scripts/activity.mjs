// Usage (from the repo root): node scripts/activity.mjs   (needs wrangler logged in, for the KV sign-in records)
// TabbyCats "publishing app" stats across both networks.
//  - Farcaster keys: requested by the app account (fid 3359500) on Optimism's KeyRegistry.
//  - Hypersnap keys: TabbyCats' fingerprint, casts+reactions only (4 scopes) with a 90-day TTL; or,
//    for the first hour after launch (Nov 27 12:13-14:01 UTC, broader scopes), a 90-day key added in
//    that hour by an account that signed in to TabbyCats that day.
// Counts casts, replies, likes and recasts signed by those keys since launch, on both nodes, each
// message once.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createPublicClient, http, parseAbiItem, decodeAbiParameters } from 'viem';
import { optimism } from 'viem/chains';

const APP = 3359500n;
const SKIP = new Set([3359500]); // the app account itself
const FC = 'https://snap.farcaster.xyz:3381';
const HS = 'https://haatz.quilibrium.com';
const FC_EPOCH = 1609459200;
const SINCE = Date.parse('2026-11-27T00:00:00Z');
const EARLY = [Date.parse('2026-11-27T12:10:00Z') / 1000, Date.parse('2026-11-27T14:05:00Z') / 1000];
const TTL = 7776000;
const TABBY_SCOPES = 'MESSAGE_TYPE_CAST_ADD,MESSAGE_TYPE_CAST_REMOVE,MESSAGE_TYPE_REACTION_ADD,MESSAGE_TYPE_REACTION_REMOVE';

// --- Farcaster keys from the KeyRegistry ---
// Two public Optimism services: either can silently return an empty answer, so ask both and combine
const clients = ['https://mainnet.optimism.io', 'https://optimism-rpc.publicnode.com'].map((url) => createPublicClient({ chain: optimism, transport: http(url) }));
const c = clients[0];
const ev = parseAbiItem('event Add(uint256 indexed fid, uint32 indexed keyType, bytes indexed key, bytes keyBytes, uint8 metadataType, bytes metadata)');
const head = await c.getBlockNumber();
const keys = new Map(); // fid -> Map(key -> where)
const addKey = (fid, key, where) => {
  if (!keys.has(fid)) keys.set(fid, new Map());
  keys.get(fid).set(key.toLowerCase(), where);
};
// Back to launch day, however long ago (Optimism makes a block every 2 seconds), with a day to spare
const back = BigInt(Math.ceil((Date.now() - SINCE) / 2000)) + 43_200n;
const getLogs = async (client, from, to) => {
  for (let t = 0; ; t++) {
    try { return await client.getLogs({ address: '0x00000000Fc1237824fb747aBDE0FF18990E59b7e', event: ev, fromBlock: from, toBlock: to }); }
    catch (e) { if (t > 3) return null; await new Promise((r) => setTimeout(r, 1500)); }
  }
};
for (let from = head - back; from <= head; from += 9_999n) {
  const to = from + 9_998n > head ? head : from + 9_998n;
  const answers = await Promise.all(clients.map((cl) => getLogs(cl, from, to)));
  if (answers.every((a) => a === null)) throw new Error(`Couldn't read blocks ${from}-${to} from either Optimism service`);
  const logs = answers.flatMap((a) => a ?? []);
  for (const l of logs) {
    try {
      const [m] = decodeAbiParameters([{ type: 'tuple', components: [{ name: 'requestFid', type: 'uint256' }, { name: 'requestSigner', type: 'address' }, { name: 'signature', type: 'bytes' }, { name: 'deadline', type: 'uint256' }] }], l.args.metadata);
      if (m.requestFid === APP) addKey(Number(l.args.fid), l.args.keyBytes, 'farcaster');
    } catch {}
  }
}

// --- Hypersnap sign-in records (KV), for who signed in when ---
const kv = (args) => execFileSync('npx', ['-y', 'wrangler@4.168.0', 'kv', ...args, '--binding', 'FEEDS', '--remote'], { env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: '70232bca15be556c80997d39d49a5afc' }, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
const hsRecords = new Map();
for (const { name } of JSON.parse(kv(['key', 'list', '--prefix', 'hs:']))) hsRecords.set(Number(name.slice(3)), JSON.parse(kv(['key', 'get', name])));

// --- Hypersnap keys by fingerprint, for everyone known ---
const people = new Set([...keys.keys(), ...hsRecords.keys(), 8004]);
for (const fid of people) {
  const d = await fetch(`${HS}/v1/signersByFid?fid=${fid}`).then((r) => r.json()).catch(() => ({}));
  for (const s of d.signers ?? []) {
    if (s.source !== 'SIGNER_SOURCE_OFFCHAIN' || s.ttl !== TTL) continue;
    const exact = (s.scopes ?? []).join(',') === TABBY_SCOPES && s.addedAt >= EARLY[0];
    const early = s.addedAt >= EARLY[0] && s.addedAt <= EARLY[1] && (hsRecords.get(fid)?.first === '2026-11-27' || fid === 8004);
    const recorded = (hsRecords.get(fid)?.keys ?? []).includes(String(s.key).toLowerCase());
    if (exact || early || recorded) addKey(fid, s.key, 'hypersnap');
  }
}

// --- Count what each key signed, on both nodes, each message once ---
async function page(node, path) {
  const out = [];
  let token = '';
  for (let i = 0; i < 20; i++) {
    const r = await fetch(`${node}${path}&pageSize=1000&reverse=true${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`).catch(() => null);
    if (!r?.ok) break;
    const d = JSON.parse(await r.text(), (k, v) => (k === 'fid' ? Number(v) : v));
    const msgs = d.messages ?? [];
    out.push(...msgs);
    const last = msgs[msgs.length - 1];
    if (!d.nextPageToken || !last || (FC_EPOCH + last.data.timestamp) * 1000 < SINCE) break;
    token = d.nextPageToken;
  }
  return out.filter((m) => (FC_EPOCH + m.data.timestamp) * 1000 >= SINCE);
}
const name = async (fid) => {
  const r = await fetch(`${HS}/v1/userDataByFid?fid=${fid}`).then((x) => x.text()).catch(() => '');
  const d = r ? JSON.parse(r) : {};
  const get = (t) => (d.messages ?? []).find((m) => m.data?.userDataBody?.type === t)?.data.userDataBody.value;
  return get('USER_DATA_TYPE_USERNAME') ? `@${get('USER_DATA_TYPE_USERNAME')}` : get('USER_DATA_TYPE_DISPLAY') ?? `fid ${fid}`;
};

const rows = [];
for (const [fid, ks] of keys) {
  if (SKIP.has(fid)) continue;
  const seen = new Map(); // hash -> message
  for (const node of fid >= 2 ** 32 ? [HS] : [FC, HS]) {
    for (const path of [`/v1/castsByFid?fid=${fid}`, `/v1/reactionsByFid?fid=${fid}&reaction_type=Like`, `/v1/reactionsByFid?fid=${fid}&reaction_type=Recast`]) {
      for (const m of await page(node, path)) if (ks.has(String(m.signer).toLowerCase())) seen.set(m.hash, m);
    }
  }
  const msgs = [...seen.values()];
  const cast = msgs.filter((m) => m.data.castAddBody);
  const replies = cast.filter((m) => m.data.castAddBody.parentCastId || m.data.castAddBody.parentUrl).length;
  const likes = msgs.filter((m) => m.data.reactionBody?.type === 'REACTION_TYPE_LIKE').length;
  const recasts = msgs.filter((m) => m.data.reactionBody?.type === 'REACTION_TYPE_RECAST').length;
  const via = [...new Set(ks.values())].join(' + ');
  rows.push({ user: await name(fid), fid, via, casts: cast.length - replies, replies, likes, recasts, total: cast.length + likes + recasts });
}
rows.sort((a, b) => b.total - a.total || a.user.localeCompare(b.user));

console.log(`${'user'.padEnd(22)}${'via'.padEnd(22)}${'casts'.padStart(6)}${'replies'.padStart(8)}${'likes'.padStart(7)}${'recasts'.padStart(8)}${'total'.padStart(7)}`);
for (const r of rows) console.log(`${r.user.slice(0, 21).padEnd(22)}${r.via.padEnd(22)}${String(r.casts).padStart(6)}${String(r.replies).padStart(8)}${String(r.likes).padStart(7)}${String(r.recasts).padStart(8)}${String(r.total).padStart(7)}`);
console.log(`people: ${rows.length} | active: ${rows.filter((r) => r.total).length} | actions: ${rows.reduce((a, r) => a + r.total, 0)}`);
