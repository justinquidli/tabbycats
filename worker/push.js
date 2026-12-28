// Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256) for mobile PWAs (iOS 16.4+ Home Screen,
// Android) and background desktop browsers. Uses WebCrypto only (zero extra deps).
//  - Subscriptions live in a single KV key (`push:subs`, capped at 500 devices) so reads are 1 KV op
//    and quiet cron ticks use 0 KV writes.
//  - Every 2 minutes (via /__internal/push), scans the last ~2.5 min of events on Farcaster and
//    Hypersnap in one shared pass (6 node fetches total, regardless of subscriber count) and pushes
//    replies, quotes and mentions (plus likes/recasts/follows when opted in).
//  - Treats push immediately from worker/tips.js when recorded.
import { ed25519 } from '@noble/curves/ed25519.js';
import { spendWrites } from './budget.js';
import { nodeFetch } from './nodes.js';
import { keyActive } from './tips.js';

const FARCASTER = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP = 'https://haatz.quilibrium.com';
const BLOCK_SHIFT = 16384;
const LOOK_BACK_BLOCKS = 150; // ~2.5 minutes, overlapping the 2-minute cron slightly
const FC_EPOCH = 1609459200;
const SUBS_KEY = 'push:subs';
const SENT_KEY = 'push:sent';
const SENT_TTL_MS = 15 * 60 * 1000;
const MAX_SUBS = 500;
const MAX_MUTED = 1000;
const VAPID_SUBJECT = 'mailto:meow@tabbycats.party';

const enc = new TextEncoder();
const reply = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

// ---- base64url helpers ----
function b64uEncode(bytes) {
  let s = '';
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Accepts both standard base64 (+, /, =) from PushSubscription.toJSON() and base64url (-, _)
export function b64Decode(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(str)) return null;
  const norm = str.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
  try {
    const bin = atob(norm + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function cat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function hexToBytes(h) {
  const s = h.replace(/^0x/i, '');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function endpointId(endpoint) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(endpoint)));
  return b64uEncode(digest.subarray(0, 18));
}

function validEndpoint(raw) {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  let u;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (!h.includes('.') || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || /^[\d.]+$/.test(h) || h.includes(':')) return null;
  if (h === 'tabbycats.party' || h.endsWith('.tabbycats.party')) return null;
  return u;
}

// ---- RFC 8292 VAPID ES256 JWT ----
export async function vapidHeader(endpointUrl, publicKeyB64u, privateKeyB64u) {
  const pub = b64Decode(publicKeyB64u);
  const priv = b64Decode(privateKeyB64u);
  if (!pub || pub.length !== 65 || pub[0] !== 0x04 || !priv || priv.length !== 32) {
    throw new Error('Invalid VAPID key configuration');
  }
  const jwk = {
    kty: 'EC',
    crv: 'P-256',
    x: b64uEncode(pub.subarray(1, 33)),
    y: b64uEncode(pub.subarray(33, 65)),
    d: b64uEncode(priv),
    ext: false,
  };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const header = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64uEncode(
    enc.encode(
      JSON.stringify({
        aud: endpointUrl.origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: VAPID_SUBJECT,
      }),
    ),
  );
  const input = `${header}.${payload}`;
  // WebCrypto ECDSA P-256 outputs raw 64-byte r||s (IEEE P1363), which is the exact JWS ES256 format
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(input)));
  return `vapid t=${input}.${b64uEncode(sig)}, k=${publicKeyB64u}`;
}

