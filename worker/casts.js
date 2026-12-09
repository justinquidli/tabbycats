import { nodeFetch } from './nodes.js';
// A cast's preview (who, what they said, its first picture), looked up by hash on the Hypersnap
// node (casts from both networks are there) and cached an hour. Used for /c/<hash> link previews
// and for link cards of those links.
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

export async function castPreview(hash) {
  const req = new Request(`https://casts.tabbycats.party/v4/${hash}`);
  const hit = await caches.default.match(req);
  if (hit) return hit.json();
  let info = null;
  try {
    const r = await nodeFetch(`https://haatz.quilibrium.com/v2/farcaster/cast?identifier=0x${hash}&type=hash`, {}, 5000);
    if (r.ok) {
      const c = (await r.json())?.cast;
      if (c) {
        const a = c.author ?? {};
        const urls = (c.embeds ?? []).map((e) => e?.url).filter((u) => typeof u === 'string' && /^https:\/\//.test(u));
        const image = urls.find((u) => /\.(png|jpe?g|gif|webp)(\?|#|$)/i.test(u) || u.includes('imagedelivery.net')) ?? (await servedAsImage(urls.slice(0, 2)));
        info = {
          name: String(a.display_name || a.username || 'Someone').slice(0, 60),
          username: typeof a.username === 'string' && !a.username.startsWith('fid:') ? a.username.slice(0, 40) : '',
          text: plainText(withMentions(c)).slice(0, 240),
          image: image ? image.split('#')[0] : '',
          pfp: typeof a.pfp_url === 'string' && /^https:\/\//.test(a.pfp_url) ? a.pfp_url.slice(0, 500) : '',
        };
      }
    }
  } catch {
    /* the plain app preview */
  }
  await caches.default.put(req, new Response(JSON.stringify(info), { headers: { 'cache-control': `public, max-age=${info ? 3600 : 300}` } }));
  return info;
}

