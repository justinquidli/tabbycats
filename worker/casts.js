import { FARCASTER_NODES, HYPERSNAP_NODES, nodeFetch } from './nodes.js';
// A cast's preview (who, what they said, its first picture), looked up by hash on the Hypersnap
// node and cached an hour. Used for /c/<fid>/<hash> (and older /c/<hash>) link previews and for link
// cards of those links. Hypersnap lacks casts signed with Farcaster keys added after the split (about
// 1 in 9 of TabbyCats casters' casts, Dec 2026), and Farcaster's nodes can't find a cast by hash alone:
// so links carry the author's fid, and with it a cast Hypersnap lacks is read from Farcaster.
// The API keeps @mentions out of the text, with the byte positions where each goes: put them back
function withMentions(c) {
  const bytes = new TextEncoder().encode(String(c.text ?? ''));
  const names = c.mentioned_profiles ?? [];
  const spots = (c.mentioned_profiles_ranges ?? []).map((r, i) => ({ at: Number(r?.start), name: names[i]?.username })).filter((m) => Number.isInteger(m.at) && m.name && !String(m.name).startsWith('fid:')).sort((a, b) => a.at - b.at);
  const dec = new TextDecoder();
  let out = '';
  let from = 0;
  for (const m of spots) {
    out += dec.decode(bytes.slice(from, m.at)) + '@' + m.name;
    from = m.at;
  }
  return out + dec.decode(bytes.slice(from));
}

// A picture link with no file extension (an IPFS upload, say): ask the server what it is
async function servedAsImage(urls) {
  for (const u of urls) {
    try {
      const r = await fetch(u, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(2000) });
      if (r.ok && /^image\/(png|jpeg|gif|webp)/i.test(r.headers.get('content-type') ?? '')) return u;
    } catch {
      /* not a picture we can vouch for */
    }
  }
  return undefined;
}

