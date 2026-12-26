// Tips with Quidli Connect. Each tipper brings their own Connect API key (with Payments on),
// so tips go from *their* Connect wallet with no signing step. Connect doesn't accept calls
// from other websites, so the page sends the key here with each request and this forwards it.
// The key is never stored or logged. Only daily totals are kept, to see whether tipping gets used.
import { ed25519 } from '@noble/curves/ed25519.js';
import { spendWrites } from './budget.js';
import { nodeFetch } from './nodes.js';
import { pushTreats } from './push.js';

const CONNECT = 'https://api.connect.quid.li';
const BASE = 8453;
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'; // shown in the setup check
const HYPERSNAP_NODES = ['https://haatz.quilibrium.com', 'https://hypersnap.rainonmeproductions.com'];
const NATIVE_FIDS = 2 ** 32; // fids from here up were made on Hypersnap: Connect can't look them up
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_USD = 100;

// Chains Connect can send on. Gas is covered on Base only; elsewhere the tipper pays fees in the
// chain's own coin. `dex` is DexScreener's name for the chain (prices, and spotting real tokens).
const CHAINS = {
  8453: { name: 'Base', dex: 'base', native: 'ETH' }, // Payments pays gas from the sender's own wallet, Base included
  1: { name: 'Ethereum', dex: 'ethereum', native: 'ETH' },
  10: { name: 'OP Mainnet', dex: 'optimism', native: 'ETH' },
  42161: { name: 'Arbitrum', dex: 'arbitrum', native: 'ETH' },
  137: { name: 'Polygon', dex: 'polygon', native: 'POL' },
  43114: { name: 'Avalanche', dex: 'avalanche', native: 'AVAX' },
  480: { name: 'World Chain', dex: 'worldchain', native: 'ETH' },
  42220: { name: 'Celo', dex: 'celo', native: 'CELO' },
  143: { name: 'Monad', dex: 'monad', native: 'MON' },
  5042: { name: 'Arc', dex: null, native: 'USDC' },
  4663: { name: 'Robinhood Chain', dex: null, native: 'ETH' },
  1399811149: { name: 'Solana', dex: 'solana', native: 'SOL' },
};
const SOLANA = 1399811149;
// Each chain's own coin is priced by its wrapped version somewhere liquid
const NATIVE_PRICE = {
  ETH: ['base', '0x4200000000000000000000000000000000000006'],
  POL: ['polygon', '0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270'],
  AVAX: ['avalanche', '0xB31f66AA3C1e785363F0875A1B74E27b85FD66c7'],
  CELO: ['celo', '0x471EcE3750Da237f93B8E339c536989b8978a438'],
  MON: ['monad', '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A'],
  SOL: ['solana', 'So11111111111111111111111111111111111111112'],
};
const MIN_LIQUIDITY = 25000; // tokens with less real trading than this are hidden (airdropped spam, mostly)
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const norm = (chain, a) => (chain === 'solana' ? a : a.toLowerCase());

// DexScreener replies, cached a minute in Cloudflare's cache (only good replies, so a hiccup
// or a rate limit isn't remembered)
async function dexFetch(url) {
  const cacheKey = new Request(url);
  const hit = await caches.default.match(cacheKey);
  if (hit) return hit.json();
  const r = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'TabbyCats (+https://tabbycats.party)' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) {
    console.log('dexscreener refused', r.status, url.split('/').slice(-2, -1)[0]);
    throw new Error(`DexScreener answered ${r.status}`);
  }
  const pairs = await r.json();
  if (Array.isArray(pairs)) await caches.default.put(cacheKey, new Response(JSON.stringify(pairs), { headers: { 'cache-control': 'max-age=60' } }));
  return Array.isArray(pairs) ? pairs : [];
}

