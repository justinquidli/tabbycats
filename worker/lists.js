// Portable lists ("caster-list" v1): a list of accounts (or words) any app can read, host and add.
//  - Every shared TabbyCats list is readable at tabbycats.party/f/<id>.json (open to any site), and its
//    page names that address with <link rel="alternate" type="application/caster-list+json">.
//  - Any app can host lists on its own domain the same way; TabbyCats adds a list from any such link.
// See "Portable lists" in the README.
import { publicUrl } from './unfurl.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { keyActive } from './tips.js';
import { spendWrites } from './budget.js';
import { nodeFetch } from './nodes.js';
import { farcasterUser } from './casts.js';

const TYPE = 'application/caster-list+json';
const MAX_BYTES = 256 * 1024;
const MAX_ACCOUNTS = 1000;
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

// ── Self-verifying lists ──
// The curator signs the list's contents (not just its id) with their Farcaster/Hypersnap posting key
// (ed25519). The proof travels with the list, so any app can check it without asking TabbyCats:
//   1. contentHash = sha256 of the canonical contents (below), recomputed from the list itself
//   2. the signature is valid for PROOF_MESSAGE(fid, contentHash, signedAt) under proof.signer
//   3. proof.signer is an active key of proof.fid on a public Farcaster or Hypersnap node
// Change one account and the hash, so the proof, no longer matches.
// Everything a reader sees is signed: name, description, emoji, network, accounts, words, filter, and the
// curator's view settings (hide replies, apps whose casts are hidden, languages) when the list has any.
// A list with an `id` also signs its id and revision, so an older version can't pass as the current one
// (readers keep the highest revision they've accepted). Lists signed before ids existed hash without them;
// lists without view settings hash exactly as they did before view settings existed.
export const hasView = (l) => l.hideReplies === true || (Array.isArray(l.hideApps) && l.hideApps.length > 0) || (Array.isArray(l.languages) && l.languages.length > 0);
const viewPart = (l) => (hasView(l) ? [l.hideReplies === true, Array.isArray(l.hideApps) ? l.hideApps.map((a) => Number(a?.fid)) : [], l.languages ?? []] : []); // a hideApps that isn't a list hashes as none (the proof then fails rather than the check throwing), as Quilcast does
export const canonical = (l) =>
  l.id
    ? JSON.stringify(['caster-list', 1, l.id, l.revision, l.name, l.description ?? '', l.emoji ?? '', l.network, l.accounts ?? [], l.words ?? [], l.only ?? [], ...viewPart(l)])
    : JSON.stringify(['caster-list', 1, l.name, l.description ?? '', l.emoji ?? '', l.network, l.accounts ?? [], l.words ?? [], l.only ?? [], ...viewPart(l)]);
export const PROOF_MESSAGE = (fid, hash, at) => `caster-list v1\ncurator fid: ${fid}\ncontent: sha256:${hash}\nsigned at: ${at}`;
async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
const contentOf = (f) => ({ ...(f.lid ? { id: f.lid, revision: f.rev ?? 1 } : {}), name: f.n, description: f.d ?? '', emoji: f.e ?? '', network: f.src ?? 'combined', accounts: f.k === 'keywords' ? [] : f.m, words: f.k === 'keywords' ? f.w : [], only: f.o ?? [], ...viewOf(f) });
// A stored share's view settings (hr, hv, lg) as the portable list names them
const viewOf = (f) => ({ ...(f.hr === true ? { hideReplies: true } : {}), ...(f.hv?.length ? { hideApps: f.hv.map((a) => ({ fid: a.fid, name: a.name })) } : {}), ...(f.lg?.length ? { languages: f.lg } : {}) });
export const contentHash = (f) => sha256hex(canonical(contentOf(f)));

/** A stored TabbyCats share (compact fields) as a portable list, with its proof when the proof still matches */
// The curator's proof lives in its own record (proof:<id>), so signing never rewrites the list itself
// (a list saved a moment earlier can't be overwritten by a slightly older copy)
export const proofKey = (id) => `proof:${id}`;
export const readProof = (env, id) => env.FEEDS.get(proofKey(id), 'json').catch(() => null);

