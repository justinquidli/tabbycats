// Serves the built app, redirects the other domains to tabbycats.party, and runs two
// small endpoints that need the app account's key or can't be called from a browser.
import { catsHistory, scanCatPhotos } from './cats.js';
import { privateKeyToAccount } from 'viem/accounts';
import { searchGifs } from './gifs.js';
import { noteFarcasterSignin, noteSignin, syncFarcasterSignins } from './signins.js';
import { spendWrites } from './budget.js';
import { catPics } from './catpics.js';
import { knownStickers, stickerDirectory, stickerPack } from './stickers.js';
import { alternateLink, cleanView, emojiPicture, signedCurator, claimList, contentHash, importList, listJson, listsBy, listCurators, listsMine, toSign } from './lists.js';
import { countStickers, stickerMine, stickerUsesPublic, stickerWeek } from './stickeruse.js';
import { filledWeek, weeklyRewards } from './weekly.js';
import { latestLinks, topLinks } from './links.js';
import { castPreview } from './casts.js';
import { keyActive, lastTreat, noteTipOpen, receiveTips, receivedTreats, sendTip, tipBalance, tipDestination, tipPortfolio, tipRecipients, tipStatus } from './tips.js';
import { unfurl } from './unfurl.js';
import { emojiName, ogPng } from './og.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { viaApps } from './via.js';
import { translate } from './translate.js';
import { badgeHidden, badges, latestTabbyCast, noteCast, setBadge, sweepBadges } from './badges.js';
import { pushSubscribe, pushTest, pushUnsubscribe, scanPush, vapidPublic } from './push.js';

const CANONICAL = 'tabbycats.party';
const APP_FID = 3359500; // @tabbycats
// Paths only a scanner asks for: a hidden file or folder (except /.well-known/) or a server/backup file type
const PROBE = /\/\.(?!well-known\/)|\.(php\d?|asp|aspx|jsp|cgi|sql|bak|env|ya?ml|tfstate|map|gz|tgz|zip|rar|7z|ini|cfg|conf|log|old|orig|swp|DS_Store)$/i;
const FARCASTER_NODE = 'https://snap.farcaster.xyz:3381';
const FARCASTER_FALLBACKS = ['https://crackle.farcaster.xyz:3381', 'https://rho.farcaster.xyz:3381'];
const SIGNED_KEY_REQUEST = {
  domain: {
    name: 'Farcaster SignedKeyRequestValidator',
    version: '1',
    chainId: 10,
    verifyingContract: '0x00000000FC700472606ED4fA22623Acf62c60553',
  },
  types: {
    SignedKeyRequest: [
      { name: 'requestFid', type: 'uint256' },
      { name: 'key', type: 'bytes' },
      { name: 'deadline', type: 'uint256' },
    ],
  },
};

const HSTS = 'max-age=63072000; includeSubDomains; preload';
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'strict-transport-security': HSTS, 'x-content-type-options': 'nosniff' },
  });

// Ask the Farcaster app to let a user approve a new posting key for TabbyCats.
async function signerRequest(request, env) {
  const { key } = (await request.json().catch(() => null)) ?? {};
  if (typeof key !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(key)) return json({ error: 'Invalid key' }, 400);
  const account = privateKeyToAccount(env.APP_CUSTODY_KEY);
  const deadline = Math.floor(Date.now() / 1000) + 15 * 60; // short-lived: limits misuse of a leaked request
  const signature = await account.signTypedData({
    ...SIGNED_KEY_REQUEST,
    primaryType: 'SignedKeyRequest',
    message: { requestFid: BigInt(APP_FID), key, deadline: BigInt(deadline) },
  });
  const res = await fetch('https://api.farcaster.xyz/v2/signed-key-requests', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key, requestFid: APP_FID, signature, deadline }),
  });
  const body = await res.json().catch(() => ({}));
  const req = body?.result?.signedKeyRequest;
  if (!res.ok || !req) return json({ error: 'Farcaster did not accept the request' }, 502);
  return json({ token: req.token, deeplinkUrl: req.deeplinkUrl });
}

// Hypersnap sign-in: TabbyCats vouches for the new key, as it does on Farcaster, so the key says
// "requested by TabbyCats" in every app. Signed by @tabbycats' native Hypersnap account (the Farcaster
// account came after the November split, so Hypersnap doesn't know it). Hypersnap checks the signature
// against that account's owner, and the account's owner still approves the key itself.
const HYPERSNAP_APP_FID = 4294967372; // @tabbycats on Hypersnap
const FARCASTER_EPOCH = 1609459200;
async function hypersnapRequest(request, env) {
  const { key } = (await request.json().catch(() => null)) ?? {};
  if (typeof key !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(key)) return json({ error: 'Invalid key' }, 400);
  if (!env.HYPERSNAP_APP_KEY) return json({ error: 'Not set up' }, 503);
  const account = privateKeyToAccount(env.HYPERSNAP_APP_KEY);
  const deadline = Math.floor(Date.now() / 1000) - FARCASTER_EPOCH + 15 * 60; // Farcaster time, short-lived
  const signature = await account.signTypedData({
    domain: { name: 'Farcaster KeyAdd', version: '1', chainId: 1 },
    types: { SignedKeyRequest: SIGNED_KEY_REQUEST.types.SignedKeyRequest },
    primaryType: 'SignedKeyRequest',
    message: { requestFid: BigInt(HYPERSNAP_APP_FID), key: key.toLowerCase(), deadline: BigInt(deadline) },
  });
  return json({ requestFid: HYPERSNAP_APP_FID, requestSigner: account.address, signature, deadline });
}

// Forward a signed message to the Farcaster node (its CORS preflight fails in browsers).
async function submit(request) {
  const body = await request.arrayBuffer();
  // (a 10K cast carries up to 10,000 bytes of text plus its mentions, embeds and signature)
  if (!body.byteLength || body.byteLength > 16384) return json({ error: 'Bad message' }, 400);
  // snap first; if it can't be reached or errors on its side, crackle, then rho (any node passes it on)
  let res;
  for (const node of [FARCASTER_NODE, ...FARCASTER_FALLBACKS]) {
    try {
      res = await fetch(`${node}/v1/submitMessage`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body, signal: AbortSignal.timeout(10000) });
      if (res.status < 500) break;
    } catch {
      res = undefined;
    }
  }
  if (!res) return json({ error: "Couldn't reach Farcaster's nodes" }, 502);
  return new Response(await res.text(), {
    status: res.status,
    headers: { 'content-type': 'application/json', 'strict-transport-security': HSTS },
  });
}