// ---- RFC 8291 aes128gcm payload encryption ----
export async function encryptWebPush(payloadBytes, uaPublicB64, authB64) {
  const uaPubRaw = b64Decode(uaPublicB64);
  const authSecret = b64Decode(authB64);
  if (!uaPubRaw || uaPubRaw.length !== 65 || uaPubRaw[0] !== 0x04) throw new Error('Invalid p256dh');
  if (!authSecret || authSecret.length !== 16) throw new Error('Invalid auth secret');

  const uaPubKey = await crypto.subtle.importKey('raw', uaPubRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const asPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', asPair.publicKey));
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaPubKey }, asPair.privateKey, 256));

  // RFC 8291 §3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, 32)
  const keyInfo = cat(enc.encode('WebPush: info\0'), uaPubRaw, asPubRaw);
  const ecdhHkdf = await crypto.subtle.importKey('raw', ecdhSecret, 'HKDF', false, ['deriveBits']);
  const ikm = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: authSecret, info: keyInfo }, ecdhHkdf, 256));

  // RFC 8291 §3.4: CEK (16 bytes) and NONCE (12 bytes) from random 16-byte salt
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prkHkdf = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const cekBits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('Content-Encoding: aes128gcm\0') }, prkHkdf, 128);
  const nonce = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('Content-Encoding: nonce\0') }, prkHkdf, 96));

  const aesKey = await crypto.subtle.importKey('raw', cekBits, 'AES-GCM', false, ['encrypt']);
  const record = cat(payloadBytes, Uint8Array.of(0x02)); // final record delimiter (RFC 8188)
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, record));

  // 86-byte aes128gcm header: salt (16) || rs=4096 (4 BE) || idlen=65 (1) || as_pub (65)
  const header = new Uint8Array(86);
  header.set(salt, 0);
  header[16] = 0;
  header[17] = 0;
  header[18] = 0x10;
  header[19] = 0;
  header[20] = 65;
  header.set(asPubRaw, 21);
  return cat(header, ciphertext);
}

async function sendWebPush(env, sub, payloadObj) {
  const endpointUrl = validEndpoint(sub.endpoint);
  if (!endpointUrl) return { ok: false, gone: true, status: 400 };
  const body = await encryptWebPush(enc.encode(JSON.stringify(payloadObj)), sub.p256dh, sub.auth);
  const auth = await vapidHeader(endpointUrl, env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  const res = await fetch(endpointUrl.href, {
    method: 'POST',
    headers: {
      Authorization: auth,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '86400',
      Urgency: 'normal',
    },
    body,
    signal: AbortSignal.timeout(8000),
  });
  const gone = res.status === 404 || res.status === 410;
  if (!res.ok) console.log('web push failed', res.status, endpointUrl.hostname);
  return { ok: res.ok, gone, status: res.status };
}

// ---- Subscription management (KV key: push:subs) ----
async function readSubs(env) {
  try {
    const d = await env.FEEDS.get(SUBS_KEY, 'json');
    return d && typeof d === 'object' && !Array.isArray(d) ? d : {};
  } catch {
    return {};
  }
}

async function writeSubs(env, subs) {
  const entries = Object.entries(subs);
  const trimmed =
    entries.length > MAX_SUBS
      ? Object.fromEntries(entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0)).slice(0, MAX_SUBS))
      : subs;
  await env.FEEDS.put(SUBS_KEY, JSON.stringify(trimmed));
}

async function verifyAccountProof(proof, verb) {
  const fid = Number(proof?.fid);
  const signer = String(proof?.signer ?? '').toLowerCase();
  const at = String(proof?.at ?? '');
  const sig = String(proof?.signature ?? '');
  if (!Number.isSafeInteger(fid) || fid <= 0 || !/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig)) return null;
  if (!(Math.abs(Date.now() - Date.parse(at)) < 10 * 60 * 1000)) return null;
  const msg = `TabbyCats: ${verb} push alerts for account ${fid} (${at})`;
  try {
    if (!ed25519.verify(hexToBytes(sig), enc.encode(msg), hexToBytes(signer), { zip215: false })) return null;
    if (!(await keyActive(fid, signer))) return null;
    return fid;
  } catch {
    return null;
  }
}

/** GET /api/push/vapid: returns the public VAPID key (or empty string if not configured yet). */
export function vapidPublic(env) {
  return new Response(JSON.stringify({ publicKey: env.VAPID_PUBLIC_KEY || '' }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600' },
  });
}

