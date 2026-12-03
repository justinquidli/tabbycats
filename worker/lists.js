// Portable lists ("farcaster-list" v1): a list of accounts (or words) any app can read, host and add.
//  - Every shared TabbyCats list is readable at tabbycats.party/f/<id>.json (open to any site), and its
//    page names that address with <link rel="alternate" type="application/farcaster-list+json">.
//  - Any app can host lists on its own domain the same way; TabbyCats adds a list from any such link.
// See "Portable lists" in the README.
import { publicUrl } from './unfurl.js';

const TYPE = 'application/farcaster-list+json';
const MAX_BYTES = 256 * 1024;
const MAX_ACCOUNTS = 1000;
const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');

/** A stored TabbyCats share (compact fields) as a portable list */
export function toPortable(id, f) {
  const keywords = f.k === 'keywords';
  const curator = Array.isArray(f.by) ? { network: f.by[0] === 'h' ? 'hypersnap' : 'farcaster', fid: f.by[1], ...(f.by[2] ? { username: f.by[2] } : {}) } : undefined;
  return {
    format: 'farcaster-list',
    version: 1,
    name: f.n,
    ...(f.d ? { description: f.d } : {}),
    ...(f.e ? { emoji: f.e } : {}),
    network: f.src ?? 'combined', // farcaster, hypersnap, or combined (both)
    accounts: keywords ? [] : f.m,
    ...(keywords ? { words: f.w } : {}),
    ...(f.o?.length ? { only: f.o } : {}),
    ...(curator ? { curator } : {}),
    synced: !!f.live, // this address always has the curator's latest version
    url: `https://tabbycats.party/f/${id}`,
  };
}

/** GET /f/<id>.json */
export async function listJson(env, id) {
  const raw = await env.FEEDS.get(id);
  const headers = { 'content-type': `${TYPE}; charset=utf-8`, 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=60' };
  if (!raw) return new Response(JSON.stringify({ error: 'No list here' }), { status: 404, headers });
  return new Response(JSON.stringify(toPortable(id, JSON.parse(raw))), { headers });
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

// Only the fields a list needs, with sane sizes
function cleanList(d) {
  if (d?.format !== 'farcaster-list' || d?.version !== 1) throw new Error("That link isn't a list");
  const accounts = Array.isArray(d.accounts) ? [...new Set(d.accounts.map(Number).filter((x) => Number.isSafeInteger(x) && x > 0))].slice(0, MAX_ACCOUNTS) : [];
  const words = Array.isArray(d.words) ? [...new Set(d.words.map((w) => text(w, 40).toLowerCase()).filter(Boolean))].slice(0, 10) : [];
  const only = Array.isArray(d.only) ? [...new Set(d.only.map((w) => text(w, 40).toLowerCase()).filter(Boolean))].slice(0, 10) : [];
  if (!accounts.length && !words.length) throw new Error('That list is empty');
  const c = d.curator;
  const curator = c && Number.isSafeInteger(Number(c.fid)) && Number(c.fid) > 0 ? { network: c.network === 'hypersnap' ? 'hypersnap' : 'farcaster', fid: Number(c.fid), ...(typeof c.username === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(c.username) ? { username: c.username } : {}) } : null;
  return {
    name: text(d.name, 60) || 'Shared list',
    description: text(d.description, 200),
    emoji: text(d.emoji, 8) || '📋',
    network: ['farcaster', 'hypersnap', 'combined'].includes(d.network) ? d.network : 'combined',
    accounts,
    words,
    only,
    curator,
    synced: d.synced === true,
  };
}

/** GET /api/lists/import?url=: any list link (its JSON, or a page that names it) as a clean list */
export async function importList(env, raw) {
  const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': status === 200 ? 'public, max-age=300' : 'no-store' } });
  try {
    if (!raw || !/^https:\/\//.test(raw)) return reply({ error: 'Paste a list link (https://…)' }, 400);
    // Our own lists: read straight from storage (a Worker can't fetch its own site)
    const own = raw.match(/^https:\/\/(?:www\.)?tabbycats?\.party\/f\/([A-Za-z0-9]{8})(?:\.json)?\/?(?:[?#].*)?$/i);
    if (own) {
      const stored = await env.FEEDS.get(own[1]);
      if (!stored) return reply({ error: "That list isn't available anymore" }, 404);
      return reply({ source: raw, ...cleanList(toPortable(own[1], JSON.parse(stored))) });
    }
    let got = await fetchCapped(raw);
    if (!/json/i.test(got.type) && /<html|<head|<link/i.test(got.body)) {
      // A list page: follow its <link rel="alternate" type="application/farcaster-list+json">
      const tag = [...got.body.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((t) => /rel=["']?alternate/i.test(t) && t.includes(TYPE));
      const href = tag?.match(/href=["']([^"']+)["']/i)?.[1];
      if (!href) return reply({ error: "That page doesn't have a list" }, 400);
      got = await fetchCapped(new URL(href.replace(/&amp;/g, '&'), got.url).href);
    }
    return reply({ source: raw, ...cleanList(JSON.parse(got.body)) });
  } catch (e) {
    return reply({ error: e instanceof SyntaxError ? "That link isn't a list" : (e.message ?? "Couldn't read that list") }, 400);
  }
}