// USD prices (and liquidity) from DexScreener, best pair per token
async function dexPrices(chain, addresses) {
  const out = {};
  let failed = false;
  for (let i = 0; i < addresses.length; i += 30) {
    const batch = addresses.slice(i, i + 30);
    try {
      const pairs = await dexFetch(`https://api.dexscreener.com/tokens/v1/${chain}/${batch.join(',')}`);
      for (const p of pairs) {
        const a = norm(chain, p.baseToken?.address ?? '');
        const liq = p.liquidity?.usd ?? 0;
        const price = Number(p.priceUsd);
        if (a && price > 0 && (!out[a] || liq > out[a].liq)) out[a] = { price, liq };
      }
    } catch (e) {
      failed = true; // DexScreener down or refusing: don't treat its silence as "spam"
      console.log('dexscreener failed', String(e));
    }
  }
  Object.defineProperty(out, 'failed', { value: failed });
  return out;
}

// Official USDC on each chain: always known, always $1, whatever DexScreener says
const USDC_BY_CHAIN = {
  8453: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  1: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
  10: '0x0b2c639c533813f4aa9d7837caf62653d097ff85',
  42161: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
  137: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
  43114: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e',
  480: '0x79a02482a880bce3f13e09da970dc34db4cd24d1',
  42220: '0xceba9300f2b948710d2653dd7b07f33a8b32118c',
};

async function nativePrice(symbol) {
  if (symbol === 'USDC') return 1;
  const ref = NATIVE_PRICE[symbol];
  if (!ref) return null;
  return (await dexPrices(ref[0], [ref[1]]))[norm(ref[0], ref[1])]?.price ?? null;
}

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

// Daily totals, one KV write per tip sent. (KV's free plan allows 1,000 writes a day across the
// whole site, so pop-up opens aren't stored: they're only logged.)
async function noteSend(env, usd, request) {
  if (!(await spendWrites(request))) return; // stats only: skip when today's writes are tight
  const key = `tipstats:${new Date().toISOString().slice(0, 10)}`;
  const s = JSON.parse((await env.FEEDS.get(key)) ?? '{}');
  s.sends = (s.sends ?? 0) + 1;
  s.usd = Math.round(((s.usd ?? 0) + usd) * 100) / 100;
  await env.FEEDS.put(key, JSON.stringify(s), { expirationTtl: 400 * 86400 });
}

// Who this key belongs to, and what's in their Connect wallet on Base
export async function tipStatus(request) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Paste your Connect API key.' }, 400);
  const [me, bal] = await Promise.all([connect('/account/me', key), connect(`/drop/balance?chainId=${BASE}`, key)]);
  if (me.status === 401 || me.status === 403 || me.status === 404)
    return reply({ error: "That key didn't work. Copy it again from connect.quidli.xyz (API access)." }, 401);
  if (!me.ok) return reply({ error: "Couldn't reach Quidli Connect. Try again in a moment." }, 502);
  const { profile, accounts } = await me.json();
  let usdc = null;
  let wallet = null;
  if (bal.ok) {
    const data = await bal.json();
    wallet = data.walletAddress ?? null;
    const assets = data.assets ?? [];
    const token = assets.find((a) => a.tokenContract?.toLowerCase() === USDC.toLowerCase());
    usdc = token ? Number(token.balanceInWei) / 1e6 : 0;
  }
  return reply({
    username: profile?.username ?? null,
    pfp: profile?.pfpUrl ?? null,
    farcaster: (accounts ?? []).filter((a) => a.platform === 'farcaster').map((a) => ({ fid: Number(a.socialId), username: a.username })),
    usdc,
    wallet,
  });
}