export async function toPortable(id, f, stored) {
  const hash = await contentHash(f);
  const proof = stored && stored.contentHash === `sha256:${hash}` ? stored : null;
  const keywords = f.k === 'keywords';
  const curator = Array.isArray(f.by) ? { network: f.by[0] === 'h' ? 'hypersnap' : 'farcaster', fid: f.by[1], ...(f.by[2] ? { username: f.by[2] } : {}) } : undefined;
  return {
    format: 'caster-list',
    version: 1,
    ...(f.lid ? { id: f.lid, revision: f.rev ?? 1 } : {}), // stays the same across edits and mirrors; revision goes up with every change
    name: f.n,
    ...(f.d ? { description: f.d } : {}),
    ...(f.e ? { emoji: f.e } : {}),
    network: f.src ?? 'combined', // farcaster, hypersnap, or combined (both)
    accounts: keywords ? [] : f.m,
    ...(keywords ? { words: f.w } : {}),
    ...(f.o?.length ? { only: f.o } : {}),
    ...viewOf(f), // the curator's view settings, if any (signed with the rest)
    ...(curator ? { curator } : {}),
    // A fork or copy: the list it came from (not signed: the original has its own curator's proof)
    ...(f.ff?.by ? { forkedFrom: { curator: { network: f.ff.by[0] === 'h' ? 'hypersnap' : 'farcaster', fid: f.ff.by[1] }, ...(f.ff.id ? { url: `https://tabbycats.party/f/${f.ff.id}` } : f.ff.url ? { url: f.ff.url } : {}), ...(f.ff.rev ? { revision: f.ff.rev } : {}) } } : {}),
    ...(proof && curator && proof.fid === curator.fid ? { verified: true, proof } : {}), // signed by the curator: check it yourself (see above)
    synced: !!f.live, // this address always has the curator's latest version
    url: `https://tabbycats.party/f/${id}`,
  };
}

/** GET /f/<id>.json */
export async function listJson(env, id) {
  const raw = await env.FEEDS.get(id);
  const headers = { 'content-type': `${TYPE}; charset=utf-8`, 'access-control-allow-origin': '*', 'cache-control': 'no-cache' };
  if (!raw) return new Response(JSON.stringify({ error: 'No list here' }), { status: 404, headers });
  return new Response(JSON.stringify(await toPortable(id, JSON.parse(raw), await readProof(env, id))), { headers });
}

export const alternateLink = (id) => `<link rel="alternate" type="${TYPE}" href="https://tabbycats.party/f/${id}.json">`;

// Fetch a public https address, carefully: no private hosts, a few redirects at most, capped size
async function fetchCapped(href) {
  let target = publicUrl(href);
  for (let hop = 0; hop < 3 && target && target.protocol === 'https:'; hop++) {
    const res = await fetch(target.href, { redirect: 'manual', headers: { accept: `${TYPE}, application/json, text/html;q=0.9` }, signal: AbortSignal.timeout(8000) });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      res.body?.cancel();
      target = next ? publicUrl(new URL(next, target).href) : null;
      continue;
    }
    if (!res.ok) throw new Error(`That link answered ${res.status}`);
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) {
        reader.cancel().catch(() => {});
        throw new Error('That list is too big');
      }
      chunks.push(value);
    }
    return { url: target.href, type: res.headers.get('content-type') ?? '', body: new TextDecoder().decode(await new Blob(chunks).arrayBuffer()) };
  }
  throw new Error("Couldn't reach that link");
}

// Is this list signed by its curator? Steps 1-3 above, on the list exactly as published.
// Returns the network whose key signed it ('farcaster' or 'hypersnap'), or null.
async function checkProof(l) {
  const p = l?.proof;
  const fid = Number(l?.curator?.fid);
  if (!p || (p.alg !== undefined && p.alg !== 'ed25519') || !Number.isSafeInteger(fid) || Number(p.fid) !== fid) return null;
  const signer = String(p.signer ?? '').toLowerCase();
  const sig = String(p.signature ?? '');
  if (!/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig) || typeof p.signedAt !== 'string') return null;
  try {
    const hash = await sha256hex(canonical(l));
    if (p.contentHash !== `sha256:${hash}`) return null;
    if (!ed25519.verify(hexBytes(sig), new TextEncoder().encode(PROOF_MESSAGE(fid, hash, p.signedAt)), hexBytes(signer), { zip215: false })) return null;
    return (await keyStillActive(fid, signer)) || null;
  } catch {
    return null;
  }
}
// Whether a key belongs to an account changes rarely: remember the answer for 10 minutes
async function keyStillActive(fid, signer) {
  const cacheKey = new Request(`https://tabbycats.party/__keyon/${fid}/${signer}`);
  const hit = await caches.default.match(cacheKey).catch(() => null);
  if (hit) return (await hit.text()) || false;
  const on = await keyActive(fid, signer);
  await caches.default.put(cacheKey, new Response(on || '', { headers: { 'cache-control': 'max-age=600' } })).catch(() => {});
  return on;
}