/** POST /api/push/subscribe: register or update a device's Web Push subscription for verified fid(s). */
export async function pushSubscribe(request, env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return reply({ error: 'Push not configured' }, 503);
  const body = await request.json().catch(() => null);
  const sub = body?.subscription;
  const endpointUrl = validEndpoint(sub?.endpoint);
  const rawP256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh : '';
  const rawAuth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth : '';
  const pubBytes = b64Decode(rawP256dh);
  const authBytes = b64Decode(rawAuth);
  if (!endpointUrl || !pubBytes || pubBytes.length !== 65 || pubBytes[0] !== 0x04 || !authBytes || authBytes.length !== 16) {
    return reply({ error: 'Invalid push subscription' }, 400);
  }
  const p256dh = b64uEncode(pubBytes);
  const auth = b64uEncode(authBytes);
  const proofs = Array.isArray(body?.accounts) ? body.accounts.slice(0, 3) : [];
  if (!proofs.length) return reply({ error: 'Sign in first' }, 400);
  const verified = (await Promise.all(proofs.map((p) => verifyAccountProof(p, 'enable')))).filter((f) => !!f);
  const fids = [...new Set(verified)];
  if (!fids.length) return reply({ error: "Couldn't verify your posting key" }, 403);

  const id = await endpointId(endpointUrl.href);
  const subs = await readSubs(env);
  const prev = subs[id];
  const reactions = body?.reactions === true;
  const rawMuted = Array.isArray(body?.muted) ? body.muted : Array.isArray(prev?.muted) ? prev.muted : [];
  const mutedSeen = new Set();
  for (const raw of rawMuted) {
    const f = Number(raw);
    if (Number.isSafeInteger(f) && f > 0) {
      mutedSeen.delete(f);
      mutedSeen.add(f);
    }
  }
  const muted = [...mutedSeen].slice(-MAX_MUTED).sort((a, b) => a - b);
  const prevMuted = Array.isArray(prev?.muted) ? prev.muted : [];
  const same =
    prev &&
    prev.endpoint === endpointUrl.href &&
    prev.p256dh === p256dh &&
    prev.auth === auth &&
    !!prev.reactions === reactions &&
    Array.isArray(prev.fids) &&
    prev.fids.length === fids.length &&
    fids.every((f) => prev.fids.includes(f)) &&
    prevMuted.length === muted.length &&
    muted.every((f) => prevMuted.includes(f));
  if (same) return reply({ ok: true });
  if (!(await spendWrites(request))) return reply({ error: 'Try again tomorrow' }, 429);

  subs[id] = { fids, endpoint: endpointUrl.href, p256dh, auth, reactions, ...(muted.length ? { muted } : {}), updatedAt: Date.now() };
  await writeSubs(env, subs);
  return reply({ ok: true });
}

/** POST /api/push/unsubscribe: remove this device's push endpoint from KV immediately. */
export async function pushUnsubscribe(request, env) {
  const body = await request.json().catch(() => null);
  const endpointUrl = validEndpoint(body?.endpoint);
  if (!endpointUrl) return reply({ ok: true });
  const id = await endpointId(endpointUrl.href);
  const subs = await readSubs(env);
  if (!(id in subs)) return reply({ ok: true });
  if (!(await spendWrites(request))) return reply({ ok: false }, 429);
  delete subs[id];
  await writeSubs(env, subs);
  return reply({ ok: true });
}

/** POST /api/push/test: send a real Web Push through Apple/Google's push server to this device. */
export async function pushTest(request, env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return reply({ error: 'Push not configured' }, 503);
  const body = await request.json().catch(() => null);
  const endpointUrl = validEndpoint(body?.endpoint);
  if (!endpointUrl) return reply({ error: 'Invalid subscription' }, 400);
  const fid = await verifyAccountProof(body, 'test');
  if (!fid) return reply({ error: "Couldn't verify your posting key" }, 403);

  const id = await endpointId(endpointUrl.href);
  const subs = await readSubs(env);
  const sub = subs[id];
  if (!sub || !sub.fids?.includes(fid)) return reply({ error: 'Device not subscribed yet' }, 404);

  const res = await sendWebPush(env, sub, {
    title: 'TabbyCats',
    body: 'Push alerts are working 🐾',
    tag: 'tabbycats-test',
    url: '/',
    badgeCount: 1,
  });
  if (res.gone) {
    delete subs[id];
    await writeSubs(env, subs).catch(() => {});
    return reply({ error: 'Push subscription expired. Toggle alerts off and on again.' }, 410);
  }
  if (!res.ok) return reply({ error: `Push service returned ${res.status}` }, 502);
  return reply({ ok: true });
}

