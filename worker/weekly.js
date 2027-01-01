// A full week of stripes, rewarded: every Monday (after Sunday has ended in every time zone), each
// signed-in account that used TabbyCats on all 7 days of the week before gets 0.10 USDC on Base from
// @ahn.eth through Quidli Connect, with a note in its Notifications saying why and that it was sent
// automatically.
//  - "Used TabbyCats" = cast, replied, liked or recast with a TabbyCats key (read from the network, so it
//    can't be faked from a browser and works across devices), or sent a treat through TabbyCats.
//  - Days are counted generously: the week counts if there's any time zone in which every day had one.
//  - Paid once per week: the run is recorded (weekly:<monday>) and every payment has a fixed idempotency
//    key, so a rerun or retry never pays twice. At most MAX accounts a week, most active first.
import { appOfKey, TABBYCATS_APP } from './via.js';
import { registeredWallet } from './tips.js';
import { nodeFetch } from './nodes.js';

const CONNECT = 'https://api.connect.quid.li';
const FARCASTER = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP = 'https://haatz.quilibrium.com';
const FC_EPOCH = 1609459200;
const NATIVE = 2 ** 32;
const DAY = 86400000;
const BASE = 8453;
const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const UNITS = '100000'; // 0.10 USDC
const UNITS_FOR = { '2026-12-07': '1000000', '2026-12-14': '1000000', '2026-12-21': '1000000' }; // weeks Justin raised: 1 USDC each
const unitsFor = (monday) => UNITS_FOR[monday] ?? UNITS;
// Weeks paid by day count (evaluated at scan time, so Sunday activity up to Monday 12:00 UTC counts)
const TIERS_FOR = {
  '2026-12-21': { 7: '1000000', 6: '500000', 5: '500000', 4: '250000' }, // 7: 1 USDC, 5-6: 0.50 USDC, 4: 0.25 USDC
};
const MAX = 50;
const SENDER = { fid: 8004, username: 'ahn.eth' };
const SKIP = new Set([8004, 13950]); // the sender's own accounts (ahn.eth, quidli)
export const WEEK_NOTE = '🐾 7 days in a row on TabbyCats! Sent automatically as a thank-you from me.';
// Accounts Justin chose to reward for a week they nearly filled (paid with that week's run, with their own note)
const EXTRA = {
  '2026-12-07': [4167], // nounishprof: 5 of 7 days
  '2026-12-14': [
    // 6 of 7 days: 0.50 USDC each (je11yf15h, statuette, gokhan, ghostlinkz.eth)
    ...[249647, 15211, 2282, 3115].map((fid) => ({ fid, units: '500000' })),
    // 5 of 7 days: 0.25 USDC (victoctero)
    { fid: 8109, units: '250000' },
  ],
};
export const EXTRA_NOTE = '🐾 Thanks for a great week on TabbyCats! Sent as a thank-you from me.';

const iso = (t) => new Date(t).toISOString().slice(0, 10);
/** The Monday (UTC date) of the week before `now` */
export function lastWeekMonday(now = Date.now()) {
  const d = new Date(now);
  const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const back = ((d.getUTCDay() + 6) % 7) + 7; // to this week's Monday, then one more week
  return iso(today - back * DAY);
}

const getJson = (url) => nodeFetch(url, {}, 10000).then((r) => (r.ok ? r.json() : null), () => null);