// A cast's text as it reads, for link previews: markdown marks, [label](url) links and [$n] embed slots
// (Farcaster Articles and some apps write these) become plain words
const plainText = (s) =>
  s
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/^\s*```.*$/gm, '')
    .replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/\[\$\d{1,2}\]/g, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|\s)\*(\S[^*\n]*?\S|\S)\*(?=\s|[.,!?;:]|$)/g, '$1$2')
    .replace(/\\$/gm, '')
    .replace(/\s+/g, ' ')
    .trim();

// A cast in the Hypersnap API's shape (author, text, embeds, mention ranges) → the preview
async function toInfo(c) {
  const a = c.author ?? {};
  const urls = (c.embeds ?? []).map((e) => e?.url).filter((u) => typeof u === 'string' && /^https:\/\//.test(u));
  const image = urls.find((u) => /\.(png|jpe?g|gif|webp)(\?|#|$)/i.test(u) || u.includes('imagedelivery.net')) ?? (await servedAsImage(urls.slice(0, 2)));
  return {
    name: String(a.display_name || a.username || 'Someone').slice(0, 60),
    username: typeof a.username === 'string' && !a.username.startsWith('fid:') ? a.username.slice(0, 40) : '',
    text: plainText(withMentions(c)).slice(0, 240),
    image: image ? image.split('#')[0] : '',
    pfp: typeof a.pfp_url === 'string' && /^https:\/\//.test(a.pfp_url) ? a.pfp_url.slice(0, 500) : '',
  };
}

const NATIVE = 2 ** 32;
const realHandle = (u) => typeof u?.username === 'string' && !!u.username && !u.username.startsWith('fid:');
const fcFid = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 && n < NATIVE ? n : null;
};

// Pick a handle from username proofs (preferring the fname, else the newest proof)
function proofHandle(proofs) {
  if (!Array.isArray(proofs) || !proofs.length) return undefined;
  const best = [...proofs].sort((a, b) => Number(b?.type === 'USERNAME_TYPE_FNAME') - Number(a?.type === 'USERNAME_TYPE_FNAME') || (Number(b?.timestamp) || 0) - (Number(a?.timestamp) || 0))[0];
  return typeof best?.name === 'string' && best.name ? best.name : undefined;
}

// An account's name, username and picture from a Farcaster node (with username proof fallback if Farcaster fails)
export async function farcasterUser(fid) {
  const r = await nodeFetch(`${FARCASTER_NODES[0]}/v1/userDataByFid?fid=${fid}`, {}, 4000).catch(() => null);
  const d = r?.ok ? await r.json().catch(() => null) : null;
  const get = (t) => d?.messages?.find((m) => m.data?.userDataBody?.type === t)?.data.userDataBody.value;
  let username = get('USER_DATA_TYPE_USERNAME');
  if (!r?.ok && !username) {
    const pr = await nodeFetch(`${HYPERSNAP_NODES[0]}/v1/userNameProofsByFid?fid=${fid}`, {}, 3000).catch(() => null);
    const pd = pr?.ok ? await pr.json().catch(() => null) : null;
    username = proofHandle(pd?.proofs);
  }
  return { display_name: get('USER_DATA_TYPE_DISPLAY'), username, pfp_url: get('USER_DATA_TYPE_PFP') };
}

// Hypersnap lacks USER_DATA_ADD for post-split Farcaster accounts (returning "fid:<n>" and empty
// display/pfp). Fill those author and mentioned profiles from Farcaster so link previews keep every @handle.
async function fillMissingProfiles(c) {
  const missing = new Set();
  const aFid = c.author && !realHandle(c.author) ? fcFid(c.author.fid) : null;
  if (aFid) missing.add(aFid);
  const mentions = Array.isArray(c.mentioned_profiles) ? c.mentioned_profiles : [];
  for (const p of mentions.slice(0, 10)) {
    const f = !realHandle(p) ? fcFid(p?.fid) : null;
    if (f) missing.add(f);
  }
  if (!missing.size) return c;
  const filled = new Map(await Promise.all([...missing].map(async (f) => [f, await farcasterUser(f)])));
  const fa = aFid ? filled.get(aFid) : null;
  const author = fa
    ? { ...c.author, display_name: c.author.display_name || fa.display_name, username: fa.username || c.author.username, pfp_url: c.author.pfp_url || fa.pfp_url }
    : c.author;
  const mentioned_profiles = mentions.map((p) => {
    const f = !realHandle(p) ? filled.get(fcFid(p?.fid)) : null;
    return f?.username ? { ...p, username: f.username, display_name: p.display_name || f.display_name } : p;
  });
  return { ...c, author, mentioned_profiles };
}

// The same cast read from Farcaster's nodes (needs the author's fid), in the Hypersnap API's shape
async function fromFarcaster(fid, hash) {
  const r = await nodeFetch(`${FARCASTER_NODES[0]}/v1/castById?fid=${fid}&hash=0x${hash}`, {}, 5000);
  if (!r.ok) return null;
  const b = (await r.json())?.data?.castAddBody;
  if (!b) return null;
  const mentions = (b.mentions ?? []).slice(0, 8);
  const [author, ...named] = await Promise.all([farcasterUser(fid), ...mentions.map((m) => farcasterUser(m))]);
  return {
    author,
    text: b.text ?? '',
    embeds: b.embeds ?? [],
    mentioned_profiles: named.map((p) => ({ username: p.username })),
    mentioned_profiles_ranges: mentions.map((_, i) => ({ start: b.mentionsPositions?.[i] })),
  };
}

/** fid: the author, when the link carries it (lets a cast Hypersnap lacks be read from Farcaster) */
export async function castPreview(hash, fid) {
  const req = new Request(`https://casts.tabbycats.party/v6/${fid ? `${fid}/` : ''}${hash}`); // v6: fill post-split Farcaster handles
  const hit = await caches.default.match(req);
  if (hit) return hit.json();
  let info = null;
  try {
    const r = await nodeFetch(`https://haatz.quilibrium.com/v2/farcaster/cast?identifier=0x${hash}&type=hash`, {}, 5000);
    const c = r.ok ? (await r.json())?.cast : null;
    if (c) info = await toInfo(await fillMissingProfiles(c));
  } catch {
    /* try Farcaster */
  }
  if (!info && fid && fid < 2 ** 32) {
    try {
      const c = await fromFarcaster(fid, hash);
      if (c) info = await toInfo(c);
    } catch {
      /* the plain app preview */
    }
  }
  await caches.default.put(req, new Response(JSON.stringify(info), { headers: { 'cache-control': `public, max-age=${info ? 3600 : 300}` } }));
  return info;
}