// ---- Username resolution (cached 1h in Cache API, 0 KV ops) ----
async function usernameFor(fid, network) {
  const cacheKey = new Request(`https://tabbycats.party/__pushuser/${fid}`);
  const hit = await caches.default.match(cacheKey);
  if (hit) return (await hit.text()) || `fid:${fid}`;
  const base = fid >= 2 ** 32 || network === 'hypersnap' ? HYPERSNAP : FARCASTER;
  try {
    const r = await nodeFetch(`${base}/v1/userDataByFid?fid=${fid}&user_data_type=6`, {}, 3500);
    if (r.ok) {
      const d = await r.json();
      const msgs = d?.messages ?? (d?.data ? [d] : []);
      const u = msgs.map((m) => m?.data?.userDataBody).find((b) => b?.type === 'USER_DATA_TYPE_USERNAME')?.value;
      if (typeof u === 'string' && u.trim()) {
        const label = `@${u.trim()}`;
        await caches.default.put(cacheKey, new Response(label, { headers: { 'cache-control': 'max-age=3600' } }));
        return label;
      }
    }
  } catch {
    /* fall through */
  }
  return `fid:${fid}`;
}

// Global deduplication across Cloudflare PoPs: stored in a single KV key (`push:sent`) and only
// written when a push is actually sent (0 KV writes on quiet ticks), pruned to 15 minutes.
async function readSentMap(env) {
  try {
    const raw = await env.FEEDS.get(SENT_KEY, 'json');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const cutoff = Date.now() - SENT_TTL_MS;
    const out = {};
    for (const [k, ts] of Object.entries(raw)) {
      if (typeof ts === 'number' && ts > cutoff) out[k] = ts;
    }
    return out;
  } catch {
    return {};
  }
}

