// Tips with Quidli Connect. Each tipper brings their own Connect API key (with Smart Send on),
// so tips go from *their* Connect wallet with no signing step. Connect doesn't accept calls
// from other websites, so the page sends the key here with each request and this forwards it.
// The key is never stored or logged. Only daily totals are kept, to see whether tipping gets used.
const CONNECT = 'https://api.connect.quid.li';
const BASE = 8453;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const HYPERSNAP_NODES = ['https://haatz.quilibrium.com', 'https://hypersnap.rainonmeproductions.com'];
const NATIVE_FIDS = 2 ** 32; // fids from here up were made on Hypersnap: Connect can't look them up
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_USD = 100;

const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

const keyFrom = (request) => {
  const k = (request.headers.get('x-connect-key') ?? '').trim();
  return k && k.length <= 300 && /^[\x21-\x7e]+$/.test(k) ? k : '';
};

const connect = (path, key, init = {}) =>
  fetch(CONNECT + path, {
    ...init,
    headers: { 'x-api-key': key, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
    signal: AbortSignal.timeout(init.timeout ?? 15000),
  });

const errorText = async (res) => {
  try {
    const d = await res.json();
    return String(Array.isArray(d.message) ? d.message[0] : d.message ?? d.error ?? '').slice(0, 200);
  } catch {
    return '';
  }
};

async function bump(env, field, by = 1) {
  const key = `tipstats:${new Date().toISOString().slice(0, 10)}`;
  const s = JSON.parse((await env.FEEDS.get(key)) ?? '{}');
  s[field] = Math.round(((s[field] ?? 0) + by) * 100) / 100;
  await env.FEEDS.put(key, JSON.stringify(s), { expirationTtl: 400 * 86400 });
}

// Who this key belongs to, and what's in their Connect wallet on Base
export async function tipStatus(request) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Paste your Connect API key.' }, 400);
  const [me, bal] = await Promise.all([connect('/account/me', key), connect(`/drop/balance?chainId=${BASE}`, key)]);
  if (me.status === 401 || me.status === 403 || me.status === 404)
    return reply({ error: "That key didn't work. Copy it again from connect.quid.li (API access)." }, 401);
  if (!me.ok) return reply({ error: "Couldn't reach Quidli Connect. Try again in a moment." }, 502);
  const { profile, accounts = [] } = await me.json();
  let usdc = null;
  let eth = null;
  if (bal.ok) {
    const assets = (await bal.json()).assets ?? [];
    const token = assets.find((a) => a.tokenContract?.toLowerCase() === USDC.toLowerCase());
    const native = assets.find((a) => a.type === 'native');
    usdc = token ? Number(token.balanceInWei) / 1e6 : 0;
    eth = native ? Number(native.balanceInWei) / 1e18 : 0;
  }
  return reply({
    username: profile?.username ?? null,
    pfp: profile?.pfpUrl ?? null,
    farcaster: accounts.filter((a) => a.platform === 'farcaster').map((a) => ({ fid: Number(a.socialId), username: a.username })),
    usdc,
    eth,
  });
}

// Where a tip to a Hypersnap-made account goes: the wallet that owns it
async function hypersnapOwner(fid) {
  for (const node of HYPERSNAP_NODES) {
    try {
      const r = await fetch(`${node}/v1/nativeAccount?fid=${fid}`, { signal: AbortSignal.timeout(6000) });
      if (r.ok) return (await r.json()).custodyAddress ?? null;
    } catch {
      /* try the other node */
    }
  }
  return null;
}

export async function sendTip(request, env, ctx) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Set up tipping first.' }, 400);
  let body;
  try {
    body = await request.json();
  } catch {
    return reply({ error: 'Bad request' }, 400);
  }
  const fid = Number(body?.fid);
  const usd = Number(body?.usd);
  if (!Number.isSafeInteger(fid) || fid <= 0) return reply({ error: 'Bad recipient' }, 400);
  if (!(usd >= 0.01 && usd <= MAX_USD)) return reply({ error: `Tips can be $0.01 to $${MAX_USD}.` }, 400);
  if (!UUID.test(String(body?.id ?? ''))) return reply({ error: 'Bad request' }, 400);

  let recipient = { type: 'farcaster', id: String(fid) };
  if (fid >= NATIVE_FIDS) {
    const owner = await hypersnapOwner(fid);
    if (!owner) return reply({ error: "Couldn't find this account's wallet on Hypersnap. Try again in a moment." }, 502);
    recipient = { type: 'wallet', id: owner };
  }

  const res = await connect('/drop', key, {
    method: 'POST',
    timeout: 60000,
    body: JSON.stringify({
      idempotencyKey: body.id,
      chainId: BASE,
      tokenContract: USDC,
      amountInWeiPerRecipient: String(Math.round(usd * 1e6)),
      recipients: [recipient],
    }),
  });
  if (res.status === 202) return reply({ pending: true }); // still resolving the recipient: the page retries with the same id
  if (res.ok) {
    const d = await res.json();
    ctx.waitUntil(Promise.all([bump(env, 'sends'), bump(env, 'usd', usd)]).catch(() => {}));
    return reply({ hash: d.transferHash ?? null });
  }
  const why = await errorText(res);
  console.log('tip failed', res.status, why); // never the key
  if (/smart send is disabled/i.test(why)) return reply({ error: 'smart-send-off' }, 400);
  if (res.status === 401 || res.status === 403) return reply({ error: 'Your Connect key stopped working. Set up tipping again.' }, 401);
  if (/insufficient|balance|funds/i.test(why)) return reply({ error: 'Not enough USDC (or ETH for fees) in your Connect wallet on Base.' }, 400);
  return reply({ error: why || "The tip didn't go through. Try again." }, 502);
}

// Someone opened the tip window (to see whether tipping is wanted at all)
export async function noteTipOpen(env) {
  await bump(env, 'opens').catch(() => {});
  return new Response(null, { status: 204 });
}
