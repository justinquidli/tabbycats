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

export async function castPreview(hash) {
  const req = new Request(`https://casts.tabbycats.party/v2/${hash}`);
  const hit = await caches.default.match(req);
  if (hit) return hit.json();
  let info = null;
  try {
    const r = await fetch(`https://haatz.quilibrium.com/v2/farcaster/cast?identifier=0x${hash}&type=hash`, { signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const c = (await r.json())?.cast;
      if (c) {
        const a = c.author ?? {};
        const image = (c.embeds ?? []).map((e) => e?.url).find((u) => typeof u === 'string' && /^https:\/\//.test(u) && (/\.(png|jpe?g|gif|webp)(\?|#|$)/i.test(u) || u.includes('imagedelivery.net')));
        info = {
          name: String(a.display_name || a.username || 'Someone').slice(0, 60),
          username: typeof a.username === 'string' && !a.username.startsWith('fid:') ? a.username.slice(0, 40) : '',
          text: withMentions(c).replace(/\s+/g, ' ').trim().slice(0, 240),
          image: image ? image.split('#')[0] : '',
        };
      }
    }
  } catch {
    /* the plain app preview */
  }
  await caches.default.put(req, new Response(JSON.stringify(info), { headers: { 'cache-control': `public, max-age=${info ? 3600 : 300}` } }));
  return info;
}