function trimBody(s) {
  const clean = String(s ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > 140 ? clean.slice(0, 139) + '…' : clean;
}

function titleFor(kind, who) {
  if (kind === 'quote') return `${who} quoted you`;
  if (kind === 'mention') return `${who} mentioned you`;
  if (kind === 'like') return `❤️ ${who} liked your cast`;
  if (kind === 'recast') return `🔁 ${who} recasted you`;
  if (kind === 'follow') return `👥 ${who} followed you`;
  if (kind === 'treat') return `🐟 ${who} sent you a treat`;
  return `${who} replied to you`;
}

// ---- Every 2 minutes: scan recent events once for ALL subscribed FIDs ----
export async function scanPush(env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return { skipped: 'no-vapid' };
  const subs = await readSubs(env);
  const subEntries = Object.entries(subs);
  if (!subEntries.length) return { skipped: 'no-subs' };

  const fids = new Set();
  const reactionFids = new Set();
  for (const [, sub] of subEntries) {
    for (const f of sub.fids ?? []) {
      fids.add(f);
      if (sub.reactions) reactionFids.add(f);
    }
  }
  if (!fids.size) return { skipped: 'no-fids' };

  // Collect matching events across both networks (6 fetches total)
  // Per target fid -> Map<dedupeKey, event>
  const perFid = new Map();
  const addEvent = (targetFid, dedupeKey, ev) => {
    let m = perFid.get(targetFid);
    if (!m) perFid.set(targetFid, (m = new Map()));
    if (!m.has(dedupeKey)) m.set(dedupeKey, ev);
  };

  const scanNode = async (network, base) => {
    const infoRes = await nodeFetch(`${base}/v1/info`, {}, 6000);
    if (!infoRes.ok) return;
    const info = await infoRes.json();
    for (const s of info.shardInfos ?? []) {
      if (!s.shardId) continue;
      let from = Math.max(0, s.maxHeight - LOOK_BACK_BLOCKS) * BLOCK_SHIFT;
      for (let page = 0; page < 2; page++) {
        const evRes = await nodeFetch(`${base}/v1/events?from_event_id=${from}&shard_index=${s.shardId}&pageSize=1000`, {}, 7000);
        if (!evRes.ok) break;
        const events = (await evRes.json()).events ?? [];
        for (const e of events) {
          if (e.type !== 'HUB_EVENT_TYPE_MERGE_MESSAGE') continue;
          const msg = e.mergeMessageBody?.message;
          const data = msg?.data;
          const actor = Number(data?.fid);
          if (!Number.isSafeInteger(actor) || actor <= 0) continue;
          const type = data?.type;
          const ts = (FC_EPOCH + Number(data.timestamp || 0)) * 1000;

          if (type === 'MESSAGE_TYPE_CAST_ADD' && data.castAddBody) {
            const body = data.castAddBody;
            const hash = String(msg.hash ?? '').toLowerCase();
            if (!hash) continue;
            const text = typeof body.text === 'string' ? body.text : '';
            const parentFid = Number(body.parentCastId?.fid);
            const bareHash = hash.replace(/^0x/, '');
            if (fids.has(parentFid) && actor !== parentFid) {
              addEvent(parentFid, `c:${hash}:${parentFid}`, { kind: 'reply', actor, network, hash, text, ts, url: `/c/${actor}/${bareHash}` });
            }
            for (const em of body.embeds ?? []) {
              const qFid = Number(em?.castId?.fid);
              if (fids.has(qFid) && actor !== qFid) {
                addEvent(qFid, `c:${hash}:${qFid}`, { kind: 'quote', actor, network, hash, text, ts, url: `/c/${actor}/${bareHash}` });
              }
            }
            for (const mFid of body.mentions ?? []) {
              const mf = Number(mFid);
              if (fids.has(mf) && actor !== mf) {
                addEvent(mf, `c:${hash}:${mf}`, { kind: 'mention', actor, network, hash, text, ts, url: `/c/${actor}/${bareHash}` });
              }
            }
          } else if (type === 'MESSAGE_TYPE_REACTION_ADD' && reactionFids.size) {
            const rb = data.reactionBody;
            const targetFid = Number(rb?.targetCastId?.fid);
            const targetHash = String(rb?.targetCastId?.hash ?? '').toLowerCase();
            const kind = rb?.type === 'REACTION_TYPE_LIKE' ? 'like' : rb?.type === 'REACTION_TYPE_RECAST' ? 'recast' : null;
            if (kind && reactionFids.has(targetFid) && actor !== targetFid && targetHash) {
              addEvent(targetFid, `a:${kind}:${actor}:${targetHash}`, { kind, actor, network, text: '', ts, url: `/c/${targetFid}/${targetHash.replace(/^0x/, '')}` });
            }
          } else if (type === 'MESSAGE_TYPE_LINK_ADD' && reactionFids.size) {
            const lb = data.linkBody;
            const targetFid = Number(lb?.targetFid);
            if (lb?.type === 'follow' && reactionFids.has(targetFid) && actor !== targetFid) {
              addEvent(targetFid, `f:${actor}:${targetFid}`, { kind: 'follow', actor, network, text: '', ts, url: '/' });
            }
          }
        }
        if (events.length < 1000) break;
        from = Number(events[events.length - 1].id) + 1;
      }
    }
  };

  await Promise.all([scanNode('farcaster', FARCASTER).catch(() => {}), scanNode('hypersnap', HYPERSNAP).catch(() => {})]);
  if (!perFid.size) return { checked: subEntries.length, sent: 0 };

  const sentMap = await readSentMap(env);
  let sent = 0;
  let dirtySubs = false;
  let dirtySent = false;
  const now = Date.now();

  for (const [id, sub] of subEntries) {
    const muted = Array.isArray(sub.muted) && sub.muted.length ? new Set(sub.muted) : null;
    const fresh = [];
    for (const fid of sub.fids ?? []) {
      const m = perFid.get(fid);
      if (!m) continue;
      for (const [dedupeKey, ev] of m) {
        if (muted?.has(ev.actor)) continue;
        if ((ev.kind === 'like' || ev.kind === 'recast' || ev.kind === 'follow') && !sub.reactions) continue;
        const fullKey = `${id}:${dedupeKey}`;
        if (sentMap[fullKey]) continue;
        fresh.push({ fullKey, ev });
      }
    }
    if (!fresh.length) continue;

    fresh.sort((a, b) => a.ev.ts - b.ev.ts);
    const latest = fresh[fresh.length - 1].ev;
    const who = await usernameFor(latest.actor, latest.network);
    const payload =
      fresh.length === 1
        ? {
            title: titleFor(latest.kind, who),
            body: trimBody(latest.text) || 'Open TabbyCats to view',
            tag: latest.hash ? `tabbycats-c:${latest.hash}` : `tabbycats-${latest.ts}`,
            url: latest.url || '/',
            badgeCount: 1,
          }
        : {
            title: 'TabbyCats',
            body: `${fresh.length} new notifications (latest from ${who})`,
            tag: 'tabbycats-alerts',
            url: '/',
            badgeCount: fresh.length,
          };
    try {
      const res = await sendWebPush(env, sub, payload);
      if (res.ok) {
        sent++;
        for (const f of fresh) sentMap[f.fullKey] = now;
        dirtySent = true;
      } else if (res.gone) {
        delete subs[id];
        dirtySubs = true;
      }
    } catch (e) {
      console.log('push send error', String(e));
    }
  }

  if (dirtySent) {
    const entries = Object.entries(sentMap).slice(-400);
    await env.FEEDS.put(SENT_KEY, JSON.stringify(Object.fromEntries(entries)), { expirationTtl: 1800 }).catch(() => {});
  }
  if (dirtySubs) await writeSubs(env, subs).catch(() => {});
  return { checked: subEntries.length, sent };
}

// ---- Instant push when a treat is sent (called from worker/tips.js) ----
function formatTreatAmount(treat) {
  if (treat.decimals === null || treat.decimals === undefined) return 'a treat';
  try {
    const v = BigInt(treat.units);
    const base = 10n ** BigInt(treat.decimals);
    const whole = v / base;
    const frac = (v % base).toString().padStart(treat.decimals, '0').replace(/0+$/, '').slice(0, 6);
    const num = `${whole.toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
    return `+${num}${treat.symbol ? ` ${treat.symbol}` : ''}`;
  } catch {
    return 'a treat';
  }
}

export async function pushTreats(env, fids, treat) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !fids?.length) return;
  const subs = await readSubs(env);
  const senderFid = Number(treat?.from?.fid);
  const hasSenderFid = Number.isSafeInteger(senderFid) && senderFid > 0;
  const targets = Object.entries(subs).filter(
    ([, s]) => s.fids?.some((f) => fids.includes(f)) && !(hasSenderFid && Array.isArray(s.muted) && s.muted.includes(senderFid)),
  );
  if (!targets.length) return;

  const who = treat.from?.username ? `@${treat.from.username}` : treat.from?.name ?? 'Someone';
  const amt = formatTreatAmount(treat);
  const body = treat.note ? `${amt} · "${treat.note}"` : amt;
  let dirty = false;
  await Promise.all(
    targets.map(async ([id, sub]) => {
      try {
        const res = await sendWebPush(env, sub, {
          title: `🐟 ${who} sent you a treat`,
          body: trimBody(body),
          tag: `tabbycats-t:${treat.hash || treat.ts}`,
          url: '/',
          badgeCount: 1,
        });
        if (res.gone) {
          delete subs[id];
          dirty = true;
        }
      } catch {
        /* never fail a tip */
      }
    }),
  );
  if (dirty) await writeSubs(env, subs).catch(() => {});
}