// Only the fields a list needs, with sane sizes
function cleanList(d) {
  if (d?.format !== 'caster-list' || d?.version !== 1) throw new Error("That link isn't a list");
  const accounts = Array.isArray(d.accounts) ? [...new Set(d.accounts.map(Number).filter((x) => Number.isSafeInteger(x) && x > 0))].slice(0, MAX_ACCOUNTS) : [];
  const words = Array.isArray(d.words) ? [...new Set(d.words.map((w) => text(w, 40).toLowerCase()).filter(Boolean))].slice(0, 20) : [];
  const only = Array.isArray(d.only) ? [...new Set(d.only.map((w) => text(w, 40).toLowerCase()).filter(Boolean))].slice(0, 20) : [];
  if (!accounts.length && !words.length) throw new Error('That list is empty');
  const c = d.curator;
  const curator = c && Number.isSafeInteger(Number(c.fid)) && Number(c.fid) > 0 ? { network: c.network === 'hypersnap' || Number(c.fid) >= 2 ** 32 ? 'hypersnap' : 'farcaster', fid: Number(c.fid), ...(typeof c.username === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(c.username) ? { username: c.username } : {}) } : null;
  const id = typeof d.id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(d.id) ? d.id : undefined;
  const revision = Number.isSafeInteger(d.revision) && d.revision > 0 ? d.revision : undefined;
  return {
    ...(id ? { id, ...(revision ? { revision } : {}) } : {}),
    name: text(d.name, 60) || 'Shared list',
    description: text(d.description, 200),
    emoji: text(d.emoji, 8) || '📋',
    network: ['farcaster', 'hypersnap', 'combined'].includes(d.network) ? d.network : 'combined',
    accounts,
    words,
    only,
    curator,
    synced: d.synced === true,
    ...cleanView(d),
  };
}

/** A list's view settings, cleaned (published as hideReplies, hideApps, languages; stored as hr, hv, lg) */
export function cleanView(d) {
  const seen = new Set();
  const apps = (Array.isArray(d?.hideApps) ? d.hideApps : [])
    .map((a) => ({ fid: Number(a?.fid), name: text(a?.name, 40) }))
    .filter((a) => Number.isSafeInteger(a.fid) && a.fid > 0 && !seen.has(a.fid) && seen.add(a.fid))
    .slice(0, 20);
  const languages = [...new Set((Array.isArray(d?.languages) ? d.languages : []).filter((l) => typeof l === 'string' && /^[a-z]{2,3}(-[A-Z][a-z]{3})?$/.test(l)))].slice(0, 12); // BCP 47: "ja", "und-Latn"
  return { ...(d?.hideReplies === true ? { hideReplies: true } : {}), ...(apps.length ? { hideApps: apps } : {}), ...(languages.length ? { languages } : {}) };
}