// What you can tip with on a chain: its own coin plus real tokens you hold, with dollar values
// One chain's holdings: its own coin plus real tokens (enough trading to have a price), in dollars
async function chainAssets(key, chainId) {
  const chain = CHAINS[chainId];
  const res = await connect(`/drop/balance?chainId=${chainId}`, key);
  if (res.status === 401 || res.status === 403) throw Object.assign(new Error('Your Connect key stopped working. Set up treats again.'), { status: 401 });
  if (!res.ok) throw Object.assign(new Error((await errorText(res)) || `Couldn't load your ${chain.name} balance.`), { status: 502 });
  const data = await res.json();
  const assets = data.assets ?? [];
  const native = assets.find((a) => a.type === 'native');
  const tokens = assets.filter((a) => a.type !== 'native' && a.tokenContract && Number(a.balanceInWei) > 0);
  const [nPrice, prices] = await Promise.all([
    nativePrice(chain.native),
    chain.dex ? dexPrices(chain.dex, tokens.map((t) => t.tokenContract)) : Promise.resolve({}),
  ]);
  const amount = (a) => Number(a.balanceInWei) / 10 ** a.decimals;
  const list = [];
  const nativeAmount = native ? amount(native) : 0;
  list.push({ symbol: chain.native, name: chain.native, contract: null, decimals: native?.decimals ?? (chainId === SOLANA ? 9 : 18), amount: nativeAmount, price: nPrice });
  const unpriced = []; // tokens DexScreener couldn't be asked about: the page prices them itself
  for (const t of tokens) {
    if (USDC_BY_CHAIN[chainId] && String(t.tokenContract).toLowerCase() === USDC_BY_CHAIN[chainId]) {
      list.push({ symbol: 'USDC', name: t.name ?? 'USD Coin', contract: t.tokenContract, decimals: t.decimals, amount: amount(t), price: 1 });
      continue;
    }
    const p = prices[norm(chain.dex, t.tokenContract)];
    if (!p && prices.failed) {
      unpriced.push({ symbol: t.symbol, name: t.name, contract: t.tokenContract, decimals: t.decimals, amount: amount(t) });
      continue;
    }
    if (!p || p.liq < MIN_LIQUIDITY) continue; // unpriced or thinly traded: most likely airdropped spam
    // Dollar stablecoins count as exactly $1, so a "$0.25" tip sends 0.25, not 0.249988
    const stable = /^(USDC|USDT|USD₮|DAI|USDS|PYUSD|USDBC)$/i.test(t.symbol ?? '') && Math.abs(p.price - 1) < 0.02;
    list.push({ symbol: t.symbol, name: t.name, contract: t.tokenContract, decimals: t.decimals, amount: amount(t), price: stable ? 1 : p.price });
  }
  list.sort((x, y) => (y.price ?? 0) * y.amount - (x.price ?? 0) * x.amount);
  // wallet: where tips are sent from, so where to add funds
  return { chain: { id: chainId, ...chain }, wallet: data.walletAddress ?? null, nativeAmount, assets: list, ...(unpriced.length ? { unpriced } : {}) };
}

export async function tipBalance(request) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Set up treats first.' }, 400);
  const chainId = Number((await request.json().catch(() => ({})))?.chainId);
  if (!CHAINS[chainId]) return reply({ error: 'Unsupported chain' }, 400);
  try {
    return reply(await chainAssets(key, chainId));
  } catch (e) {
    return reply({ error: e.message }, e.status ?? 502);
  }
}

// Everything in your Connect wallet across chains (EVM chains share one address; Solana has its
// own), for the hover card on the wallet address. A few chains at a time, to be gentle on Connect.
export async function tipPortfolio(request) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Set up treats first.' }, 400);
  const solana = (await request.json().catch(() => ({})))?.family === 'solana';
  const ids = Object.keys(CHAINS).map(Number).filter((id) => (id === SOLANA) === solana);
  const results = [];
  for (let i = 0; i < ids.length; i += 4) {
    results.push(...(await Promise.all(ids.slice(i, i + 4).map((id) => chainAssets(key, id).catch(() => new Promise((r) => setTimeout(r, 600)).then(() => chainAssets(key, id)).catch(() => null)))))); // one retry
  }
  const chains = results
    .filter(Boolean)
    .map((r) => ({
      id: r.chain.id,
      name: r.chain.name,
      assets: r.assets
        .filter((a) => a.amount > 0)
        .map((a) => ({ symbol: a.symbol, amount: a.amount, usd: a.price ? a.amount * a.price : null }))
        .filter((a) => a.usd === null || a.usd >= 0.01),
    }))
    .filter((c) => c.assets.length)
    .sort((x, y) => y.assets.reduce((u, a) => u + (a.usd ?? 0), 0) - x.assets.reduce((u, a) => u + (a.usd ?? 0), 0));
  const total = chains.reduce((t, c) => t + c.assets.reduce((u, a) => u + (a.usd ?? 0), 0), 0);
  const failed = ids.filter((id, i) => !results[i]).map((id) => CHAINS[id].name);
  return reply({ total, chains, failed });
}