// Locks down what the page may load: only TabbyCats' own scripts can run (the main defence
// against injected content), it can only fetch from TabbyCats and the two network nodes, and
// other sites can't frame it to trick clicks. Images may come from any https host.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https: data: blob:",
  "media-src 'self' https: blob:",
  "connect-src 'self' https://api.dexscreener.com https://snap.farcaster.xyz:3381 https://crackle.farcaster.xyz:3381 https://rho.farcaster.xyz:3381 https://haatz.quilibrium.com https://hypersnap.rainonmeproductions.com https://hypersnap.imgnai.com https://blossom.primal.net https://r2a.primal.net https://blossom.band https://stream.farcaster.xyz https://stream.warpcast.com https://*.cloudflarestream.com https://res.cloudinary.com https://api.farcaster.xyz wss://relay.walletconnect.org wss://relay.walletconnect.com https://rpc.walletconnect.org https://verify.walletconnect.org https://verify.walletconnect.com https://pulse.walletconnect.org",
  "frame-src 'self' https://www.youtube-nocookie.com https://w.soundcloud.com https://open.spotify.com https://embed.music.apple.com https://player.vimeo.com https://verify.walletconnect.org https://verify.walletconnect.com",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function withSecurityHeaders(res) {
  const out = new Response(res.body, res);
  out.headers.set('content-security-policy', CSP);
  out.headers.set('x-content-type-options', 'nosniff');
  out.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  out.headers.set('permissions-policy', 'camera=(self), microphone=(), geolocation=()'); // camera: our own pages only, for scanning the device-move QR
  out.headers.set('strict-transport-security', HSTS);
  return out;
}

// ---- Shared feeds: short links with their own link previews ----
const FEED_ID = /^[A-Za-z0-9]{8}$/;
const SOURCE_TAG = { combined: 'Farcaster & Hypersnap', farcaster: 'Farcaster', hypersnap: 'Hypersnap' };

function newFeedId() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(8))].map((b) => abc[b % abc.length]).join('');
}

// Accept only the fields a feed needs, with sane sizes (it all ends up in other people's previews).
function cleanFeed(d) {
  const text = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max) : '');
  const fids = Array.isArray(d?.m) ? [...new Set(d.m.filter((x) => Number.isSafeInteger(x) && x > 0))].slice(0, 1000) : [];
  // Keyword feeds share their words instead of accounts
  const keywords = d?.k === 'keywords';
  const words = keywords && Array.isArray(d.w) ? [...new Set(d.w.map((w) => text(w, 40).toLowerCase()).filter(Boolean))].slice(0, 20) : [];
  if (keywords ? !words.length : !fids.length) return null;
  const names = Array.isArray(d?.names) ? d.names.filter((n) => typeof n === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(n)).slice(0, 3) : [];
  return {
    n: text(d.n, 60) || 'Shared feed',
    d: text(d.d, 200),
    e: text(d.e, 8) || '📋',
    src: ['combined', 'farcaster', 'hypersnap'].includes(d.src) ? d.src : 'combined',
    m: keywords ? [] : fids,
    names: keywords ? [] : names,
    ...(keywords ? { k: 'keywords', w: words } : {}),
    // Lists can keep only the casts with certain words
    ...(!keywords && Array.isArray(d?.o) && d.o.length ? { o: [...new Set(d.o.map((w) => text(w, 40).toLowerCase()).filter(Boolean))].slice(0, 20) } : {}),
    // the curator's view settings: hide replies, apps whose casts are hidden, languages (signed with the list)
    ...(() => {
      const v = cleanView({ hideReplies: d?.hr, hideApps: d?.hv, languages: d?.lg });
      return { ...(v.hideReplies ? { hr: true } : {}), ...(v.hideApps ? { hv: v.hideApps } : {}), ...(v.languages ? { lg: v.languages } : {}) };
    })(),
    // a fork or copy: whose list it came from (not signed; the original carries its own curator's proof)
    ...(() => {
      const f = d?.ff;
      const b = Array.isArray(f?.by) && (f.by[0] === 'f' || f.by[0] === 'h') && Number.isSafeInteger(f.by[1]) && f.by[1] > 0 ? [f.by[0], f.by[1], ...(typeof f.by[2] === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(f.by[2]) ? [f.by[2]] : [])] : null;
      if (!b) return {};
      return { ff: { by: b, ...(typeof f.id === 'string' && /^[A-Za-z0-9]{8}$/.test(f.id) ? { id: f.id } : {}), ...(typeof f.url === 'string' && /^https:\/\/\S{1,300}$/.test(f.url) ? { url: f.url } : {}), ...(Number.isSafeInteger(f.rev) && f.rev > 0 ? { rev: f.rev } : {}) } };
    })(),
    // who first made it: [network, fid, username?]
    by:
      Array.isArray(d?.by) && (d.by[0] === 'f' || d.by[0] === 'h') && Number.isSafeInteger(d.by[1]) && d.by[1] > 0
        ? [d.by[0], d.by[1], ...(typeof d.by[2] === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(d.by[2]) ? [d.by[2]] : [])]
        : undefined,
  };
}

async function sha256hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const newToken = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// A synced feed comes with an edit token for the curator's browser; only its hash is stored.
// Per-tab add counts are meant to mean something, so an add only counts toward its tab when the tab really
// exists, once per visitor per tab per day, and within a per-visitor rate limit. The visitor is only a keyed
// hash in Cloudflare's cache for a day (never stored with the count), so the count stays anonymous.
async function countableAdd(request, env, id) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const day = new Date().toISOString().slice(0, 10);
  const mac = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.INTERNAL_KEY || 'tabbycats-adds'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const tag = [...new Uint8Array(await crypto.subtle.sign('HMAC', mac, new TextEncoder().encode(`${ip}|${id}|${day}`)))].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  const seen = new Request(`https://adds.tabbycats.party/v1/${tag}`);
  if (await caches.default.match(seen)) return '';
  if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: `add:${ip}` })).success) return '';
  if (!(await env.FEEDS.get(id, { cacheTtl: 3600 }))) return '';
  await caches.default.put(seen, new Response('1', { headers: { 'cache-control': 'max-age=90000' } }));
  await bumpReach(env, id);
  return id;
}

// A shared list's reach, for its curator: how many times it was added from its link, and which other apps
// load it (days each). Counts only, nothing about who. reach:<id> = { a: adds, r: { app: days } }
async function bumpReach(env, id, app) {
  try {
    const key = `reach:${id}`;
    const r = (await env.FEEDS.get(key, 'json')) ?? { a: 0, r: {} };
    if (app) r.r[app] = (r.r[app] ?? 0) + 1;
    else r.a += 1;
    await env.FEEDS.put(key, JSON.stringify(r));
  } catch {
    /* counting never gets in the way */
  }
}