/** GET /api/lists/import?url=: any list link (its JSON, or a page that names it) as a clean list */
/** `asIs`: the list exactly as published (proof included), for the verify page; it still has to be a list */
export async function importList(env, raw, asIs = false) {
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-cache' } });
  try {
    if (!raw || !/^https:\/\//.test(raw)) return reply({ error: 'Paste a list link (https://…)' }, 400);
    // Our own lists: read straight from storage (a Worker can't fetch its own site)
    const own = raw.match(/^https:\/\/(?:www\.)?tabbycats?\.party\/f\/([A-Za-z0-9]{8})(?:\.json)?\/?(?:[?#].*)?$/i);
    if (own) {
      const stored = await env.FEEDS.get(own[1]);
      if (!stored) return reply({ error: "That list isn't available anymore" }, 404);
      const portable = await toPortable(own[1], JSON.parse(stored), await readProof(env, own[1]));
      return reply(asIs ? portable : { source: raw, ...cleanList(portable), ...(portable.verified ? { verified: true, keyOn: portable.proof.keyOn ?? 'yes' } : {}) });
    }
    let got = await fetchCapped(raw);
    if (!/json/i.test(got.type) && /<html|<head|<link/i.test(got.body)) {
      // A list page: follow its <link rel="alternate" type="application/caster-list+json">
      const tag = [...got.body.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /rel=["']?alternate/i.test(t) && t.includes(TYPE));
      const href = tag?.match(/href=["']([^"']+)["']/i)?.[1];
      if (!href) return reply({ error: "That page doesn't have a list" }, 400);
      got = await fetchCapped(new URL(href.replace(/&amp;/g, '&'), got.url).href);
    }
    const published = JSON.parse(got.body);
    const clean = cleanList(published); // (throws if it isn't a list)
    if (asIs) return reply(published);
    // Another app's list: check its curator's signature the same way we check our own (a ✓ means it held)
    const keyOn = await checkProof(published);
    return reply({ source: raw, ...clean, ...(keyOn ? { verified: true, keyOn } : {}) });
  } catch (e) {
    return reply({ error: e instanceof SyntaxError ? "That link isn't a list" : (e.message ?? "Couldn't read that list") }, 400);
  }
}

// ── Lists by curator ───────────────────────────────────────────────────────────────────────────
// So an account's lists can follow it to any app: sign in anywhere, and that app can ask TabbyCats
// "what has fid N shared?". A list is only listed under an account that proved it's theirs: the
// curator signs "this list is mine" with one of their posting keys, the same proof Treats use.


const byKey = (fid) => `lists:${fid}`;
const CURATORS_KEY = 'curators:lists';
const CURATORS_CACHE = new Request('https://tabbycats.party/__curators/lists-v1');
const INDEX_CACHE = new Request('https://tabbycats.party/__curators/index-v1');
const listsCacheKey = (fid) => new Request(`https://tabbycats.party/__listsby/v1/${fid}`);
const LISTS_TTL = 300; // 5 minutes
let memCurators = null; // { set: Set<number>, exp: number }

async function readCuratorIds(env) {
  const raw = await env.FEEDS.get(CURATORS_KEY);
  if (raw !== null) {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  }
  // One-time bootstrap from existing lists:<fid> keys so steady-state lookups never spend KV list ops
  const fids = [];
  let cursor;
  do {
    const page = await env.FEEDS.list({ prefix: 'lists:', cursor });
    for (const k of page.keys) {
      const n = Number(k.name.slice('lists:'.length));
      if (Number.isSafeInteger(n) && n > 0) fids.push(n);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  fids.sort((a, b) => a - b);
  await env.FEEDS.put(CURATORS_KEY, JSON.stringify(fids)).catch(() => {});
  return fids;
}

// Active curators (accounts with listed lists), cached in isolate memory + edge cache so probes
// for accounts without lists cost zero KV reads. Returns null on transient KV failure (falls back).
async function knownCurators(env) {
  const now = Date.now();
  if (memCurators && memCurators.exp > now) return memCurators.set;
  const hit = await caches.default.match(CURATORS_CACHE).catch(() => null);
  if (hit) {
    const fids = await hit.json().catch(() => null);
    if (Array.isArray(fids)) {
      const set = new Set(fids);
      memCurators = { set, exp: now + 60_000 };
      return set;
    }
  }
  try {
    const fids = await readCuratorIds(env);
    await caches.default.put(CURATORS_CACHE, new Response(JSON.stringify(fids), { headers: { 'cache-control': `public, max-age=${LISTS_TTL}` } })).catch(() => {});
    const set = new Set(fids);
    memCurators = { set, exp: now + 60_000 };
    return set;
  } catch {
    return null;
  }
}

async function syncCurator(env, fid, hasLists) {
  try {
    const fids = await readCuratorIds(env);
    const has = fids.includes(fid);
    if (hasLists === has) return;
    const next = hasLists ? [...fids, fid].sort((a, b) => a - b) : fids.filter((x) => x !== fid);
    await env.FEEDS.put(CURATORS_KEY, JSON.stringify(next));
    memCurators = null;
    await Promise.all([
      caches.default.delete(CURATORS_CACHE),
      caches.default.delete(INDEX_CACHE),
    ]).catch(() => {});
  } catch {
    /* index sync never blocks claiming a list */
  }
}

const hexBytes = (h) => Uint8Array.from(h.slice(2).match(/../g).map((b) => parseInt(b, 16)));

/** GET /api/lists/tosign?id=: the exact message for the curator to sign (the list's current content hash) */
export async function toSign(env, id) {
  const raw = /^[A-Za-z0-9]{8}$/.test(id ?? '') ? await env.FEEDS.get(id) : null;
  if (!raw) return new Response(JSON.stringify({ error: 'No list here' }), { status: 404, headers: { 'content-type': 'application/json' } });
  return new Response(JSON.stringify({ contentHash: `sha256:${await contentHash(JSON.parse(raw))}` }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

/** POST /api/lists/claim { id, fid, signer, at, contentHash, signature } */
export async function claimList(request, env) {
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
  const b = await request.json().catch(() => null);
  const id = String(b?.id ?? '');
  const fid = Number(b?.fid);
  const signer = String(b?.signer ?? '').toLowerCase();
  const at = String(b?.at ?? '');
  const sig = String(b?.signature ?? '');
  const claimed = String(b?.contentHash ?? '');
  if (!/^[A-Za-z0-9]{8}$/.test(id) || !Number.isSafeInteger(fid) || fid <= 0 || !/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig)) return reply({ error: 'Bad request' }, 400);
  if (!(Math.abs(Date.now() - Date.parse(at)) < 10 * 60 * 1000)) return reply({ error: 'That took too long. Try again.' }, 400);
  // The hash the curator signs comes from their own save (no waiting for storage to catch up). A proof only
  // counts while it matches the list's current contents, so signing a hash that isn't the list's does nothing.
  if (!/^sha256:[0-9a-f]{64}$/.test(claimed)) return reply({ error: 'Bad request' }, 400);
  const hash = claimed;
  const raw = await env.FEEDS.get(id);
  if (!raw) return reply({ error: 'No list here' }, 404);
  const f = JSON.parse(raw);
  if (!ed25519.verify(hexBytes(sig), new TextEncoder().encode(PROOF_MESSAGE(fid, hash.slice(7), at)), hexBytes(signer), { zip215: false })) return reply({ error: "That signature didn't check out." }, 403);
  // Only the credited curator can claim it (someone re-sharing a copy keeps the original curator's credit)
  if (!Array.isArray(f.by) || Number(f.by[1]) !== fid) return reply({ error: "That list credits someone else." }, 403);
  const had = await readProof(env, id);
  const already = had?.contentHash === hash && had.fid === fid;
  const keyOn = await keyActive(fid, signer); // 'farcaster' (onchain key registry) or 'hypersnap' (node)
  if (!keyOn) return reply({ error: "That key isn't this account's." }, 403);
  const ids = JSON.parse((await env.FEEDS.get(byKey(fid))) ?? '[]');
  if (already && (b?.listed === true) === ids.includes(id)) return reply({ ok: true }); // nothing to change
  if (!(await spendWrites(request, 1))) return reply({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  const proof = { alg: 'ed25519', fid, signer, keyOn, signedAt: at, contentHash: hash, message: PROOF_MESSAGE(fid, hash.slice(7), at), signature: sig.toLowerCase() };
  // Shown on the curator's profile (GET /api/lists?curator=) when the app asks: TabbyCats does for synced lists unless the curator turned it off
  const want = b?.listed === true;
  const listed = ids.includes(id);
  const index = want && !listed ? [id, ...ids].slice(0, 200) : !want && listed ? ids.filter((x) => x !== id) : null;
  await Promise.all([...(already ? [] : [env.FEEDS.put(proofKey(id), JSON.stringify(proof))]), ...(index ? [env.FEEDS.put(byKey(fid), JSON.stringify(index))] : [])]);
  await Promise.all([
    ...(index ? [syncCurator(env, fid, index.length > 0)] : []),
    caches.default.delete(listsCacheKey(fid)).catch(() => {}),
  ]);
  return reply({ ok: true });
}

/** GET /api/lists?curator=<fid>: the lists an account has shared (and proved are theirs), open to any app */
export async function listsBy(env, fid) {
  const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': `public, max-age=${LISTS_TTL}` };
  if (!Number.isSafeInteger(fid) || fid <= 0) return new Response(JSON.stringify({ error: 'Add ?curator=<fid>' }), { status: 400, headers: { ...headers, 'cache-control': 'no-store' } });
  const curators = await knownCurators(env);
  if (curators && !curators.has(fid)) return new Response(JSON.stringify({ curator: fid, lists: [] }), { headers });
  const cacheKey = listsCacheKey(fid);
  const hit = await caches.default.match(cacheKey).catch(() => null);
  if (hit) return hit;
  // Only lists whose current contents carry the curator's proof
  const res = new Response(JSON.stringify({ curator: fid, lists: await ourListsBy(env, fid) }), { headers });
  await caches.default.put(cacheKey, res.clone()).catch(() => {});
  return res;
}

/** GET /.well-known/caster-lists (no curator): the accounts with public lists here, so an app can ask for
 *  just those instead of every account. Only curators with at least one signed, public list. */
export async function listCurators(env) {
  const headers = { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': `public, max-age=${LISTS_TTL}` };
  const hit = await caches.default.match(INDEX_CACHE).catch(() => null);
  if (hit) return hit;
  const fids = await knownCurators(env);
  if (!fids) return new Response(JSON.stringify({ error: 'Temporarily unavailable' }), { status: 503, headers: { ...headers, 'cache-control': 'no-store' } });
  const withLists = (await Promise.all([...fids].map(async (fid) => ((await ourListsBy(env, fid).catch(() => [])).length ? fid : 0)))).filter(Boolean).sort((a, b) => a - b);
  const res = new Response(JSON.stringify({ curators: withLists, updated: new Date().toISOString() }), { headers });
  await caches.default.put(INDEX_CACHE, res.clone()).catch(() => {});
  return res;
}

// ── Your lists, from every app ──
// Apps that publish lists by curator at /.well-known/caster-lists?curator=<fid> (see docs/caster-list.md).
// TabbyCats asks each, keeps only lists that really are that account's (signed by them), and merges copies.
const LIST_APPS = ['https://quilcast.com', 'https://vibeshift.onchain.cooking', 'https://app.onterminus.com']; // Terminus answers on its app's domain, not onterminus.com

async function ourListsBy(env, fid) {
  const ids = JSON.parse((await env.FEEDS.get(byKey(fid))) ?? '[]');
  const found = (await Promise.all(ids.map(async (id) => [id, JSON.parse((await env.FEEDS.get(id)) ?? 'null')]))).filter(([, f]) => f);
  return (await Promise.all(found.map(async ([id, f]) => toPortable(id, f, await readProof(env, id))))).filter((l) => l.verified && l.curator?.fid === fid);
}

/** GET /api/lists/mine?fid=<fid>[,<fid>]: lists these accounts curate, in TabbyCats and the other apps above */
export async function listsMine(env, raw) {
  const fids = [...new Set(String(raw ?? '').split(',').map(Number).filter((x) => Number.isSafeInteger(x) && x > 0))].slice(0, 2);
  const headers = { 'content-type': 'application/json', 'cache-control': 'no-store' };
  if (!fids.length) return new Response(JSON.stringify({ error: 'Add ?fid=' }), { status: 400, headers });
  const cacheKey = new Request(`https://tabbycats.party/__listsmine/${fids.join(',')}`);
  const hit = await caches.default.match(cacheKey).catch(() => null);
  const elsewhere = hit
    ? await hit.json()
    : (
        await Promise.all(
          fids.flatMap((fid) =>
            LIST_APPS.map(async (app) => {
              try {
                const got = await fetchCapped(`${app}/.well-known/caster-lists?curator=${fid}`);
                const lists = JSON.parse(got.body)?.lists;
                if (!Array.isArray(lists)) return [];
                const ok = await Promise.all(
                  lists.slice(0, 50).map(async (l) => {
                    try {
                      cleanList(l);
                    } catch {
                      return null;
                    }
                    if (Number(l.curator?.fid) !== fid || typeof l.url !== 'string' || !/^https:\/\//.test(l.url)) return null;
                    return (await checkProof(l)) ? l : null; // only lists signed by this account
                  }),
                );
                return ok.filter(Boolean).map((l) => ({ ...l, app: new URL(app).hostname }));
              } catch {
                return [];
              }
            }),
          ),
        )
      ).flat();
  if (!hit) await caches.default.put(cacheKey, new Response(JSON.stringify(elsewhere), { headers: { 'cache-control': 'max-age=300' } })).catch(() => {});
  const ours = (await Promise.all(fids.map((fid) => ourListsBy(env, fid)))).flat().map((l) => ({ ...l, app: 'tabbycats.party' }));
  // One entry per list (the same list can be mirrored in several apps): its highest revision
  const byId = new Map();
  for (const l of [...ours, ...elsewhere]) {
    const k = l.id ?? l.url;
    const had = byId.get(k);
    if (!had || (l.revision ?? 0) > (had.revision ?? 0)) byId.set(k, l);
  }
  const lists = [...byId.values()].map((l) => ({ name: l.name, emoji: l.emoji ?? '📋', description: l.description ?? '', network: l.network, size: l.accounts?.length || l.words?.length || 0, words: !l.accounts?.length, url: l.url, app: l.app, id: l.id ?? null }));
  return new Response(JSON.stringify({ lists }), { headers });
}

/** For link previews: the list's curator, only when their signature still matches the list (so the name
 *  can't be claimed by whoever made the link). Name and picture come from the node by fid, cached a day. */
export async function signedCurator(env, id, f) {
  if (!Array.isArray(f?.by)) return null;
  const portable = await toPortable(id, f, await readProof(env, id));
  if (!portable.verified) return null;
  const fid = portable.proof.fid;
  const req = new Request(`https://curators.tabbycats.party/v2/${fid}`);
  const hit = await caches.default.match(req);
  if (hit) return hit.json();
  let who = null;
  try {
    const r = await nodeFetch(`https://haatz.quilibrium.com/v2/farcaster/user/bulk?fids=${fid}`, {}, 4000);
    const u = r.ok ? (await r.json())?.users?.[0] : null;
    if (u?.fid === fid && typeof u.username === 'string' && !u.username.startsWith('fid:'))
      who = { fid, username: u.username.slice(0, 40), pfp: typeof u.pfp_url === 'string' && /^https:\/\//.test(u.pfp_url) ? u.pfp_url.slice(0, 500) : '' };
  } catch {
    /* try Farcaster below */
  }
  if (!who && fid < 2 ** 32) {
    try {
      const u = await farcasterUser(fid);
      if (u.username) who = { fid, username: u.username.slice(0, 40), pfp: typeof u.pfp_url === 'string' && /^https:\/\//.test(u.pfp_url) ? u.pfp_url.slice(0, 500) : '' };
    } catch {
      /* no name: the preview just says it's a list */
    }
  }
  await caches.default.put(req, new Response(JSON.stringify(who), { headers: { 'cache-control': `public, max-age=${who ? 86400 : 600}` } }));
  return who;
}

/** A list's emoji as a picture for other apps' link previews (they need an image file): Twemoji's, when it
 *  has one for this emoji (checked once, cached a week). Twemoji names drop U+FE0F unless it's a ZWJ sequence. */
export async function emojiPicture(e) {
  const cps = [...String(e ?? '')].map((ch) => ch.codePointAt(0).toString(16));
  if (!cps.length || cps.length > 8) return '';
  const name = (cps.includes('200d') ? cps : cps.filter((c) => c !== 'fe0f')).join('-');
  if (!/^[0-9a-f-]+$/.test(name)) return '';
  const url = `https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/72x72/${name}.png`;
  const req = new Request(`https://emoji.tabbycats.party/v1/${name}`);
  const hit = await caches.default.match(req);
  if (hit) return hit.text();
  let ok = false;
  try {
    ok = (await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(3000) })).ok;
  } catch {
    /* the app icon instead */
  }
  await caches.default.put(req, new Response(ok ? url : '', { headers: { 'cache-control': `public, max-age=${ok ? 604800 : 3600}` } }));
  return ok ? url : '';
}