// ── Accounts made on Hypersnap receive tips at a Connect wallet they register here ──
// Connect can't look up Hypersnap accounts, and the wallet that owns one is often a recovery
// phrase on paper. So such accounts opt in: they prove they own the account (a signature from
// their TabbyCats posting key, checked against the Hypersnap node) and connect their own Connect
// key (which tells us their Connect wallet). One KV write per person.
// Signed for this account, this moment and this Connect key (by a short fingerprint of it), so a
// copied signature can't point the account's tips at someone else's Connect wallet
const RECEIVE_MESSAGE = (fid, at, keyTag) => `TabbyCats: send tips for Hypersnap account ${fid} to my Connect wallet (${at}, key ${keyTag})`;
const keyFingerprint = async (key) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');

export async function receiveTips(request, env) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Connect Quidli first.' }, 400);
  const body = await request.json().catch(() => null);
  const fid = Number(body?.fid);
  const signer = String(body?.signer ?? '').toLowerCase();
  const at = String(body?.at ?? '');
  const sig = String(body?.signature ?? '');
  if (!Number.isSafeInteger(fid) || fid < NATIVE_FIDS) return reply({ error: 'Only accounts made on Hypersnap need this.' }, 400);
  if (!/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig)) return reply({ error: 'Bad request' }, 400);
  if (!(Math.abs(Date.now() - Date.parse(at)) < 10 * 60 * 1000)) return reply({ error: 'That took too long. Try again.' }, 400);
  // The signature must come from a posting key that's active for this account on Hypersnap
  const hex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((b) => parseInt(b, 16)));
  if (!ed25519.verify(hex(sig), new TextEncoder().encode(RECEIVE_MESSAGE(fid, at, await keyFingerprint(key))), hex(signer), { zip215: false })) return reply({ error: "That signature didn't check out." }, 400);
  let active = false;
  for (const node of HYPERSNAP_NODES) {
    try {
      const r = await fetch(`${node}/v1/signer?fid=${fid}&signer=${signer}`, { signal: AbortSignal.timeout(6000) });
      if (r.ok) active = true;
      if (r.ok || r.status < 500) break;
    } catch {
      /* try the other node */
    }
  }
  if (!active) return reply({ error: "Couldn't confirm you own this Hypersnap account. Sign in again with your recovery phrase." }, 400);
  // Their Connect wallet (where Connect would send their tips by default)
  const me = await connect('/account/me', key);
  if (!me.ok) return reply({ error: "Your Connect key didn't work. Copy it again from connect.quidli.xyz." }, 401);
  const wallet = (await me.json())?.profile?.defaultEthWalletAddress;
  if (!EVM_ADDRESS.test(String(wallet ?? ''))) return reply({ error: "Your Connect account has no wallet yet. Open connect.quidli.xyz once, then try again." }, 400);
  if (!(await spendWrites(request))) return reply({ error: "TabbyCats has hit today's limit for this. Try again tomorrow." }, 429);
  await env.FEEDS.put(`tipto:${fid}`, JSON.stringify({ wallet, at: new Date().toISOString() }));
  return reply({ wallet });
}

// Which of these accounts can receive tips? (Farcaster accounts always can, through Connect)
export async function tipRecipients(request, env) {
  const fids = [...new Set(((await request.json().catch(() => null))?.fids ?? []).map(Number))].filter((f) => Number.isSafeInteger(f) && f > 0).slice(0, 100);
  const ready = await Promise.all(fids.map(async (f) => (f < NATIVE_FIDS ? f : (await env.FEEDS.get(`tipto:${f}`)) ? f : null)));
  return reply({ ready: ready.filter((f) => f !== null) });
}

