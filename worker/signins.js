// Counts Hypersnap sign-ins. They leave no record that names TabbyCats (unlike Farcaster's,
// which are onchain), so after one succeeds the page tells us the fid. We keep only the fid
// and dates (plus the public posting key, to count what it signs): no IP, no browser details.
// List them with: wrangler kv key list --binding FEEDS --prefix hs: --remote
const HYPERSNAP_NODES = ['https://haatz.quilibrium.com', 'https://hypersnap.rainonmeproductions.com'];
const HEX_KEY = /^0x[0-9a-f]{64}$/;

// Only count it if the node really has that posting key for that fid, so the tally can't be padded.
async function keyExists(fid, signer) {
  for (const node of HYPERSNAP_NODES) {
    try {
      const r = await fetch(`${node}/v1/signer?fid=${fid}&signer=${signer}`);
      if (r.ok) return true;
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
  if (!(await keyExists(fid, signer))) return new Response(null, { status: 404 });

  const today = new Date().toISOString().slice(0, 10);
  const key = `hs:${fid}`;
  const prev = JSON.parse((await env.FEEDS.get(key)) ?? 'null');
  // keys: the public posting keys TabbyCats made for this account, so activity signed with them can
  // be counted (like Farcaster's, whose keys name the app onchain). Public, nothing secret.
  const keys = [...new Set([...(prev?.keys ?? []), signer])].slice(-5);
  await env.FEEDS.put(key, JSON.stringify({ first: prev?.first ?? today, last: today, times: (prev?.times ?? 0) + 1, keys }));
  return new Response(null, { status: 204 });
}