// Every cast, like and recast an account made in [from, to), with the key that signed it
async function messages(fid, from, to) {
  const nodes = fid >= NATIVE ? [HYPERSNAP] : [FARCASTER, HYPERSNAP];
  const seen = new Map();
  for (const node of nodes)
    for (const path of [`castsByFid?fid=${fid}`, `reactionsByFid?fid=${fid}&reaction_type=Like`, `reactionsByFid?fid=${fid}&reaction_type=Recast`]) {
      let token = '';
      for (let page = 0; page < 10; page++) {
        const d = await getJson(`${node}/v1/${path}&pageSize=200&reverse=true${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
        let older = false;
        for (const m of d?.messages ?? []) {
          const ts = (FC_EPOCH + Number(m.data?.timestamp ?? 0)) * 1000;
          if (ts < from) {
            older = true;
            break;
          }
          if (ts < to) seen.set(m.hash, { ts, signer: String(m.signer ?? '').toLowerCase() });
        }
        token = d?.nextPageToken;
        if (older || !token) break;
      }
    }
  return [...seen.values()];
}

const PER_RUN = 3; // accounts checked per run (the free plan allows ~50 outside requests per run)

const windowOf = (monday) => {
  const start = Date.parse(monday + 'T00:00:00Z');
  return { from: start - 14 * 3600000, to: start + 7 * DAY + 12 * 3600000, dates: [...Array(7)].map((_, i) => iso(start + i * DAY)) };
};

// Signed-in accounts (Farcaster and Hypersnap sign-ins)
async function signedIn(env) {
  const fids = new Set();
  for (const prefix of ['fc:', 'hs:']) {
    let cursor;
    do {
      const l = await env.FEEDS.list({ prefix, cursor });
      for (const k of l.keys) fids.add(Number(k.name.slice(3)));
      cursor = l.list_complete ? undefined : l.cursor;
    } while (cursor);
  }
  return [...fids].filter((f) => Number.isSafeInteger(f) && f > 0 && !SKIP.has(f));
}

// Treats sent through TabbyCats in the window, by sender (they count as activity; they aren't on the network this way)
async function treatTimes(env, from, to) {
  const out = {};
  let cursor;
  do {
    const l = await env.FEEDS.list({ prefix: 'treats:', cursor });
    for (const k of l.keys)
      for (const tr of JSON.parse((await env.FEEDS.get(k.name)) ?? '[]')) {
        const f = Number(tr?.from?.fid);
        if (f && tr.ts >= from && tr.ts < to && tr.note !== WEEK_NOTE && tr.note !== EXTRA_NOTE) (out[f] ??= []).push(tr.ts);
      }
    cursor = l.list_complete ? undefined : l.cursor;
  } while (cursor);
  return out;
}

/** Most days in the week this account used TabbyCats (in any time zone), and its action count */
async function weekActivity(fid, monday, treats = []) {
  const { from, to, dates } = windowOf(monday);
  const ms = await messages(fid, from, to);
  const mine = new Map(); // signer -> is it a TabbyCats key
  const times = [...treats];
  for (const m of ms) {
    if (!mine.has(m.signer)) mine.set(m.signer, (await appOfKey(fid, m.signer).catch(() => null)) === TABBYCATS_APP);
    if (mine.get(m.signer)) times.push(m.ts);
  }
  if (!times.length) return { days: 0, actions: 0 };
  let best = 0;
  // Any time zone (UTC-12 to UTC+14, half hours too)
  for (let off = -12; off <= 14; off += 0.5) {
    const seen = new Set(times.map((t) => iso(t + off * 3600000)));
    let n = 0;
    for (const d of dates) if (seen.has(d)) n++;
    if (n > best) best = n;
    if (best === 7) break;
  }
  return { days: best, actions: times.length };
}

/** Did this account use TabbyCats on all 7 days (in some time zone)? Returns its action count if so */
export async function filledWeek(fid, monday, treats = []) {
  const { days, actions } = await weekActivity(fid, monday, treats);
  return days === 7 ? actions : 0;
}

// A fixed idempotency key per week and batch (UUID-shaped), so retries never pay twice
async function idemKey(text) {
  const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The Monday run, a step at a time (each cron run picks up where the last left off):
 *  scanning (a few accounts per run) → paying (one batch per run) → done. Stops if a payment fails. */
export async function weeklyRewards(env, { monday = lastWeekMonday() } = {}) {
  const mark = `weekly:${monday}`;
  let run = JSON.parse((await env.FEEDS.get(mark)) ?? 'null');
  if (run?.status === 'done' || run?.status === 'stopped') return run;
  const save = () => env.FEEDS.put(mark, JSON.stringify(run), { expirationTtl: 400 * 86400 });
  if (!run) {
    const { from, to } = windowOf(monday);
    run = { monday, status: 'scanning', todo: await signedIn(env), treats: await treatTimes(env, from, to), qualified: [], at: Date.now() };
    await save();
    return run;
  }
  if (run.status === 'scanning') {
    const tiers = TIERS_FOR[monday];
    const now = run.todo.splice(0, PER_RUN);
    for (const fid of now) {
      if (tiers) {
        const { days, actions } = await weekActivity(fid, monday, run.treats[fid] ?? []);
        if (tiers[days]) run.qualified.push({ fid, actions, days, units: tiers[days], ...(days < 7 ? { extra: true } : {}) });
      } else {
        const n = await filledWeek(fid, monday, run.treats[fid] ?? []);
        if (n) run.qualified.push({ fid, actions: n });
      }
    }
    if (!run.todo.length) {
      run.qualified.sort((a, b) => (b.days ?? 7) - (a.days ?? 7) || b.actions - a.actions);
      const paid = run.qualified.slice(0, MAX);
      run.capped = Math.max(0, run.qualified.length - MAX);
      const baseUnits = unitsFor(monday);
      for (const e of EXTRA[monday] ?? []) {
        const fid = typeof e === 'number' ? e : e.fid;
        const units = typeof e === 'number' ? baseUnits : e.units ?? baseUnits;
        if (!paid.some((q) => q.fid === fid)) paid.push({ fid, actions: 0, extra: true, units });
      }
      // Accounts made on Hypersnap are paid at the Connect wallet they registered for treats, or skipped
      const recipients = [];
      for (const q of paid) {
        const extra = !!q.extra;
        const units = q.units ?? baseUnits;
        if (q.fid < NATIVE) recipients.push({ fid: q.fid, extra, units, to: { type: 'farcaster', id: String(q.fid) } });
        else {
          const w = await registeredWallet(env, q.fid);
          if (w) recipients.push({ fid: q.fid, extra, units, to: { type: 'wallet', id: w } });
          else (run.skipped ??= []).push(q.fid);
        }
      }
      // Connect can't mix accounts, wallets, notes or amounts in one payment: separate batches, 10 at most each
      run.batches = [];
      for (const extra of [false, true]) {
        const amounts = [...new Set(recipients.filter((r) => r.extra === extra).map((r) => r.units))];
        for (const units of amounts)
          for (const type of ['farcaster', 'wallet']) {
            const list = recipients.filter((r) => r.extra === extra && r.units === units && r.to.type === type);
            const tag = units === baseUnits ? '' : `${units}-`;
            for (let i = 0; i < list.length; i += 10)
              run.batches.push({
                fids: list.slice(i, i + 10).map((r) => r.fid),
                recipients: list.slice(i, i + 10).map((r) => r.to),
                key: await idemKey(`tabbycats-weekly-${monday}-${extra ? 'extra-' : ''}${tag}${type}-${i}`),
                units,
                ...(extra ? { note: EXTRA_NOTE } : {}),
              });
          }
      }
      delete run.treats;
      run.status = run.batches.length ? 'paying' : 'done';
    }
    await save();
    return run;
  }
  // paying: one batch per run
  const key = env.CONNECT_REWARD_KEY;
  if (!key) {
    console.log('weekly rewards: no CONNECT_REWARD_KEY set');
    return run;
  }
  const b = run.batches.find((x) => !x.hash);
  if (!b) {
    run.status = 'done';
    await save();
    return run;
  }
  let res;
  try {
    res = await fetch(`${CONNECT}/drop`, {
      method: 'POST',
      headers: { 'x-api-key': key, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ idempotencyKey: b.key, chainId: BASE, tokenContract: USDC, amountInWeiPerRecipient: b.units ?? UNITS, recipients: b.recipients }),
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    return run; // next run tries again with the same key
  }
  if (res.status === 202 || res.status >= 500) return run; // still processing: same key next time
  if (!res.ok) {
    run.status = 'stopped';
    run.error = `${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`; // never the key
    await save();
    console.log('weekly rewards stopped', run.error);
    return run;
  }
  const d = await res.json().catch(() => ({}));
  b.hash = d.transferHash ?? 'sent';
  // The note in each account's Notifications, like any treat
  const treat = { from: SENDER, note: b.note ?? WEEK_NOTE, units: b.units ?? UNITS, decimals: 6, symbol: 'USDC', token: USDC, chainId: BASE, chain: 'Base', hash: /^0x[0-9a-f]{64}$/i.test(b.hash) ? b.hash : null, cast: null, ts: Date.now() };
  for (const fid of b.fids) {
    const k = `treats:${fid}`;
    const cutoff = Date.now() - 30 * DAY;
    const list = JSON.parse((await env.FEEDS.get(k)) ?? '[]').filter((t) => t.ts > cutoff);
    list.push(treat);
    await env.FEEDS.put(k, JSON.stringify(list.slice(-100)), { expirationTtl: 30 * 86400 });
  }
  if (run.batches.every((x) => x.hash)) run.status = 'done';
  await save();
  return run;
}