// Where tips to a Farcaster account land, per Connect (the wallet they chose there, or the one
// Connect keeps for them). Asked with the user's own key, about their own account.
export async function tipDestination(request) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Connect Quidli first.' }, 400);
  const fid = Number((await request.json().catch(() => null))?.fid);
  if (!Number.isSafeInteger(fid) || fid <= 0 || fid >= NATIVE_FIDS) return reply({ error: 'Bad request' }, 400);
  const res = await connect('/lookup', key, { method: 'POST', body: JSON.stringify({ recipients: [{ type: 'farcaster', id: String(fid) }] }) });
  if (!res.ok) return reply({ error: (await errorText(res)) || "Couldn't ask Connect right now." }, 502);
  const d = await res.json();
  return reply({ wallet: d.results?.[0]?.ethWalletAddress ?? null, pending: d.status === 'processing' });
}

export async function registeredWallet(env, fid) {
  const rec = JSON.parse((await env.FEEDS.get(`tipto:${fid}`)) ?? 'null');
  return rec?.wallet ?? null;
}

export async function sendTip(request, env, ctx) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Set up treats first.' }, 400);
  let body;
  try {
    body = await request.json();
  } catch {
    return reply({ error: 'Bad request' }, 400);
  }
  // One person (fid) or several in one payment (fids, up to 10: "thank everyone who replied")
  const fids = [...new Set((Array.isArray(body?.fids) ? body.fids : [body?.fid]).map(Number))];
  const usd = Number(body?.usd); // per person
  const chainId = Number(body?.chainId ?? BASE);
  const chain = CHAINS[chainId];
  const token = body?.token ?? null; // null = the chain's own coin
  const units = String(body?.amount ?? '');
  if (!chain) return reply({ error: 'Unsupported chain' }, 400);
  if (token !== null && !(chainId === SOLANA ? SOL_ADDRESS : EVM_ADDRESS).test(String(token))) return reply({ error: 'Bad token' }, 400);
  if (!/^[1-9]\d{0,77}$/.test(units)) return reply({ error: 'Bad amount' }, 400);
  if (!fids.length || fids.length > 10 || !fids.every((f) => Number.isSafeInteger(f) && f > 0)) return reply({ error: 'Bad recipient' }, 400);
  // Connect can't mix accounts and plain wallets in one payment: the page sends Hypersnap-made accounts separately
  const native = fids[0] >= NATIVE_FIDS;
  if (fids.some((f) => f >= NATIVE_FIDS !== native)) return reply({ error: 'Bad recipient' }, 400);
  if (!(usd >= 0.01 && usd <= MAX_USD)) return reply({ error: `Treats can be $0.01 to $${MAX_USD}.` }, 400);
  if (!UUID.test(String(body?.id ?? ''))) return reply({ error: 'Bad request' }, 400);

  let recipients = fids.map((f) => ({ type: 'farcaster', id: String(f) }));
  if (native) {
    if (chainId === SOLANA) return reply({ error: 'Accounts made on Hypersnap only have an Ethereum-style wallet, so pay them on Base or another EVM chain.' }, 400);
    // Only to a Connect wallet they registered (see receiveTips), never to a wallet they may not be able to use
    const wallets = await Promise.all(fids.map((f) => registeredWallet(env, f)));
    if (wallets.some((w) => !w)) return reply({ error: 'not-set-up' }, 400);
    recipients = wallets.map((w) => ({ type: 'wallet', id: w }));
  }

  // If Connect is slow or errors, the tip may still have gone out: report it as pending so the page
  // retries with the same idempotency key (Connect won't send the same key twice)
  let res;
  try {
    res = await connect('/drop', key, {
    method: 'POST',
    timeout: 60000,
    body: JSON.stringify({
      idempotencyKey: body.id,
      chainId,
      ...(token ? { tokenContract: token } : {}),
      amountInWeiPerRecipient: units,
      recipients,
    }),
  });
  } catch {
    return reply({ pending: true });
  }
  if (res.status === 202 || res.status >= 500) return reply({ pending: true }); // still resolving the recipient: the page retries with the same id
  if (res.ok) {
    const d = await res.json();
    ctx.waitUntil(noteSend(env, usd * fids.length, request).catch(() => {}));
    ctx.waitUntil(recordTreats(env, key, fids, { chainId, units, token, hash: d.transferHash ?? null, body, request }).catch((e) => console.log('treat record failed', String(e))));
    return reply({ hash: d.transferHash ?? null });
  }
  const why = await errorText(res);
  console.log('tip failed', res.status, why); // never the key
  if (/smart send is disabled|payouts are off|payments are off/i.test(why)) return reply({ error: 'smart-send-off' }, 400);
  if (res.status === 401 || res.status === 403) return reply({ error: 'Your Connect key stopped working. Set up treats again.' }, 401);
  if (/no active delegation/i.test(why)) return reply({ error: `${chain.name} needs an onchain rule before you can send treats there. Add one at connect.quidli.xyz/agents.` }, 400);
  if (/insufficient|balance|funds|gas|rent/i.test(why))
    return reply({ error: chain.sponsored ? `Not enough in your Connect wallet on ${chain.name}. Top it up at connect.quidli.xyz.` : `Not enough in your Connect wallet on ${chain.name}. Remember you pay network fees there in ${chain.native}.` }, 400);
  return reply({ error: why || "The treat didn't go through. Try again." }, 502);
}