async function listReach(env, id) {
  if (!/^[A-Za-z0-9]{8}$/.test(id ?? '')) return json({ error: 'Invalid id' }, 400);
  const r = (await env.FEEDS.get(`reach:${id}`, 'json')) ?? { a: 0, r: {} };
  const apps = Object.entries(r.r).sort((x, y) => y[1] - x[1]).map(([app]) => app);
  return new Response(JSON.stringify({ adds: r.a, apps }), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' } });
}

async function createFeed(request, env) {
  const body = await request.json().catch(() => null);
  const feed = cleanFeed(body);
  if (!feed) return json({ error: 'Invalid feed' }, 400);
  if (!(await spendWrites(request))) return json({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  const id = newFeedId();
  // A permanent list id (kept across edits and mirrors) and its first revision
  feed.lid = crypto.randomUUID();
  feed.rev = 1;
  if (body.live === true) {
    const token = newToken();
    await env.FEEDS.put(id, JSON.stringify({ ...feed, live: true, key: await sha256hex(token) }));
    return json({ id, url: `https://${CANONICAL}/f/${id}`, token, contentHash: `sha256:${await contentHash(feed)}` });
  }
  await env.FEEDS.put(id, JSON.stringify(feed));
  // (the fingerprint of exactly what was saved, for the curator to sign right away)
  return json({ id, url: `https://${CANONICAL}/f/${id}`, contentHash: `sha256:${await contentHash(feed)}` });
}

// The curator's edits to a synced feed
async function updateFeed(request, env, id) {
  const raw = await env.FEEDS.get(id);
  if (!raw) return json({ error: 'Not found' }, 404);
  const stored = JSON.parse(raw);
  const token = (request.headers.get('authorization') ?? '').replace(/^Bearer /, '');
  const keys = [...(stored.keys ?? []), ...(stored.key ? [stored.key] : [])];
  if (!stored.live || !keys.length || !token || !keys.includes(await sha256hex(token))) return json({ error: 'Forbidden' }, 403);
  const feed = cleanFeed(await request.json().catch(() => null));
  if (!feed) return json({ error: 'Invalid feed' }, 400);
  if (!(await spendWrites(request))) return json({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  // Same list id forever (lists shared before ids existed get one now); the revision goes up when the contents change
  feed.lid = stored.lid ?? crypto.randomUUID();
  const same = stored.lid && (await contentHash({ ...stored, rev: 1 })) === (await contentHash({ ...feed, rev: 1 }));
  feed.rev = same ? stored.rev ?? 1 : (stored.rev ?? 0) + 1;
  await env.FEEDS.put(id, JSON.stringify({ ...feed, live: true, key: stored.key, ...(stored.keys ? { keys: stored.keys } : {}) })); // (the curator's proof is kept apart: worker/lists.js)
  return json({ ok: true, contentHash: `sha256:${await contentHash(feed)}` });
}

// The credited curator, signed in on another device, gets edit rights there too: they prove it's them
// by signing with one of their account's posting keys. Each device gets its own edit token (the others keep theirs).
const EDIT_MESSAGE = (id, fid, at) => `tabbycats edit list ${id}\ncurator fid: ${fid}\nat: ${at}`;
async function claimEdit(request, env, id) {
  const b = await request.json().catch(() => null);
  const fid = Number(b?.fid);
  const signer = String(b?.signer ?? '').toLowerCase();
  const at = String(b?.at ?? '');
  const sig = String(b?.signature ?? '');
  if (!Number.isSafeInteger(fid) || fid <= 0 || !/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig)) return json({ error: 'Bad request' }, 400);
  if (!(Math.abs(Date.now() - Date.parse(at)) < 10 * 60 * 1000)) return json({ error: 'That took too long. Try again.' }, 400);
  const raw = await env.FEEDS.get(id);
  if (!raw) return json({ error: 'Not found' }, 404);
  const stored = JSON.parse(raw);
  if (!stored.live || !Array.isArray(stored.by) || Number(stored.by[1]) !== fid) return json({ error: "That list credits someone else." }, 403);
  const hex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((x) => parseInt(x, 16)));
  if (!ed25519.verify(hex(sig), new TextEncoder().encode(EDIT_MESSAGE(id, fid, at)), hex(signer), { zip215: false })) return json({ error: "That signature didn't check out." }, 403);
  if (!(await keyActive(fid, signer))) return json({ error: "That key isn't this account's." }, 403);
  if (!(await spendWrites(request, 1))) return json({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  const token = newToken();
  const keys = [...(stored.keys ?? []), await sha256hex(token)].slice(-8); // up to 8 devices
  await env.FEEDS.put(id, JSON.stringify({ ...stored, keys }));
  return json({ token });
}

async function feedPage(request, env, id) {
  const raw = await env.FEEDS.get(id);
  const page = await env.ASSETS.fetch(new Request(new URL('/', request.url)));
  if (!raw) return withSecurityHeaders(page);
  const f = JSON.parse(raw);
  const count = f.k === 'keywords' ? `watching for ${f.w.join(', ')}` : `${f.m.length} ${f.m.length === 1 ? 'account' : 'accounts'}${f.o?.length ? `, only casts with ${f.o.join(', ')}` : ''}`;
  const who = f.names.length ? `: ${f.names.map((n) => '@' + n).join(', ')}${f.m.length > f.names.length ? ` and ${f.m.length - f.names.length} more` : ''}` : '';
  const title = `${f.e} ${f.n}`;
  // The curator's own description if there is one; otherwise who's in it. No creator name: a link's
  // claim of who made it can't be checked, and these previews show up on other platforms.
  const desc = f.d || `A TabbyCats feed on ${SOURCE_TAG[f.src]}, ${count}${who}. Add it to your board in one click, meow!`;
  // Who curates it, only when their signature proves it (worker/lists.js); their avatar, small
  const curator = await signedCurator(env, id, f);
  const site = curator ? `List by @${curator.username} ✓` : 'List on TabbyCats';
  const name = emojiName(f.e);
  const picture = name && (await emojiPicture(f.e)) ? `https://${CANONICAL}/og/e/${name}.png` : `https://${CANONICAL}/og-5.png`;
  const set = (attr) => ({ element: (el) => el.setAttribute('content', attr) });
  const rewritten = new HTMLRewriter()
    .on('title', { element: (el) => el.setInnerContent(`${title} · TabbyCats`) })
    .on('meta[property="og:title"]', set(title))
    .on('meta[name="twitter:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="twitter:description"]', set(desc))
    .on('meta[name="description"]', set(desc))
    .on('meta[property="og:url"]', set(`https://${CANONICAL}/f/${id}`))
    .on('meta[property="og:site_name"]', set(site))
    // The list's emoji on a full-size card (worker/og.js), or the app's banner
    .on('meta[property="og:image"]', set(picture))
    .on('meta[name="twitter:image"]', set(picture))
    .on('meta[property="og:image:width"]', set(name ? '800' : '1200'))
    .on('meta[property="og:image:height"]', set(name ? '419' : '630'))
    .on('meta[property="og:image:alt"]', set(f.e || 'TabbyCats'))
    .on('head', { element: (el) => el.append(alternateLink(id), { html: true }) }) // where any app finds the list itself
    .transform(page);
  return withSecurityHeaders(rewritten);
}

// ---- Cast links: tabbycats.party/c/<fid>/<hash> (or the older /c/<hash>) opens the cast's thread ----
// The page is the app; the link preview shows who cast it and what they said (worker/casts.js: Hypersnap
// first, then Farcaster when the link names the author), cached an hour.
// The preview card's id: "<fid>-<hash>" or just "<hash>"
const CAST_CARD = /^(?:(\d{1,20})-)?([0-9a-f]{40})$/;
const fidOf = (s) => (s && Number.isSafeInteger(Number(s)) && Number(s) > 0 ? Number(s) : undefined);
async function castPage(request, env, hash, fid) {
  const page = await env.ASSETS.fetch(new Request(new URL('/', request.url)));
  const c = await castPreview(hash, fid);
  const path = fid ? `${fid}/${hash}` : hash;
  const card = `https://${CANONICAL}/og/c/${fid ? `${fid}-` : ''}${hash}.png`;
  if (!c) return withSecurityHeaders(page);
  const title = `${c.name}${c.username ? ` (@${c.username})` : ''} on TabbyCats`;
  const desc = c.text || 'A cast on TabbyCats';
  const set = (attr) => ({ element: (el) => el.setAttribute('content', attr) });
  let rewriter = new HTMLRewriter()
    .on('title', { element: (el) => el.setInnerContent(title) })
    .on('meta[property="og:title"]', set(title))
    .on('meta[name="twitter:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="twitter:description"]', set(desc))
    .on('meta[name="description"]', set(desc))
    .on('meta[property="og:url"]', set(`https://${CANONICAL}/c/${path}`));
  // The cast's picture, big; with none, the author's avatar on a full-size card (worker/og.js)
  if (c.image) rewriter = rewriter.on('meta[property="og:image"]', set(c.image)).on('meta[name="twitter:image"]', set(c.image)).on('meta[property="og:image:width"]', { element: (el) => el.remove() }).on('meta[property="og:image:height"]', { element: (el) => el.remove() }).on('meta[property="og:image:alt"]', set('A picture from the cast'));
  else if (c.pfp) rewriter = rewriter.on('meta[property="og:image"]', set(card)).on('meta[name="twitter:image"]', set(card)).on('meta[property="og:image:width"]', set('800')).on('meta[property="og:image:height"]', set('419')).on('meta[property="og:image:alt"]', set(`${c.name}'s profile picture`));
  return withSecurityHeaders(rewriter.transform(page));
}

// ---- Moving a board to another device: a one-time link that lasts an hour ----
const BOARD_ID = /^[A-Za-z0-9]{12}$/;
const newBoardId = () => newFeedId() + newFeedId().slice(0, 4);

async function createBoard(request, env) {
  const raw = await request.text();
  if (raw.length > 600_000) return json({ error: 'Too big to move' }, 413);
  let board;
  try {
    board = JSON.parse(raw);
  } catch {
    return json({ error: 'Invalid board' }, 400);
  }
  if (!Array.isArray(board?.columns) || board.columns.length > 100 || (board.muted && !Array.isArray(board.muted))) return json({ error: 'Invalid board' }, 400);
  if (board.signedIn && (!Array.isArray(board.signedIn) || board.signedIn.length > 2)) return json({ error: 'Invalid board' }, 400);
  // Several boards: at most 20, each with at most 100 tabs (the app checks every field again)
  if (board.boards && (!Array.isArray(board.boards) || board.boards.length > 20 || board.boards.some((b) => !Array.isArray(b?.columns) || b.columns.length > 100))) return json({ error: 'Invalid board' }, 400);
  const boards = Array.isArray(board.boards) && board.boards.length > 1 ? board.boards.map((b) => ({ name: b.name, emoji: b.emoji, columns: b.columns })) : undefined;
  const open = boards && Number.isSafeInteger(board.open) ? board.open : undefined;
  if (!(await spendWrites(request))) return json({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  const id = newBoardId();
  // The app checks every field again when the board is opened
  // Which accounts were signed in (network, account number, username): public, never a key
  const signedIn = (board.signedIn ?? [])
    .filter((a) => (a?.network === 'farcaster' || a?.network === 'hypersnap') && Number.isSafeInteger(a?.fid) && a.fid > 0)
    .map((a) => ({ network: a.network, fid: a.fid, ...(typeof a.username === 'string' ? { username: a.username.slice(0, 64) } : {}) }));
  // Sticker pack links (https only): the new device fetches each pack itself
  const packs = (Array.isArray(board.packs) ? board.packs : []).filter((u) => typeof u === 'string' && u.length <= 500 && /^https:\/\//i.test(u)).slice(0, 50);
  // Appearance and language, as picked in Settings (only known values)
  const theme = ['light', 'dark', 'device'].includes(board.theme) ? board.theme : undefined;
  const lang = ['en', 'ja', 'ko'].includes(board.lang) ? board.lang : undefined;
  await env.FEEDS.put(`board:${id}`, JSON.stringify({ columns: board.columns, muted: board.muted ?? [], signedIn, packs, apps: Array.isArray(board.apps) ? board.apps.slice(0, 500) : [], theme, lang, boards, open }), { expirationTtl: 3600 });
  return json({ url: `https://${CANONICAL}/b/${id}` });
}

// Opening the link uses it up
async function takeBoard(env, id) {
  const raw = await env.FEEDS.get(`board:${id}`);
  if (!raw) return json({ error: 'This link has expired or was already used' }, 404);
  await env.FEEDS.delete(`board:${id}`);
  return new Response(raw, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

// ---- Channels: Farcaster's channel list, kept in KV and searched here ----
// (browsers can't call Farcaster's API directly; a daily refresh keeps it current, and the
// last saved copy keeps working if Farcaster's API refuses us)
const CHANNEL_KEY = 'channel-list'; // not 8 alphanumerics, so it can't collide with a feed id
let channelCache; // { updatedAt, list } per Worker instance

async function channelList(env, ctx) {
  if (!channelCache) channelCache = JSON.parse((await env.FEEDS.get(CHANNEL_KEY)) ?? '{"updatedAt":0,"list":[]}');
  if (Date.now() - channelCache.updatedAt > 24 * 3600 * 1000) {
    channelCache.updatedAt = Date.now(); // one refresh attempt per instance per day
    ctx.waitUntil(
      (async () => {
        const res = await fetch('https://api.farcaster.xyz/v2/all-channels', { headers: { 'user-agent': 'TabbyCats (+https://tabbycats.party)' } });
        if (!res.ok) return;
        const list = ((await res.json())?.result?.channels ?? [])
          .filter((c) => c.url)
          .map((c) => ({ id: c.id, n: c.name ?? '', u: c.url, i: c.imageUrl ?? '', f: c.followerCount ?? 0 }))
          .sort((a, b) => b.f - a.f);
        if (list.length > 1000) {
          channelCache = { updatedAt: Date.now(), list };
          await env.FEEDS.put(CHANNEL_KEY, JSON.stringify(channelCache));
        }
      })().catch(() => {}),
    );
  }
  return channelCache.list;
}

let channelIndex; // id → channel, built once per list
async function channelById(env, ctx) {
  const list = await channelList(env, ctx);
  if (!channelIndex || channelIndex.list !== list) channelIndex = { list, byId: new Map(list.map((c) => [c.id, c])) };
  return channelIndex.byId;
}
let channelUrls; // URL → id, built once per list
async function channelByUrl(env, ctx) {
  const list = await channelList(env, ctx);
  if (!channelUrls || channelUrls.list !== list) channelUrls = { list, byUrl: new Map(list.map((c) => [c.u, c.id])) };
  return channelUrls.byUrl;
}
const CHANNEL_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const channelOut = ({ id, n, u, i, f }) => ({ id, name: n, url: u, image: i, followers: f });
const cachedJson = (data, maxAge) =>
  new Response(JSON.stringify(data), {
    headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${maxAge}`, 'strict-transport-security': HSTS },
  });

async function searchChannels(url, env, ctx) {
  // ?id=costco: that channel exactly (for the channel window and /ch/ links)
  const one = url.searchParams.get('id');
  if (one !== null) {
    const c = CHANNEL_ID.test(one) ? (await channelById(env, ctx)).get(one) : null;
    return c ? cachedJson(channelOut(c), 3600) : json({ error: 'No such channel' }, 404);
  }
  // ?ids=a,b,c: which of these are real channels (so "/costco" in a cast only links when it is one)
  const many = url.searchParams.get('ids');
  if (many !== null) {
    const byId = await channelById(env, ctx);
    const ids = [...new Set(many.toLowerCase().split(',').filter((x) => CHANNEL_ID.test(x)))].slice(0, 40);
    return cachedJson(ids.filter((x) => byId.has(x)), 86400);
  }
  // ?url=…&url=…: the channel each of these URLs belongs to (a cast names its channel by URL), as { url: id }
  const urls = url.searchParams.getAll('url');
  if (urls.length) {
    const byUrl = await channelByUrl(env, ctx);
    const out = {};
    for (const u of [...new Set(urls)].slice(0, 20)) if (u.length <= 256 && byUrl.has(u)) out[u] = byUrl.get(u);
    return cachedJson(out, 86400);
  }
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase().replace(/^\//, '').slice(0, 40);
  const list = await channelList(env, ctx);
  const out = !q
    ? list.slice(0, 8)
    : [
        ...list.filter((c) => c.id === q),
        ...list.filter((c) => c.id !== q && c.id.startsWith(q)),
        ...list.filter((c) => !c.id.startsWith(q) && c.n.toLowerCase().includes(q)),
      ].slice(0, 8);
  return cachedJson(out.map(channelOut), 3600);
}

// ---- Channel links: tabbycats.party/ch/<id> opens the channel's window in TabbyCats ----
// The page is the app; the link preview shows the channel's name, picture and followers.
async function channelPage(request, env, ctx, id) {
  const page = await env.ASSETS.fetch(new Request(new URL('/', request.url)));
  const c = (await channelById(env, ctx)).get(id);
  if (!c) return withSecurityHeaders(page);
  const title = `/${c.id}${c.n && c.n.toLowerCase() !== c.id ? ` · ${c.n}` : ''} on TabbyCats`;
  const desc = `Casts from /${c.id}${c.f ? `, ${c.f.toLocaleString('en-US')} followers` : ''}. Add it as a tab in one click, meow!`;
  const set = (attr) => ({ element: (el) => el.setAttribute('content', attr) });
  let rewriter = new HTMLRewriter()
    .on('title', { element: (el) => el.setInnerContent(title) })
    .on('meta[property="og:title"]', set(title))
    .on('meta[name="twitter:title"]', set(title))
    .on('meta[property="og:description"]', set(desc))
    .on('meta[name="twitter:description"]', set(desc))
    .on('meta[name="description"]', set(desc))
    .on('meta[property="og:url"]', set(`https://${CANONICAL}/ch/${c.id}`));
  // The channel's picture on a full-size card (worker/og.js)
  const card = `https://${CANONICAL}/og/ch/${c.id}.png`;
  if (/^https:\/\//.test(c.i ?? '')) rewriter = rewriter.on('meta[property="og:image:alt"]', set(`/${c.id}`)).on('meta[property="og:image"]', set(card)).on('meta[name="twitter:image"]', set(card)).on('meta[property="og:image:width"]', set('800')).on('meta[property="og:image:height"]', set('419'));
  return withSecurityHeaders(rewriter.transform(page));
}

// Other apps reading TabbyCats' shared lists (Quilcast, Vibeshift, Terminus…): which app read which list,
// counted once per app, list and day (a day's repeat syncs aren't counted again). The app is the site a
// browser app runs on (its Origin) or a server's own name (the first word of its User-Agent). TabbyCats'
// own reads (same-origin) aren't counted. Nothing about the reader is kept.
async function noteListRead(request, env, list) {
  try {
    if (request.headers.get('sec-fetch-site') === 'same-origin') return;
    const origin = request.headers.get('origin');
    const ua = request.headers.get('user-agent') ?? '';
    let app = '';
    if (origin) app = new URL(origin).hostname;
    else if (!/^Mozilla\//.test(ua)) app = (ua.match(/^[^/\s(]+(?:\s[a-z]+)?/i)?.[0] ?? 'unknown').slice(0, 40);
    else return; // a person opening the .json link in a browser tab, not an app
    if (app === CANONICAL || app.endsWith('.tabbycats.party')) return;
    const seen = new Request(`https://tabbycats.party/__listreads/${new Date().toISOString().slice(0, 10)}/${encodeURIComponent(app)}/${list}`);
    if (await caches.default.match(seen)) return;
    await caches.default.put(seen, new Response('1', { headers: { 'cache-control': 'max-age=90000' } }));
    env.FUNNEL?.writeDataPoint({ blobs: ['list_read', app, list], indexes: ['list_read'] });
    if (/^[A-Za-z0-9]{8}$/.test(list)) await bumpReach(env, list, app.replace(/\s(lists?|bot|fetcher)$/i, ''));
  } catch {
    /* counting never gets in the way */
  }
}

export default {
  // Every 2 minutes: new photos for cats (cats.js), and sticker counts (stickeruse.js)
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scanCatPhotos(env));
    // The badge rule, one signed-in account per tick (about 10 requests; a call to itself got canceled)
    ctx.waitUntil(sweepBadges(env, event.scheduledTime).then((r) => r && console.log('badge sweep', JSON.stringify(r)), (e) => console.log('badge sweep failed', String(e))));
    // Sticker counts run as their own call, with their own request budget
    ctx.waitUntil(env.SELF.fetch('https://tabbycats.party/__internal/stickeruse', { method: 'POST', headers: { 'x-internal-key': env.INTERNAL_KEY ?? '' } }).catch(() => {}));
    // Web Push alerts for opted-in devices (own call & request budget)
    ctx.waitUntil(env.SELF.fetch('https://tabbycats.party/__internal/push', { method: 'POST', headers: { 'x-internal-key': env.INTERNAL_KEY ?? '' } }).catch(() => {}));
    // Every 30 minutes: Farcaster sign-ins the page didn't report, from the chain (signins.js)
    const at = new Date(event.scheduledTime ?? Date.now());
    if (at.getUTCMinutes() % 30 < 2)
      ctx.waitUntil(syncFarcasterSignins(env).then((r) => r.added.length && console.log('farcaster sign-ins from chain', JSON.stringify(r)), (e) => console.log('farcaster chain sync failed', String(e))));
    // Mondays from noon UTC (Sunday has ended everywhere), until the week's rewards are paid (weekly.js)
    const now = new Date(event.scheduledTime ?? Date.now());
    if ((now.getUTCDay() === 1 && now.getUTCHours() >= 12) || now.getUTCDay() === 2)
      ctx.waitUntil(env.SELF.fetch('https://tabbycats.party/__internal/weekly', { method: 'POST', headers: { 'x-internal-key': env.INTERNAL_KEY ?? '' } }).catch(() => {}));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Always encrypted, always on the main domain (a tampered plain-HTTP page could capture a recovery phrase)
    if (url.protocol === 'http:' || (url.hostname !== CANONICAL && url.hostname.endsWith('.party'))) {
      url.protocol = 'https:';
      if (url.hostname.endsWith('.party')) url.hostname = CANONICAL;
      return Response.redirect(url.toString(), 301);
    }
    // Scanners hunting for leaked files (/.env, /.git/config, /backup.sql…): none exist here, but the app's
    // fallback page would answer 200 and count as a page view. A plain 404 instead.
    if (PROBE.test(url.pathname)) return new Response('Not found', { status: 404 });
    if (request.method === 'POST' && url.pathname === '/api/signer-request') {
      // Only TabbyCats' own pages may start a sign-in (raises the bar for look-alike sites).
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SIGNIN_LIMIT && !(await env.SIGNIN_LIMIT.limit({ key: ip })).success)
        return json({ error: 'Too many sign-in attempts. Try again in a minute.' }, 429);
      return signerRequest(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/api/hypersnap-request') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SIGNIN_LIMIT && !(await env.SIGNIN_LIMIT.limit({ key: ip })).success)
        return json({ error: 'Too many sign-in attempts. Try again in a minute.' }, 429);
      return hypersnapRequest(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/api/hypersnap-signin') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SIGNIN_LIMIT && !(await env.SIGNIN_LIMIT.limit({ key: ip })).success) return json({}, 429);
      return noteSignin(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/api/farcaster-signin') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SIGNIN_LIMIT && !(await env.SIGNIN_LIMIT.limit({ key: ip })).success) return json({}, 429);
      return noteFarcasterSignin(request, env);
    }
    if (request.method === 'GET' && url.pathname === '/api/cats') return catsHistory(env, ctx);
    if (request.method === 'POST' && url.pathname === '/__internal/weekly') {
      // The Monday streak rewards (weekly.js), one step per call. ?check=<fid>&week=YYYY-MM-DD checks one
      // account for one week and pays nothing (for testing)
      if (!env.INTERNAL_KEY || request.headers.get('x-internal-key') !== env.INTERNAL_KEY) return new Response(null, { status: 404 });
      const check = Number(url.searchParams.get('check'));
      const week = url.searchParams.get('week') ?? '';
      if (check) return new Response(JSON.stringify({ fid: check, week, actions: /^\d{4}-\d{2}-\d{2}$/.test(week) ? await filledWeek(check, week) : null }), { headers: { 'content-type': 'application/json' } });
      const run = await weeklyRewards(env);
      return new Response(JSON.stringify({ monday: run.monday, status: run.status, left: run.todo?.length, qualified: run.qualified?.length, error: run.error }), { headers: { 'content-type': 'application/json' } });
    }
    if (request.method === 'POST' && url.pathname === '/__internal/badges') {
      // The badge rule, one account per call (badges.js). ?check=<fid> only reports that account's latest TabbyCats cast day
      if (!env.INTERNAL_KEY || request.headers.get('x-internal-key') !== env.INTERNAL_KEY) return new Response(null, { status: 404 });
      const check = Number(url.searchParams.get('check'));
      const out = check ? { fid: check, day: await latestTabbyCast(check) } : await sweepBadges(env);
      return new Response(JSON.stringify(out), { headers: { 'content-type': 'application/json' } });
    }
    if (request.method === 'POST' && url.pathname === '/__internal/stickeruse') {
      if (!env.INTERNAL_KEY || request.headers.get('x-internal-key') !== env.INTERNAL_KEY) return new Response(null, { status: 404 });
      await countStickers(env);
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && url.pathname === '/__internal/push') {
      if (!env.INTERNAL_KEY || request.headers.get('x-internal-key') !== env.INTERNAL_KEY) return new Response(null, { status: 404 });
      const res = await scanPush(env);
      if (res?.sent) console.log('web push', JSON.stringify(res));
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && url.pathname === '/__internal/catpics') {
      // The every-minute photo scan's batches (worker/cats.js): only the Worker itself knows the key
      if (!env.INTERNAL_KEY || request.headers.get('x-internal-key') !== env.INTERNAL_KEY) return new Response(null, { status: 404 });
      return catPics(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/api/feeds') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: ip })).success) return json({ error: 'Too many shares. Try again in a minute.' }, 429);
      const made = await createFeed(request, env);
      // Anonymous count of share links made (no list, no account): see scripts/funnel.sh
      if (made.ok) env.FUNNEL?.writeDataPoint({ blobs: ['share_created', ''], indexes: ['share_created'] });
      return made;
    }
    if (request.method === 'POST' && url.pathname === '/api/boards') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: ip })).success) return json({ error: 'Too many tries. Try again in a minute.' }, 429);
      return createBoard(request, env);
    }
    const boardApi = url.pathname.match(/^\/api\/boards\/([A-Za-z0-9]{12})$/);
    if (request.method === 'POST' && boardApi) {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      return takeBoard(env, boardApi[1]);
    }
    const boardLink = url.pathname.match(/^\/b\/([A-Za-z0-9]{12})$/);
    if (request.method === 'GET' && boardLink && BOARD_ID.test(boardLink[1])) {
      const page = await env.ASSETS.fetch(new Request(new URL('/', request.url)));
      const res = withSecurityHeaders(page);
      res.headers.set('x-robots-tag', 'noindex');
      return res;
    }
    if (request.method === 'GET' && url.pathname === '/api/unfurl') {
      // Only TabbyCats' own pages, and a generous per-visitor limit (a feed can hold many links)
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return json({}, 429);
      return unfurl(request, env, ctx, async (id) => (CHANNEL_ID.test(id) ? (await channelById(env, ctx)).get(id) : null));
    }
    if (request.method === 'GET' && url.pathname === '/api/push/vapid') {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      return vapidPublic(env);
    }
    if (request.method === 'POST' && url.pathname.startsWith('/api/push/')) {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: `push:${ip}` })).success) return json({ error: 'Slow down a little' }, 429);
      if (url.pathname === '/api/push/subscribe') return pushSubscribe(request, env);
      if (url.pathname === '/api/push/unsubscribe') return pushUnsubscribe(request, env);
      if (url.pathname === '/api/push/test') return pushTest(request, env);
    }
    if (request.method === 'GET' && url.pathname === '/api/badges') return badges(env, ctx);
    if (request.method === 'GET' && url.pathname === '/api/badges/me') return badgeHidden(env, Number(url.searchParams.get('fid')));
    if (request.method === 'POST' && url.pathname === '/api/badges/cast') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({}, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: `cast:${ip}` })).success) return json({}, 429);
      return noteCast(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/api/badges/me') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: `badge:${ip}` })).success) return json({ error: 'Slow down a little' }, 429);
      return setBadge(request, env);
    }
    if (request.method === 'POST' && url.pathname === '/api/translate') {
      // Only TabbyCats' own pages; 30 a minute per visitor
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.TRANSLATE_LIMIT && !(await env.TRANSLATE_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      return translate(request, env, ctx);
    }
    if (request.method === 'POST' && url.pathname.startsWith('/api/tip')) {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      // Connect being slow or unreachable is an answer too, not a crash
      try {
        if (url.pathname === '/api/tip/status') return await tipStatus(request);
        if (url.pathname === '/api/tip/send') return await sendTip(request, env, ctx);
        if (url.pathname === '/api/tip/balance') return await tipBalance(request);
        if (url.pathname === '/api/tip/portfolio') return await tipPortfolio(request);
        if (url.pathname === '/api/tip/receive') return await receiveTips(request, env);
        if (url.pathname === '/api/tip/recipients') return await tipRecipients(request, env);
        if (url.pathname === '/api/tip/destination') return await tipDestination(request);
        if (url.pathname === '/api/tip/open') return await noteTipOpen();
        if (url.pathname === '/api/tip/received') return await receivedTreats(request, env);
        if (url.pathname === '/api/tip/last') return await lastTreat(request, env);
      } catch (e) {
        console.log('tip route failed', url.pathname, String(e));
        return json({ error: "Couldn't reach Quidli Connect. Try again in a moment." }, 502);
      }
    }
    if (request.method === 'POST' && url.pathname === '/api/funnel') {
      // Anonymous sign-in step counters (see src/funnel.ts): only known steps and reasons, from TabbyCats' pages
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return new Response(null, { status: 403 });
      const d = await request.json().catch(() => null);
      const steps = ['chooser', 'open_farcaster', 'open_hypersnap', 'fc_qr', 'farcaster_done', 'hypersnap_done', 'nudge_shown', 'nudge_dismissed', 'share_added', 'tab_made', 'hs_wc_shown', 'hs_connected', 'hs_no_account', 'hs_declined', 'hs_failed'];
      const whys = ['', 'topbar', 'like', 'recast', 'reply', 'quote', 'follow', 'treat', 'personal', 'nudge', 'link', 'other', 'new', 'list', 'keywords', 'wallet', 'wc', 'phrase'];
      // A tab added from a share link also says which shared tab (its /f/<id>; nothing about who added it)
      const list = d?.step === 'share_added' && /^[A-Za-z0-9]{8}$/.test(String(d.list ?? '')) ? await countableAdd(request, env, String(d.list)) : '';
      if (d && steps.includes(d.step) && whys.includes(d.why ?? '')) env.FUNNEL?.writeDataPoint({ blobs: [d.step, d.why ?? '', list], indexes: [d.step] });
      return new Response(null, { status: 204 });
    }
    if (request.method === 'POST' && url.pathname === '/api/catpics') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return json({ cats: [] }, 429);
      return catPics(request, env);
    }
    if (request.method === 'GET' && (url.pathname === '/api/links/top' || url.pathname === '/api/links/latest')) {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      return url.pathname === '/api/links/top' ? topLinks() : latestLinks();
    }
    // Sticker pack use counts, open to any app (counts only; see "Sticker counts" in the README)
    if (request.method === 'GET' && url.pathname === '/api/stickers/uses') {
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return new Response('{"error":"Slow down a little"}', { status: 429, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' } });
      const pack = url.searchParams.get('pack');
      return stickerUsesPublic(env, ctx, pack && /^https:\/\//.test(pack) && pack.length <= 500 ? pack : null);
    }
    if (request.method === 'GET' && url.pathname.startsWith('/api/stickers')) {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      if (url.pathname === '/api/stickers') return stickerDirectory();
      if (url.pathname === '/api/stickers/known') return knownStickers();
      if (url.pathname === '/api/stickers/pack') return stickerPack(url.searchParams.get('url'));
      if (url.pathname === '/api/stickers/week') return stickerWeek(env);
      if (url.pathname === '/api/stickers/mine') return stickerMine(env, Number(url.searchParams.get('fid')));
    }
    if (request.method === 'GET' && url.pathname === '/api/gifs') {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      return searchGifs(request, ctx);
    }
    if (request.method === 'GET' && url.pathname === '/api/channels') return searchChannels(url, env, ctx);
    if (request.method === 'GET' && url.pathname === '/api/via') {
      // which app each cast came from (see via.js): TabbyCats' pages only, a generous per-visitor limit
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return json({}, 429);
      return viaApps(url);
    }
    const feedApi = url.pathname.match(/^\/api\/feeds\/([A-Za-z0-9]{8})$/);
    if (request.method === 'GET' && feedApi) {
      const raw = await env.FEEDS.get(feedApi[1]);
      if (!raw) return json({ error: 'Not found' }, 404);
      const { key, keys, ...feed } = JSON.parse(raw); // never hand out the edit tokens' hashes
      return new Response(JSON.stringify(feed), {
        headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${feed.live ? 30 : 300}` },
      });
    }
    if (request.method === 'PUT' && feedApi) {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: ip })).success) return json({ error: 'Too many updates. Try again in a minute.' }, 429);
      return updateFeed(request, env, feedApi[1]);
    }
    const editClaim = url.pathname.match(/^\/api\/feeds\/([A-Za-z0-9]{8})\/edit$/);
    if (request.method === 'POST' && editClaim) {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: ip })).success) return json({ error: 'Too many tries. Try again in a minute.' }, 429);
      return claimEdit(request, env, editClaim[1]);
    }
    const og = request.method === 'GET' && url.pathname.match(/^\/og\/(e|c|ch)\/([0-9a-z-]{1,64})\.png$/);
    if (og) {
      const [, kind, id] = og;
      if (kind === 'e') return ogPng(request, ctx, 'emoji', id);
      const cc = kind === 'c' && id.match(CAST_CARD);
      if (cc) return ogPng(request, ctx, 'picture', (await castPreview(cc[2], fidOf(cc[1])))?.pfp ?? '');
      if (kind === 'ch') return ogPng(request, ctx, 'picture', (await channelById(env, ctx)).get(id)?.i ?? '');
      return new Response('Not found', { status: 404 });
    }
    const castLink = url.pathname.match(/^\/c\/(?:(\d{1,20})\/)?(?:0x)?([0-9a-fA-F]{40})$/);
    if (request.method === 'GET' && castLink) return castPage(request, env, castLink[2].toLowerCase(), fidOf(castLink[1]));
    const channelLink = url.pathname.match(/^\/ch\/([a-z0-9][a-z0-9-]{0,31})$/i);
    if (request.method === 'GET' && channelLink) return channelPage(request, env, ctx, channelLink[1].toLowerCase());
    // Portable lists: any shared list as JSON, open to every app (see worker/lists.js)
    const listLink = url.pathname.match(/^\/f\/([A-Za-z0-9]{8})\.json$/);
    if (request.method === 'GET' && listLink && FEED_ID.test(listLink[1])) {
      ctx.waitUntil(noteListRead(request, env, listLink[1]));
      return listJson(env, listLink[1]);
    }
    if (request.method === 'GET' && (url.pathname === '/api/lists' || url.pathname === '/.well-known/caster-lists')) {
      const asked = url.searchParams.has('curator');
      if (url.pathname === '/.well-known/caster-lists') ctx.waitUntil(noteListRead(request, env, asked ? `curator:${Number(url.searchParams.get('curator')) || 0}` : 'index'));
      return asked ? listsBy(env, Number(url.searchParams.get('curator'))) : listCurators(env);
    }
    if (request.method === 'GET' && url.pathname === '/api/lists/mine') {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      return listsMine(env, url.searchParams.get('fid'));
    }
    if (request.method === 'GET' && url.pathname === '/api/lists/reach') {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      return listReach(env, url.searchParams.get('id'));
    }
    if (request.method === 'GET' && url.pathname === '/api/lists/tosign') return toSign(env, url.searchParams.get('id'));
    if (request.method === 'POST' && url.pathname === '/api/lists/claim') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SHARE_LIMIT && !(await env.SHARE_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      return claimList(request, env);
    }
    if (request.method === 'GET' && url.pathname === '/api/lists/import') {
      if (request.headers.get('sec-fetch-site') !== 'same-origin') return json({ error: 'Forbidden' }, 403);
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.UNFURL_LIMIT && !(await env.UNFURL_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      return importList(env, url.searchParams.get('url'), url.searchParams.get('as') === 'published');
    }
    const feedLink = url.pathname.match(/^\/f\/([A-Za-z0-9]{8})$/);
    if (request.method === 'GET' && feedLink && FEED_ID.test(feedLink[1])) return feedPage(request, env, feedLink[1]);
    if (request.method === 'POST' && url.pathname === '/api/submit') {
      if (request.headers.get('origin') !== `https://${CANONICAL}`) return json({ error: 'Forbidden' }, 403); // for TabbyCats' pages, not an open relay
      const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
      if (env.SUBMIT_LIMIT && !(await env.SUBMIT_LIMIT.limit({ key: ip })).success) return json({ error: 'Slow down a little' }, 429);
      return submit(request);
    }
    // Our sticker pack is for every app: let other sites read it (it's public artwork)
    if (url.pathname.startsWith('/stickers/')) {
      const asset = await env.ASSETS.fetch(request);
      const type = asset.headers.get('content-type') ?? '';
      if (!asset.ok || !/^(application\/json|image\/)/.test(type)) return withSecurityHeaders(asset); // not one of our files (e.g. the app's fallback page)
      const res = new Response(asset.body, asset);
      res.headers.set('access-control-allow-origin', '*');
      res.headers.set('cache-control', 'public, max-age=3600');
      return res;
    }
    return withSecurityHeaders(await env.ASSETS.fetch(request));
  },
};