// ---- Received treats, for the recipient's Notifications ----
// Each treat sent through TabbyCats is noted for every account it went to: who sent it (checked from
// the sender's own Connect account, so it can't be made up), the exact amount and token, the chain,
// the transaction and the cast. Kept 30 days. Only the account itself can read its list (see
// receivedTreats). Treats sent from elsewhere (Connect's site, other apps) aren't included.
const TREATS_TTL = 30 * 86400;
const SYMBOL = /^[A-Za-z0-9$._-]{1,16}$/;
// What was sent, as Connect sees it in the sender's own wallet (never what the page claims, so a junk
// token can't show up as "100 USDC"). Only real tokens get a name: the chain's own coin, official
// USDC, or a token with enough trading (the same rule as the treat picker); others show as "tokens".
async function sentToken(key, chainId, token) {
  try {
    const { assets, unpriced = [] } = await chainAssets(key, chainId);
    const same = (a) => (token ? String(a.contract ?? '').toLowerCase() === String(token).toLowerCase() : a.contract === null);
    const real = assets.find(same);
    if (real) return { symbol: real.symbol, decimals: real.decimals };
    const other = unpriced.find(same); // DexScreener was down: amount is right, but don't vouch for the name
    if (other) return { symbol: null, decimals: other.decimals };
  } catch {
    /* Connect unreachable: record the treat without amount details */
  }
  return { symbol: null, decimals: null };
}

const safeHttps = (u) => {
  if (typeof u !== 'string') return null;
  try {
    const p = new URL(u);
    return p.protocol === 'https:' ? p.href.slice(0, 500) : null;
  } catch {
    return null;
  }
};

// Verify a signed TabbyCats sender proof (used when the sender's Connect key has no Farcaster account
// linked, e.g. Hypersnap-native accounts or Connect accounts signed in with email/wallet).
async function verifySender(sender, id) {
  if (!sender || typeof sender !== 'object' || !UUID.test(String(id ?? ''))) return null;
  const fid = Number(sender.fid);
  const signer = String(sender.signer ?? '').toLowerCase();
  const sig = String(sender.signature ?? '');
  if (!Number.isSafeInteger(fid) || fid <= 0) return null;
  if (!/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig)) return null;
  try {
    const hex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((b) => parseInt(b, 16)));
    const msg = new TextEncoder().encode(`TabbyCats: treat ${id} from account ${fid}`);
    if (!ed25519.verify(hex(sig), msg, hex(signer), { zip215: false })) return null;
    const on = await keyActive(fid, signer);
    if (!on) return null;
    return {
      fid,
      network: on,
      username: typeof sender.username === 'string' && sender.username.trim() ? sender.username.trim().slice(0, 40) : null,
    };
  } catch {
    return null;
  }
}

async function resolveSender(me, sender, id) {
  // 1. Farcaster account linked on the sender's Connect profile
  const fc = (me?.accounts ?? []).find((a) => a.platform === 'farcaster' && Number.isSafeInteger(Number(a.socialId)) && Number(a.socialId) > 0);
  if (fc) {
    return {
      fid: Number(fc.socialId),
      network: 'farcaster',
      username: typeof fc.username === 'string' && fc.username.trim() ? fc.username.trim().slice(0, 40) : null,
    };
  }
  // 2. Cryptographically verified TabbyCats account (Hypersnap-native or Farcaster)
  const verified = await verifySender(sender, id);
  if (verified) return verified;
  // 3. Connect profile or first linked social account from /account/me
  const p = me?.profile;
  const social = (me?.accounts ?? []).find((a) => (typeof a.username === 'string' && a.username.trim()) || (typeof a.title === 'string' && a.title.trim()));
  const name =
    (typeof p?.displayName === 'string' && p.displayName.trim() ? p.displayName.trim().slice(0, 60) : null) ||
    (typeof social?.title === 'string' && social.title.trim() ? social.title.trim().slice(0, 60) : null);
  const username =
    (typeof p?.username === 'string' && p.username.trim() ? p.username.trim().slice(0, 40) : null) ||
    (typeof social?.username === 'string' && social.username.trim() ? social.username.trim().slice(0, 40) : null);
  if (name || username) {
    return {
      name: name ?? username,
      username,
      pfp: safeHttps(p?.pfpUrl) ?? safeHttps(social?.imageUrl),
      url: p?.publicProfileEnabled ? safeHttps(p?.publicProfileUrl) : null,
    };
  }
  return null;
}

async function recordTreats(env, key, fids, { chainId, units, token, hash, body, request }) {
  if (!(await spendWrites(request, fids.length))) return; // today's writes are tight: the treat went out, it just isn't noted
  const [me, sent] = await Promise.all([connect('/account/me', key).then((r) => (r.ok ? r.json() : null), () => null), sentToken(key, chainId, token)]);
  const from = await resolveSender(me, body?.sender, body?.id);
  const castHash = /^0x[0-9a-f]{40}$/i.test(String(body?.cast ?? '')) ? String(body.cast).toLowerCase() : null;
  // The sender's note: plain text, one line, up to 140 characters
  const note = typeof body?.note === 'string' ? body.note.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) : '';
  const treat = {
    from,
    note: note || null,
    units,
    decimals: Number.isInteger(sent.decimals) && sent.decimals >= 0 && sent.decimals <= 36 ? sent.decimals : null,
    symbol: SYMBOL.test(String(sent.symbol ?? '')) ? String(sent.symbol) : null,
    token: token ? String(token) : null,
    chainId,
    chain: CHAINS[chainId]?.name ?? null,
    hash: typeof hash === 'string' ? hash : null,
    cast: castHash,
    ts: Date.now(),
  };
  const cutoff = Date.now() - TREATS_TTL * 1000;
  await Promise.all(
    fids.map(async (fid) => {
      const k = `treats:${fid}`;
      const list = JSON.parse((await env.FEEDS.get(k)) ?? '[]').filter((t) => t.ts > cutoff);
      list.push(treat);
      await env.FEEDS.put(k, JSON.stringify(list.slice(-100)), { expirationTtl: TREATS_TTL });
    }),
  );
  await pushTreats(env, fids, treat).catch(() => {});
}

// The account's own received treats. The page proves it's that account by signing with one of its
// posting keys, which must be active for the fid on Farcaster or Hypersnap.
const TREATS_MESSAGE = (fid, at) => `TabbyCats: show the treats sent to account ${fid} (${at})`;
export async function keyActive(fid, signer) {
  const checks = [
    // The hub returns every onchain key event for the fid (it ignores a signer filter): the key counts
    // if its latest event is an add (not a later removal)
    // (every page: an account that's connected many apps has a long key history)
    async () => {
      let state = null;
      let token = '';
      for (let page = 0; page < 5; page++) {
        const r = await nodeFetch(`https://snap.farcaster.xyz:3381/v1/onChainSignersByFid?fid=${fid}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`, {}, 6000);
        if (!r.ok) return false;
        const d = await r.json();
        for (const e of d?.events ?? []) {
          const b = e?.signerEventBody;
          if (String(b?.key ?? '').toLowerCase() === signer) state = b.eventType;
        }
        if (!d?.nextPageToken) break;
        token = d.nextPageToken;
      }
      return state === 'SIGNER_EVENT_TYPE_ADD' && 'farcaster';
    },
    ...HYPERSNAP_NODES.map((n) => () => fetch(`${n}/v1/signer?fid=${fid}&signer=${signer}`, { signal: AbortSignal.timeout(6000) }).then((r) => r.ok && 'hypersnap')),
  ];
  // Which network vouches for the key ('farcaster' or 'hypersnap'), or false
  for (const check of checks) {
    const on = await check().catch(() => false);
    if (on) return on;
  }
  return false;
}
export async function receivedTreats(request, env) {
  const body = await request.json().catch(() => null);
  const fid = Number(body?.fid);
  const signer = String(body?.signer ?? '').toLowerCase();
  const at = String(body?.at ?? '');
  const sig = String(body?.signature ?? '');
  if (!Number.isSafeInteger(fid) || fid <= 0 || !/^0x[0-9a-f]{64}$/.test(signer) || !/^0x[0-9a-f]{128}$/i.test(sig)) return reply({ error: 'Bad request' }, 400);
  if (!(Math.abs(Date.now() - Date.parse(at)) < 10 * 60 * 1000)) return reply({ error: 'That took too long. Try again.' }, 400);
  const hex = (h) => Uint8Array.from(h.slice(2).match(/../g).map((b) => parseInt(b, 16)));
  if (!ed25519.verify(hex(sig), new TextEncoder().encode(TREATS_MESSAGE(fid, at)), hex(signer), { zip215: false })) return reply({ error: "That signature didn't check out." }, 403);
  if (!(await keyActive(fid, signer))) return reply({ error: "That key isn't this account's." }, 403);
  const cutoff = Date.now() - TREATS_TTL * 1000;
  const list = JSON.parse((await env.FEEDS.get(`treats:${fid}`)) ?? '[]').filter((t) => t.ts > cutoff);
  return new Response(JSON.stringify({ treats: list.reverse() }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

// Someone opened the tip window (to see whether tipping is wanted at all)
// Your last treat to one account (last 30 days, sent through TabbyCats), for a quiet line in the Treat
// dialog. Read from the recipient's records; your Connect key says which sender is you. Nothing written.
export async function lastTreat(request, env) {
  const key = keyFrom(request);
  if (!key) return reply({ error: 'Paste your Connect API key.' }, 400);
  const body = await request.json().catch(() => null);
  const to = Number(body?.fid);
  if (!Number.isSafeInteger(to) || to <= 0) return reply({ error: 'Bad request' }, 400);
  const [me, raw] = await Promise.all([connect('/account/me', key).then((r) => (r.ok ? r.json() : null), () => null), env.FEEDS.get(`treats:${to}`)]);
  const fc = (me?.accounts ?? []).find((a) => a.platform === 'farcaster');
  const mine = fc ? Number(fc.socialId) : null;
  const cutoff = Date.now() - TREATS_TTL * 1000;
  const last = mine
    ? JSON.parse(raw ?? '[]')
        .filter((t) => t.ts > cutoff && t.from?.fid === mine)
        .sort((a, b) => b.ts - a.ts)[0] ?? null
    : null;
  const out = last && { ts: last.ts, units: last.units, decimals: last.decimals, symbol: last.symbol, chain: last.chain, chainId: last.chainId, hash: last.hash };
  return new Response(JSON.stringify({ last: out }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

export async function noteTipOpen() {
  console.log('tip window opened'); // shows in the Worker's logs; not stored (see noteSend)
  return new Response(null, { status: 204 });
}
