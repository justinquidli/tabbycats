// 🐟 Tips with Quidli Connect. You connect your own Connect API key once (Smart Send on), and
// then tipping is one tap from your Connect wallet to theirs, no signing step. USDC on Base by
// default; any real token on Connect's other chains. The sender's Connect wallet pays the network fee
// (gas) in the chain's own coin, Base included, so it needs a little of that too.
// The key stays in this browser. TabbyCats's server only passes it along to Connect.
import { useEffect, useRef, useState } from 'react';
import { useProfile } from './CastCard';
import { type Cast, getProfile, getQuoters, getReactions, getReplies } from './api';
import { createPortal } from 'react-dom';
import { useWrite } from './account';
import { getSigner } from './vault';
import { noteAction } from './stripes';

const STORE = 'tabbycats:tips';
const CONNECT = 'https://connect.quid.li';
const LIMITS = [1, 5, 10, 25];

interface Saved {
  key: string;
  limit: number; // dollars a day, enforced here (Connect keys have no limits of their own)
  day: string;
  spent: number;
  pay?: Pay; // what you last tipped with
  last?: number; // last tip, to start the amount box on
  lastPer?: number; // last per-person thank-you amount
}
interface Pay {
  chainId: number;
  contract: string | null;
}
interface Status {
  username: string | null;
  pfp: string | null;
  farcaster: { fid: number; username: string | null }[];
  usdc: number | null;
  wallet: string | null; // your Connect wallet (same address on every EVM chain)

}

const today = () => new Date().toISOString().slice(0, 10);
const load = (): Saved | null => {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    if (!s?.key) return null;
    return s.day === today() ? s : { ...s, day: today(), spent: 0 };
  } catch {
    return null;
  }
};
const save = (s: Saved | null) => (s ? localStorage.setItem(STORE, JSON.stringify(s)) : localStorage.removeItem(STORE));
const money = (n: number) => (n % 1 ? `$${n.toFixed(2)}` : `$${n}`);

// A send that failed for sure, so retrying is a new payment: the Worker turned it down with a reason
// (bad amount, not enough funds, Smart Send off...) before Connect accepted anything. Anything else
// (a dropped connection, rate limit, timeout, outage) might have gone through, so keep the same id.
const definitelyNotSent = (e: unknown, accepted: boolean) => {
  const { status, clear } = e as { status?: number; clear?: boolean };
  return !accepted && !!clear && status !== undefined && status >= 400 && status < 500 && ![408, 409, 429].includes(status);
};

async function api<T>(path: string, key: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/tip/${path}`, { method: 'POST', headers: { 'x-connect-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error || 'Something went wrong. Try again.'), { status: r.status, clear: !!d.error });
  if (path === 'send') noteAction();
  return d as T;
}

// Can these accounts receive tips? Farcaster accounts always can (through Connect); accounts made
// on Hypersnap only once they've registered a Connect wallet (Receive tips)
export async function readyToReceive(fids: number[]): Promise<Set<number>> {
  const natives = fids.filter((f) => f >= 2 ** 32);
  const ready = new Set(fids.filter((f) => f < 2 ** 32));
  if (!natives.length) return ready;
  try {
    const r = await fetch('/api/tip/recipients', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fids: natives }) });
    for (const f of (await r.json()).ready ?? []) ready.add(f);
  } catch {
    /* unknown: treat as not set up */
  }
  return ready;
}

// A quiet credit at the foot of every payment window
function PoweredBy() {
  return (
    <a className="powered-by" href={CONNECT} target="_blank" rel="noreferrer noopener">
      <img src="/quidli-squid.svg" alt="" width={13} height={13} />
      Powered by Quidli Connect
    </a>
  );
}

export const RECEIVE_LINK = 'https://tabbycats.party/?treats=receive';

// Shown to a tipper when the person can't receive tips yet: no money moves, but they can nudge them
function NotSetUp({ who, cast, onClose }: { who: string; cast?: Cast; onClose: () => void }) {
  const write = useWrite();
  return (
    <>
      <div className="tip-icon">🐟</div>
      <h2>{who.startsWith('fid ') ? "This account can't receive treats yet" : `${who} can't receive treats yet`}</h2>
      <p className="hint">Accounts made on Hypersnap connect Quidli once to get treats. Let them know, and send it once they have.</p>
      <div className="tip-actions tip-share">
        <button className="btn-quiet" onClick={onClose}>
          Close
        </button>
        <button
          className="btn"
          onClick={() => {
            onClose();
            // A reply when there's a cast; otherwise a new cast that mentions them
            write.compose(cast, `${cast ? 'I' : `${who} I`} tried to send you a treat on TabbyCats 🐟 set up treats here and I'll send it: ${RECEIVE_LINK}`);
          }}
        >
          Let them know
        </button>
      </div>
    </>
  );
}

// Receive tips: where tips to you land. Accounts that exist on both networks (everything from
// before the split) are found by Connect automatically; accounts made on Hypersnap register a wallet here.
export function ReceiveTips({ saved }: { saved: Saved }) {
  const { accounts } = useWrite();
  const hs = accounts.hypersnap;
  const native = !!hs && hs.fid >= 2 ** 32;
  const me = !native ? Object.values(accounts).find((a) => a && a.fid < 2 ** 32) : undefined;
  if (me) return <ReceiveFound saved={saved} fid={me.fid} />;
  if (!native) return null; // not signed in: nothing to say yet
  return <ReceiveHypersnap saved={saved} />;
}

function ReceiveFound({ saved, fid }: { saved: Saved; fid: number }) {
  const [wallet, setWallet] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    api<{ wallet: string | null }>('destination', saved.key, { fid }).then((d) => setWallet(d.wallet), () => setWallet(null));
  }, [fid, saved.key]);
  return (
    <div className="field tip-receive">
      <label>Receive treats</label>
      {wallet === undefined ? (
        <p className="hint">Checking…</p>
      ) : wallet ? (
        <p className="tip-ok">
          ✓ Treats to you arrive at {wallet.slice(0, 6)}…{wallet.slice(-4)}, the wallet Connect uses for your account.{' '}
          <a href={CONNECT} target="_blank" rel="noreferrer noopener">
            Change it at connect.quid.li ↗
          </a>
        </p>
      ) : (
        <p className="hint">Treats reach you through Quidli Connect automatically. Sign in at connect.quid.li to see them.</p>
      )}
    </div>
  );
}

function ReceiveHypersnap({ saved }: { saved: Saved }) {
  const { accounts } = useWrite();
  const hs = accounts.hypersnap!;
  const [state, setState] = useState<'checking' | 'off' | 'working' | 'on'>('checking');
  const [wallet, setWallet] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    readyToReceive([hs.fid]).then((r) => setState(r.has(hs.fid) ? 'on' : 'off'));
  }, [hs.fid]);
  const register = async () => {
    setError('');
    setState('working');
    try {
      const signer = await getSigner(hs.signer);
      if (!signer) throw new Error('Sign in to Hypersnap again, then try this.');
      const at = new Date().toISOString();
      // Same wording and key fingerprint as the Worker checks (worker/tips.js RECEIVE_MESSAGE)
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(saved.key.trim())));
      const keyTag = [...digest].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
      const message = `TabbyCats: send tips for Hypersnap account ${hs.fid} to my Connect wallet (${at}, key ${keyTag})`;
      const sig = await signer.sign(new TextEncoder().encode(message));
      const hex = (b: Uint8Array) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
      const r = await api<{ wallet: string }>('receive', saved.key, { fid: hs.fid, signer: hex(signer.pub), at, signature: hex(sig) });
      setWallet(r.wallet);
      setState('on');
    } catch (e) {
      setError((e as Error).message);
      setState('off');
    }
  };
  return (
    <div className="field tip-receive">
      <label>Receive treats</label>
      {state === 'on' ? (
        <p className="tip-ok">✓ Treats to you go to your Connect wallet{wallet ? ` (${wallet.slice(0, 6)}…${wallet.slice(-4)})` : ''}.</p>
      ) : (
        <>
          <p className="hint">Your account was made on Hypersnap, so Quidli can't find you by name yet. Send treats for it to your Connect wallet, where you can see and spend them.</p>
          <button className="btn" disabled={state !== 'off'} onClick={register}>
            {state === 'working' ? 'Confirming…' : state === 'checking' ? 'Checking…' : 'Receive treats at my Connect wallet'}
          </button>
        </>
      )}
      {error && <p className="error">{error}</p>}
    </div>
  );
}

// One amount box (dollars and cents), never more than `max`
function Dollars({ value, max, onChange, label }: { value: string; max: number; onChange: (v: string) => void; label: string }) {
  return (
    <div className="tip-dollars">
      <span>$</span>
      <input
        inputMode="decimal"
        value={value}
        onChange={(e) => {
          const v = e.target.value.replace(/[^\d.]/g, '').replace(/^(\d*\.\d{0,2}).*$/, '$1');
          onChange(Number(v) > max ? String(max) : v);
        }}
        onFocus={(e) => e.currentTarget.select()}
        aria-label={label}
        title={`Up to ${money(max)}`}
      />
    </div>
  );
}

// Amounts are typed in the token itself (dollars only make sense for stablecoins)
function TokenAmount({ value, symbol, decimals, onChange, label }: { value: string; symbol: string; decimals: number; onChange: (v: string) => void; label: string }) {
  const places = Math.min(decimals, 9);
  return (
    <div className="tip-dollars tip-tokens">
      <input
        inputMode="decimal"
        value={value}
        placeholder="0"
        onChange={(e) => onChange(e.target.value.replace(/[^\d.]/g, '').replace(new RegExp(`^(\\d*\\.?\\d{0,${places}}).*$`), '$1'))}
        onFocus={(e) => e.currentTarget.select()}
        aria-label={label}
      />
      <span>{symbol}</span>
    </div>
  );
}

// An optional note that goes with a treat (shown in the recipient's Notifications)
export const NOTE_MAX = 140;
// "Last treat · 1 USDC · today, 13:35": a quiet reminder when you've treated them in the last 30 days
// (through TabbyCats). Nothing shows otherwise.
function LastTreat({ saved, fid }: { saved: Saved; fid: number }) {
  const [last, setLast] = useState<Pick<ReceivedTreat, 'units' | 'decimals' | 'symbol' | 'chain'> & { ts: number } | null>(null);
  useEffect(() => {
    let live = true;
    api<{ last: typeof last }>('last', saved.key, { fid })
      .then((d) => live && setLast(d.last))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [saved.key, fid]);
  if (!last) return null;
  const at = new Date(last.ts);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(last.ts).setHours(0, 0, 0, 0)) / 86400000);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const when = days === 0 ? `today, ${time}` : days === 1 ? `yesterday, ${time}` : at.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const amount = last.decimals === null ? '' : `${treatAmount({ ...last, decimals: last.decimals } as ReceivedTreat)} ${last.symbol ?? 'tokens'}`;
  return <p className="tip-last">Last treat{amount && ` · ${amount}`} · {when}</p>;
}

function TreatNote({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <input
      className="treat-note"
      value={value}
      maxLength={NOTE_MAX}
      placeholder="Add a note (optional)"
      aria-label="Note to send with the treat"
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

// The exact amount typed, in the token's smallest units (no rounding through floats)
function unitsOf(amount: string, decimals: number): string {
  const [whole = '0', frac = ''] = amount.split('.');
  const digits = (whole.replace(/^0+(?=\d)/, '') || '0') + frac.slice(0, decimals).padEnd(decimals, '0');
  return BigInt(digits).toString();
}

// A tidy starting amount worth about this many dollars
function tokensWorth(usd: number, price?: number | null): string {
  if (!price || !(usd > 0)) return '';
  const t = usd / price;
  const n = t >= 100 ? Math.round(t) : t >= 1 ? Math.round(t * 100) / 100 : Number(t.toPrecision(2));
  return String(n);
}

export const openTip = (fid: number) => window.dispatchEvent(new CustomEvent('tabbycats:tip', { detail: fid }));

// Mounted once in App: shows a tip window for openTip(), independent of whatever opened it
export function TipHost() {
  const [fid, setFid] = useState<number | null>(null);
  useEffect(() => {
    const on = (e: Event) => setFid((e as CustomEvent<number>).detail);
    window.addEventListener('tabbycats:tip', on);
    return () => window.removeEventListener('tabbycats:tip', on);
  }, []);
  return fid === null ? null : createPortal(<TipModal fid={fid} onClose={() => setFid(null)} />, document.body);
}

export function TipButton({ fid, cast, className = '' }: { fid: number; cast?: Cast; className?: string }) {
  const [open, setOpen] = useState(false);
  const { accounts } = useWrite();
  if (Object.values(accounts).some((a) => a?.fid === fid)) return null; // not yourself
  return (
    <>
      <button className={className} title="Send a treat" onClick={() => setOpen(true)}>
        🐟 Treat
      </button>
      {open && createPortal(<TipModal fid={fid} cast={cast} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function TipModal({ fid, cast, onClose }: { fid: number; cast?: Cast; onClose: () => void }) {
  const [saved, setSaved] = useState(load);
  const [view, setView] = useState<'setup' | 'tip' | 'manage'>(saved ? 'tip' : 'setup');
  const [canReceive, setCanReceive] = useState<boolean | null>(fid < 2 ** 32 ? true : null);
  useEffect(() => {
    if (fid >= 2 ** 32) readyToReceive([fid]).then((r) => setCanReceive(r.has(fid)));
  }, [fid]);
  const [status, setStatus] = useState<Status | null>(null);
  // The name comes from the network, never from a share link, so a link can't dress up someone else's fid
  const profile = useProfile(fid >= 2 ** 32 ? 'hypersnap' : 'farcaster', fid);
  const who = profile?.username ? `@${profile.username}` : profile?.display || `fid ${fid}`; // many Hypersnap-made accounts have only a display name

  // Count the open once (not on every re-render of the feed behind it)
  useEffect(() => {
    fetch('/api/tip/open', { method: 'POST' }).catch(() => {});
  }, []);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    // Capture phase, so Escape closes only this window, not a dialog underneath (e.g. New feed)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  useEffect(() => {
    if (saved) api<Status>('status', saved.key).then(setStatus, () => setStatus(null));
  }, [saved?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const store = (s: Saved | null) => (save(s), setSaved(s));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tip-modal" role="dialog" aria-modal="true" aria-label="Treat" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        {canReceive === false && <NotSetUp who={who} cast={cast} onClose={onClose} />}
        {canReceive === null && <p className="hint">Checking…</p>}
        {canReceive && view === 'setup' && <Setup onDone={(s, st) => (store(s), setStatus(st), setView('tip'))} onCancel={onClose} />}
        {canReceive && view === 'tip' && saved && <Tip saved={saved} fid={fid} cast={cast} onClose={onClose} who={who} onSpent={(usd) => store({ ...saved, spent: saved.spent + usd, last: usd })} onPay={(pay) => store({ ...(load() ?? saved), pay })} onManage={() => setView('manage')} onReconnect={() => (store(null), setView('setup'))} />}
        {canReceive && view === 'manage' && saved && (
          <Manage
            saved={saved}
            status={status}
            onLimit={(limit) => store({ ...saved, limit })}
            onBack={() => setView('tip')}
            onDisconnect={() => (store(null), setStatus(null), setView('setup'))}
          />
        )}
        <PoweredBy />
      </div>
    </div>
  );
}

function Setup({ onDone, onCancel }: { onDone: (s: Saved, st: Status) => void; onCancel: () => void }) {
  const [key, setKey] = useState('');
  const [limit, setLimit] = useState(5);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  // How to sign in to Connect. Hypersnap accounts from before the split are Farcaster accounts
  // too, so Farcaster works for them. Accounts made on Hypersnap use any wallet or email: the
  // Connect account only needs to be yours, not tied to the wallet behind your recovery phrase.
  const { accounts } = useWrite();
  const madeOnHypersnap = !!accounts.hypersnap && accounts.hypersnap.fid >= 2 ** 32;
  const signIn =
    accounts.farcaster || (accounts.hypersnap && !madeOnHypersnap)
      ? 'Sign in with Farcaster'
      : madeOnHypersnap
        ? 'Sign in with any wallet or email'
        : 'Sign in with Farcaster, or with any wallet or email';

  const check = async (k: string) => {
    setStatus(null);
    setError('');
    if (!k.trim()) return;
    setChecking(true);
    try {
      setStatus(await api<Status>('status', k.trim()));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  const finish = () => {
    if (!status) return setError(key.trim() ? error || 'Checking your key…' : 'Paste your Connect API key first.');
    onDone({ key: key.trim(), limit, day: today(), spent: 0 }, status);
  };

  return (
    <>
      <div className="tip-icon">🐟</div>
      <h2>Treats with Quidli</h2>
      <p className="hint">Treats come from your Quidli Connect wallet: USDC on Base by default, or any token on Connect's other chains. Keep a little of the chain's own coin there too (a few cents of ETH on Base) for network fees. Set it up once, then every treat is one tap.</p>
      <ol className="tip-steps">
        <li>
          <a className="btn-quiet" href={CONNECT} target="_blank" rel="noreferrer noopener">
            Open Quidli Connect ↗
          </a>
          <span>
            {signIn}, turn on <b>Smart Send</b>, then copy your <b>API key</b>.
          </span>
        </li>
        <li>
          <label htmlFor="tip-key">Paste your API key</label>
          <input
            id="tip-key"
            type="password"
            value={key}
            autoComplete="off"
            spellCheck={false}
            placeholder="Your Connect API key"
            onChange={(e) => setKey(e.target.value)}
            onPaste={(e) => {
              const k = e.clipboardData.getData('text');
              setTimeout(() => {
                check(k);
                navigator.clipboard?.writeText('').catch(() => {}); // don't leave the key on the clipboard
              });
            }}
            onBlur={() => !status && check(key)}
          />
          {checking && <span className="hint">Checking…</span>}
          {status && (
            <span className="tip-ok">
              ✓ Connected as {status.username ? `@${status.username}` : 'your Connect account'}
              {status.usdc !== null && ` · ${money(status.usdc)} USDC`}
            </span>
          )}
          {error && <span className="error">{error}</span>}
        </li>
        <li>
          <label>Daily treat limit</label>
          <div className="switch small">
            {LIMITS.map((l) => (
              <button key={l} className={l === limit ? 'on' : ''} onClick={() => setLimit(l)}>
                {money(l)}
              </button>
            ))}
          </div>
        </li>
      </ol>
      {status && <ReceiveTips saved={{ key: key.trim(), limit, day: today(), spent: 0 }} />}
      <p className="tip-fine">
        Your key stays in this browser and is only passed to Connect when you send a treat. It can spend everything in your Connect wallet, so think of that wallet as a treat jar. Rotate the key at connect.quid.li to cut TabbyCats off anytime, and only ever paste it on tabbycats.party.
      </p>
      <div className="tip-actions">
        <button className="btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn" onClick={finish}>
          Turn on treats
        </button>
      </div>
    </>
  );
}

// Chains you can tip on (Connect's Smart Send chains). The sender pays gas on every chain.
const CHAINS: { id: number; name: string }[] = [
  { id: 8453, name: 'Base' },
  { id: 1, name: 'Ethereum' },
  { id: 10, name: 'OP Mainnet' },
  { id: 42161, name: 'Arbitrum' },
  { id: 137, name: 'Polygon' },
  { id: 43114, name: 'Avalanche' },
  { id: 480, name: 'World Chain' },
  { id: 42220, name: 'Celo' },
  { id: 143, name: 'Monad' },
  { id: 5042, name: 'Arc' },
  { id: 4663, name: 'Robinhood Chain' },
  { id: 1399811149, name: 'Solana' },
];
const SOLANA = 1399811149;
interface Asset {
  symbol: string;
  name: string;
  contract: string | null; // null = the chain's own coin
  decimals: number;
  amount: number;
  price: number | null;
}
interface Balance {
  chain: { id: number; name: string; native: string; dex?: string | null; sponsored?: boolean };
  wallet: string | null;
  nativeAmount: number;
  assets: Asset[];
  unpriced?: Omit<Asset, 'price'>[]; // our server couldn't reach DexScreener for these
}

// When our server can't reach DexScreener, the browser asks it directly (it allows that), and keeps
// only tokens with real trading behind them, the same rule the server uses (airdropped spam has none)
const MIN_LIQUIDITY = 25_000;
async function withBrowserPrices(b: Balance): Promise<Balance> {
  if (!b.unpriced?.length || !b.chain.dex) return b;
  const best = new Map<string, { price: number; liq: number }>();
  for (let i = 0; i < b.unpriced.length; i += 30) {
    const batch = b.unpriced.slice(i, i + 30).map((t) => t.contract);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pairs: any[] = await fetch(`https://api.dexscreener.com/tokens/v1/${b.chain.dex}/${batch.join(',')}`).then((r) => (r.ok ? r.json() : []));
      for (const p of pairs) {
        const a = String(p?.baseToken?.address ?? '').toLowerCase();
        const price = Number(p?.priceUsd);
        const liq = Number(p?.liquidity?.usd ?? 0);
        if (a && price > 0 && (!best.has(a) || liq > best.get(a)!.liq)) best.set(a, { price, liq });
      }
    } catch {
      /* still unpriced: left out, like spam */
    }
  }
  const stable = /^(USDC|USDT|USD₮|DAI|USDS|PYUSD|USDBC)$/i;
  const priced = b.unpriced.flatMap((t) => {
    const p = best.get(String(t.contract).toLowerCase());
    if (!p || p.liq < MIN_LIQUIDITY) return [];
    return [{ ...t, price: stable.test(t.symbol) && Math.abs(p.price - 1) < 0.02 ? 1 : p.price }];
  });
  const assets = [...b.assets, ...priced].sort((x, y) => (y.price ?? 0) * y.amount - (x.price ?? 0) * x.amount);
  return { ...b, assets, unpriced: undefined };
}
const fmt = (n: number) => (n >= 1000 ? Math.round(n).toLocaleString() : n >= 0.995 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : String(Number(n.toPrecision(2))));

// Where to add funds: your Connect wallet, which tips are sent from. Hover (or tap) the address
// to see what's in it on every chain.
interface Portfolio {
  total: number;
  chains: { id: number; name: string; assets: { symbol: string; amount: number; usd: number | null }[] }[];
  failed: string[]; // chains Connect couldn't check just now
}
const portfolios = new Map<string, { at: number; p: Promise<Portfolio> }>(); // a minute's memory per wallet

function loadPortfolio(apiKey: string, solana: boolean): Promise<Portfolio> {
  const id = `${solana}:${apiKey.slice(-8)}`;
  const hit = portfolios.get(id);
  if (hit && Date.now() - hit.at < 60000) return hit.p;
  const p = api<Portfolio>('portfolio', apiKey, { family: solana ? 'solana' : 'evm' });
  p.catch(() => portfolios.delete(id));
  portfolios.set(id, { at: Date.now(), p });
  return p;
}

function WalletCard({ apiKey, solana }: { apiKey: string; solana: boolean }) {
  const [data, setData] = useState<Portfolio | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    loadPortfolio(apiKey, solana).then(
      (d) => live && setData(d),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [apiKey, solana]);
  return (
    <div className="tip-portfolio" role="tooltip">
      <div className="tip-portfolio-head">
        <b>In your Connect wallet</b>
        {data && <span>{money(Math.round(data.total * 100) / 100)}</span>}
      </div>
      {!data && !error && <p className="hint">Checking {solana ? 'Solana' : 'every chain'}…</p>}
      {error && <p className="error">{error}</p>}
      {data && !data.chains.length && <p className="hint">Nothing here yet.</p>}
      {data?.chains.map((c) => (
        <div key={c.id} className="tip-portfolio-chain">
          <span className="tip-portfolio-name">{c.name}</span>
          {c.assets.map((a) => (
            <div key={a.symbol} className="tip-portfolio-row">
              <span>
                {fmt(a.amount)} {a.symbol}
              </span>
              <span>{a.usd === null ? '' : money(Math.round(a.usd * 100) / 100)}</span>
            </div>
          ))}
        </div>
      ))}
      {!!data?.failed.length && <p className="hint">Couldn't check {data.failed.join(', ')} just now.</p>}
    </div>
  );
}

function Deposit({ wallet, what, chain, apiKey }: { wallet: string; what: string; chain: string; apiKey: string }) {
  const [copied, setCopied] = useState(false);
  const [showing, setShowing] = useState(false);
  return (
    <div className="tip-deposit">
      <span>
        Send {what} on <b>{chain}</b> to your Connect wallet:
      </span>
      <div className="tip-address" onMouseEnter={() => setShowing(true)} onMouseLeave={() => setShowing(false)}>
        <code tabIndex={0} title="See what's in this wallet" onClick={() => setShowing(!showing)} onFocus={() => setShowing(true)} onBlur={() => setShowing(false)}>
          {wallet}
        </code>
        <button
          className="btn-quiet"
          onClick={() => navigator.clipboard.writeText(wallet).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), () => {})}
        >
          {copied ? 'Copied' : 'Copy'}
        </button>
        {showing && <WalletCard apiKey={apiKey} solana={chain === 'Solana'} />}
      </div>
      <span className="tip-deposit-warn">
        {chain === 'Solana'
          ? 'This is your Solana address: send Solana tokens only.'
          : `The same address works on every EVM chain, so make sure you send on ${chain}: that's where this treat comes from.`}
        {' '}Hover the address to see your balances.
      </span>
    </div>
  );
}

// Dollars -> the token's smallest units, as a whole-number string
function toUnits(usd: number, price: number, decimals: number): string {
  const tokens = usd / price;
  const shown = Math.min(decimals, 9);
  const base = BigInt(Math.floor(tokens * 10 ** shown));
  return (base * 10n ** BigInt(decimals - shown)).toString();
}

function Tip({ saved, fid, cast, onClose, who, onSpent, onPay, onManage, onReconnect }: { saved: Saved; fid: number; cast?: Cast; onClose: () => void; who: string; onSpent: (usd: number) => void; onPay: (p: Pay) => void; onManage: () => void; onReconnect: () => void }) {

  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState('');
  const hypersnapMade = fid >= 2 ** 32; // only an Ethereum-style wallet: no Solana
  const chains = hypersnapMade ? CHAINS.filter((c) => c.id !== SOLANA) : CHAINS;
  const [chainId, setChainId] = useState(() => (chains.some((c) => c.id === saved.pay?.chainId) ? saved.pay!.chainId : 8453));
  const attempt = useRef<{ what: string; id: string } | null>(null);
  const write = useWrite();
  const [balance, setBalance] = useState<Balance | null>(null);
  const [loading, setLoading] = useState(false);
  const [pick, setPick] = useState<string | null | undefined>(saved.pay?.chainId === chainId ? saved.pay.contract : undefined);
  const left = Math.round(Math.max(0, saved.limit - saved.spent) * 100) / 100;
  const [amount, setAmount] = useState(''); // in the chosen token
  const [note, setNote] = useState('');

  useEffect(() => {
    let live = true;
    setBalance(null);
    setError('');
    setLoading(true);
    api<Balance>('balance', saved.key, { chainId })
      .then(withBrowserPrices)
      .then((b) => live && setBalance(b))
      .catch((e) => live && setError((e as Error).message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [chainId, saved.key]);

  // The token to tip with: your saved pick, else USDC if you have it, else whatever you hold most of
  const assets = balance?.assets ?? [];
  const asset =
    assets.find((a) => pick !== undefined && a.contract === pick) ??
    assets.find((a) => a.symbol === 'USDC' && a.amount > 0) ??
    assets.find((a) => a.amount > 0 && a.price) ??
    assets[0];
  // Start (and restart, when the token changes) at about the last treat's dollar value, so switching
  // tokens never turns "1 USDC" into "1 ETH"
  const startUsd = Math.min(saved.last ?? 1, left);
  useEffect(() => {
    setAmount(tokensWorth(startUsd, asset?.price));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chainId, asset?.contract, !!asset?.price]);
  const tokens = Number(amount) || 0;
  const usd = asset?.price ? Math.round(tokens * asset.price * 100) / 100 : 0; // what counts toward the daily limit
  const sponsored = !!balance?.chain.sponsored;
  const native = balance?.chain.native ?? '';
  const needsGas = !!balance && !sponsored && balance.nativeAmount <= 0;
  const short = !!asset && (asset.amount <= 0 || tokens > asset.amount);

  const send = async () => {
    setError('');
    if (!asset || !balance) return setError('Pick something to pay with.');
    if (!sponsored && balance.nativeAmount <= 0) return setError(`You need some ${native} on ${balance.chain.name} to pay the network fee. A few cents' worth is plenty. Add some above.`);
    if (asset.amount <= 0) return setError(`You don't have any ${asset.symbol} on ${balance.chain.name}. Add some above, or pick another token.`);
    if (!(tokens > 0)) return setError('Pick an amount.');
    if (!asset.price) return setError(`Can't price ${asset.symbol} right now, so it can't count toward your daily limit. Pick another token.`);
    if (!(usd >= 0.01)) return setError(`That's under a cent. Send a little more ${asset.symbol}.`);
    if (usd > left) return setError(left ? `That's over your daily limit. ${money(left)} left today.` : 'You’ve hit your daily limit. Raise it in Manage, or send more tomorrow.');
    if (tokens > asset.amount) return setError(`You have ${fmt(asset.amount)} ${asset.symbol} on ${balance.chain.name}. Add more above, or pick another token.`);
    if (!sponsored && !asset.contract && tokens >= asset.amount * 0.98) return setError(`Leave a little ${native} for the network fee.`);
    setState('sending');
    // Same tip, same id: if an earlier attempt's result was unknown, Connect won't send it twice
    const what = `${fid}:${chainId}:${asset.contract}:${amount}`;
    if (attempt.current?.what !== what) attempt.current = { what, id: crypto.randomUUID() };
    const id = attempt.current.id;
    const pay = { chainId, contract: asset.contract };
    let accepted = false; // Connect has this payment: from here on it's only ever the same one
    try {
      for (let i = 0; i < 8; i++) {
        const r = await api<{ hash?: string; pending?: boolean }>('send', saved.key, { fid, usd, id, chainId, token: asset.contract, amount: unitsOf(amount, asset.decimals), symbol: asset.symbol, decimals: asset.decimals, cast: cast?.hash, note: note.trim() });
        if (r.pending) accepted = true;
        if (!r.pending) {
          attempt.current = null;
          setHash(r.hash ?? null);
          onSpent(usd);
          onPay(pay);
          return setState('sent');
        }
        await new Promise((res) => setTimeout(res, 2500)); // Connect is still setting up their wallet
      }
      throw Object.assign(new Error('Still working on it. Check your Connect history in a minute; trying again sends the same treat, not a second one.'), { unknown: true });
    } catch (e) {
      setState('idle');
      if (definitelyNotSent(e, accepted)) attempt.current = null; // a clear failure: a retry is a new tip
      const m = (e as Error).message;
      setError(m === 'smart-send-off' ? 'Smart Send is off. Turn it on at connect.quid.li, then try again.' : m);
    }
  };

  const explorer = chainId === SOLANA ? `https://solscan.io/tx/${hash}` : chainId === 8453 ? `https://basescan.org/tx/${hash}` : `https://blockscan.com/tx/${hash}`;
  if (state === 'sent')
    return (
      <>
        <div className="tip-icon">🐟</div>
        <h2>{who.startsWith('fid ') ? `Sent ${fmt(tokens)} ${asset?.symbol}` : `Sent ${fmt(tokens)} ${asset?.symbol} to ${who}`}</h2>
        <p className="hint">
          On {balance?.chain.name}{usd ? ` (≈ ${money(usd)})` : ''}, from your Connect wallet.
        </p>
        {hash && (
          <a className="hint" href={explorer} target="_blank" rel="noreferrer noopener">
            View transaction ↗
          </a>
        )}
        <div className="tip-actions tip-share">
          <button className="btn-quiet" onClick={onClose}>
            Done
          </button>
          <button
            className="btn"
            onClick={() => {
              // A reply to the cast you tipped (or a new cast, for a feed credit), ready to edit and post
              const what = `${fmt(tokens)} ${asset?.symbol} (on ${balance?.chain.name})`;
              // Credits read as part of the sentence (on @tabbycats via @quidli); the sender can delete them
              const text = cast ? `🐟 sent you ${what} on @tabbycats via @quidli` : `🐟 sent ${who} ${what} for their feed on @tabbycats via @quidli`;
              onClose();
              write.compose(cast, hash ? `${text}\n${explorer}` : text);
            }}
          >
            {cast ? 'Reply about it' : 'Cast about it'}
          </button>
        </div>
      </>
    );
  return (
    <>
      <div className="tip-icon">🐟</div>
      <h2>{who.startsWith('fid ') ? 'Send a treat' : `Treat ${who}`}</h2>
      <LastTreat saved={saved} fid={fid} />
      {left <= 0 ? (
        <p className="tip-limit-hit">
          You've hit today's {money(saved.limit)} limit.{' '}
          <button className="link" onClick={onManage}>
            Raise it
          </button>{' '}
          or send more tomorrow.
        </p>
      ) : (
        <>
          <TokenAmount value={amount} symbol={asset?.symbol ?? ''} decimals={asset?.decimals ?? 18} onChange={setAmount} label={`Treat amount in ${asset?.symbol ?? 'tokens'}`} />
          <TreatNote value={note} onChange={setNote} />
        </>
      )}

      <div className="tip-pay">
        <span className="tip-pay-label">Pay with</span>
        <select value={chainId} onChange={(e) => (setChainId(Number(e.target.value)), setPick(undefined))} aria-label="Chain">
          {chains.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <select value={asset ? String(asset.contract) : ''} disabled={!assets.length} onChange={(e) => setPick(e.target.value === 'null' ? null : e.target.value)} aria-label="Token">
          {loading && <option>Loading…</option>}
          {assets.map((a) => (
            <option key={String(a.contract)} value={String(a.contract)}>
              {a.symbol} · {fmt(a.amount)}
              {a.price ? ` (${money(Math.round(a.amount * a.price * 100) / 100)})` : ''}
            </option>
          ))}
        </select>
      </div>
      <p className="hint tip-pay-note">
        {/* "≈ $1 + ETH gas": the dollar estimate, and gas in the chain's own coin */}
        {asset?.price && tokens ? `≈ ${money(usd)}` : asset && !asset.price ? `No price for ${asset.symbol} right now` : ''}
        {balance && !sponsored && (balance.nativeAmount > 0 ? ` + ${native} gas` : ` · add ${native} for gas`)}
        {chainId === SOLANA && ' The first treat of a token to an account also costs about 0.002 SOL.'}
      </p>
      {balance?.wallet && asset && (needsGas || short) && (
        <Deposit apiKey={saved.key} wallet={balance.wallet} chain={balance.chain.name} what={needsGas && short && asset.contract ? `${asset.symbol} and some ${native} for fees` : needsGas ? native : asset.symbol} />
      )}
      <p className="hint">
        {money(left)} of your {money(saved.limit)} daily limit left
      </p>
      {error && (
        <p className="error">
          {error} {/key stopped working/.test(error) && <button className="link" onClick={onReconnect}>Set up again</button>}
        </p>
      )}
      <div className="tip-actions">
        <button className="link" onClick={onManage}>
          Manage
        </button>
        {left > 0 && (
          <button className="btn" disabled={state === 'sending'} onClick={send}>
            {state === 'sending' ? 'Sending…' : `Send ${fmt(tokens)} ${asset?.symbol ?? ''}`.trim()}
          </button>
        )}
      </div>
    </>
  );
}

function Manage({ saved, status, onLimit, onBack, onDisconnect }: { saved: Saved; status: Status | null; onLimit: (l: number) => void; onBack: () => void; onDisconnect: () => void }) {
  return (
    <>
      <div className="tip-icon">🐟</div>
      <h2>Treats</h2>
      <p className="hint">
        Connected as {status?.username ? `@${status.username}` : 'your Connect account'}
        {status?.usdc !== null && status?.usdc !== undefined && ` · ${money(status.usdc)} USDC`}
      </p>
      {status?.wallet && <Deposit apiKey={saved.key} wallet={status.wallet} chain="Base" what="USDC (or any token)" />}
      <ReceiveTips saved={saved} />
      <div className="field tip-limit">
        <label>Daily treat limit</label>
        <div className="switch small">
          {LIMITS.map((l) => (
            <button key={l} className={l === saved.limit ? 'on' : ''} onClick={() => onLimit(l)}>
              {money(l)}
            </button>
          ))}
        </div>
      </div>
      <p className="hint">
        <a href={CONNECT} target="_blank" rel="noreferrer noopener">
          Choose where treats to you arrive, see your history, or rotate your key at connect.quid.li ↗
        </a>
      </p>
      <div className="tip-actions">
        <button className="btn-danger" onClick={() => confirm('Turn off treats in this browser?') && onDisconnect()}>
          Disconnect
        </button>
        <button className="btn" onClick={onBack}>
          Back
        </button>
      </div>
    </>
  );
}

// ── Thank everyone who replied ───────────────────────────────────────────────────────
// On your own cast: tip the people who replied, in one go (Connect pays up to 10 people per
// payment, found by their accounts). Everyone's ticked to start; untick anyone you'd rather not.
// Paid on Base, in USDC or another token you hold on Base (plus a little ETH there for the network fee).
const THANKED = 'tabbycats:thanked'; // cast hash -> fids already thanked, so nobody's paid twice

const loadThanked = (): Record<string, number[]> => {
  try {
    return JSON.parse(localStorage.getItem(THANKED) ?? '{}');
  } catch {
    return {};
  }
};
const markThanked = (hash: string, fids: number[]) => {
  const all = loadThanked();
  all[hash] = [...new Set([...(all[hash] ?? []), ...fids])];
  localStorage.setItem(THANKED, JSON.stringify(all));
};

export function ThankButton({ cast }: { cast: Cast }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button title="Treat the accounts that replied, quoted, recast or liked" onClick={() => setOpen(true)}>
        🐟 Treat
      </button>
      {open && createPortal(<ThankModal cast={cast} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

// How someone engaged. Replies and quotes took effort, so they start ticked; recasts and likes
// (where bots gather) start unticked. Someone who did several things is listed once, under the first.
type How = 'replied' | 'quoted' | 'recast' | 'liked';
const HOW: { how: How; label: string; ticked: boolean }[] = [
  { how: 'replied', label: 'Replied', ticked: true },
  { how: 'quoted', label: 'Quoted', ticked: true },
  { how: 'recast', label: 'Recast', ticked: false },
  { how: 'liked', label: 'Liked', ticked: false },
];
interface Replier {
  fid: number;
  text: string;
  how: How;
}

function ThankModal({ cast, onClose }: { cast: Cast; onClose: () => void }) {
  const [saved, setSaved] = useState(load);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tip-modal thank-modal" role="dialog" aria-modal="true" aria-label="Treat every account that engaged" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        {saved ? <Thank saved={saved} cast={cast} onClose={onClose} onSpent={(usd) => { const next = { ...(load() ?? saved), spent: (load() ?? saved).spent + usd }; save(next); setSaved(next); }} /> : <Setup onDone={(s) => (save(s), setSaved(s))} onCancel={onClose} />}
        <PoweredBy />
      </div>
    </div>
  );
}

function ReplierRow({ r, checked, disabled, paid, onToggle }: { r: Replier; checked: boolean; disabled?: boolean; paid?: boolean; onToggle: () => void }) {
  const p = useProfile(r.fid >= 2 ** 32 ? 'hypersnap' : 'farcaster', r.fid);
  return (
    <label className={disabled && !paid ? 'thank-row off' : 'thank-row'} title={disabled && !paid ? "Hasn't set up treats yet (account made on Hypersnap)" : undefined}>
      <input type="checkbox" checked={checked || !!paid} disabled={disabled || paid} onChange={onToggle} />
      {p?.pfp ? <img src={p.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="thank-pfp">🐈</span>}
      <span className="thank-who">
        <b>{p?.username ? `@${p.username}` : p?.display || `fid ${r.fid}`}</b>
        <span>{paid ? 'Sent ✓' : disabled ? "hasn't set up treats yet" : r.how === 'replied' ? r.text || '(a picture or sticker)' : ''}</span>
      </span>
    </label>
  );
}

function Thank({ saved, cast, onClose, onSpent }: { saved: Saved; cast: Cast; onClose: () => void; onSpent: (usd: number) => void }) {
  const write = useWrite();
  const mine = new Set(Object.values(write.accounts).map((a) => a?.fid));
  const [repliers, setRepliers] = useState<Replier[] | null>(null);
  const [canGet, setCanGet] = useState<Set<number>>(new Set());
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [perText, setPerText] = useState(''); // per account, in the chosen token
  const [note, setNote] = useState('');
  const [balance, setBalance] = useState<Balance | null>(null);
  const [pick, setPick] = useState<string | null | undefined>(undefined);
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [sent, setSent] = useState<{ fids: number[]; hashes: string[] }>({ fids: [], hashes: [] });
  const [error, setError] = useState('');
  // Payments whose outcome isn't known yet, kept exactly as sent so a retry repeats them with the
  // same idempotency id (Connect never sends the same id twice), whatever the ticks are now
  type Batch = { id: string; fids: number[]; usd: number; token: string; amount: string };
  const unresolved = useRef<Batch[]>([]);
  const left = Math.round(Math.max(0, saved.limit - saved.spent) * 100) / 100;
  const thanked = loadThanked()[cast.hash] ?? [];

  // Everyone who engaged (both networks), one row per person
  useEffect(() => {
    const id = { fid: cast.fid, hash: cast.hash };
    const nets = ['farcaster', 'hypersnap'] as const;
    Promise.all([
      Promise.all(nets.map((n) => getReplies(n, id, 100).catch(() => [] as Cast[]))),
      getQuoters(cast.hash).catch(() => [] as number[]),
      Promise.all(nets.map((n) => getReactions(n, id).catch(() => []))),
    ]).then(([replyLists, quoters, reactionLists]) => {
      const byFid = new Map<number, Replier>();
      const add = (fid: number, how: How, text = '') => !mine.has(fid) && !byFid.has(fid) && byFid.set(fid, { fid, how, text });
      for (const c of replyLists.flat().sort((a, b) => b.ts - a.ts)) add(c.fid, 'replied', c.text.trim());
      for (const f of quoters) add(f, 'quoted');
      const reactions = reactionLists.flat();
      for (const r of reactions) if (r.kind === 'recast') add(r.fid, 'recast');
      for (const r of reactions) if (r.kind === 'like') add(r.fid, 'liked');
      const all = [...byFid.values()];
      const start = new Set(HOW.filter((h) => h.ticked).map((h) => h.how));
      readyToReceive(all.map((r) => r.fid)).then((ready) => {
        setCanGet(ready);
        setRepliers(all);
        setPicked(new Set(all.filter((r) => start.has(r.how) && !thanked.includes(r.fid) && ready.has(r.fid)).map((r) => r.fid)));
      });
    });
    api<Balance>('balance', saved.key, { chainId: 8453 }).then(withBrowserPrices).then(setBalance, (e) => setError((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cast.hash]);

  const assets = (balance?.assets ?? []).filter((a) => a.contract); // tokens (paying in ETH isn't worth the fuss here)
  const asset = assets.find((a) => pick !== undefined && a.contract === pick) ?? assets.find((a) => a.symbol === 'USDC') ?? assets[0];
  // Only people not yet paid count toward this payment (after a partial failure, a retry pays the rest)
  const toPay = [...picked].filter((f) => !sent.fids.includes(f));
  const count = toPay.length;
  // Start (and restart, when the token changes) at about the last per-account dollar value
  useEffect(() => {
    setPerText(tokensWorth(saved.lastPer ?? 0.25, asset?.price));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset?.contract, !!asset?.price]);
  const perTokens = Number(perText) || 0;
  const per = asset?.price ? Math.round(perTokens * asset.price * 100) / 100 : 0; // per account, in dollars, for the daily limit
  const total = Math.round(per * count * 100) / 100;
  const totalTokens = perTokens * count;
  const sym = asset?.symbol ?? '';

  const send = async () => {
    setError('');
    if (!count) return setError('Tick at least one account.');
    if (!(perTokens > 0)) return setError('Pick an amount.');
    if (!asset?.price) return setError('Pick a token to pay with.');
    if (!(per >= 0.01)) return setError(`That's under a cent each. Send a little more ${asset.symbol}.`);
    if (total > left) return setError(`That's about ${money(total)}, over your daily limit (${money(left)} left). Pick a smaller amount or fewer accounts.`);
    if (balance && balance.nativeAmount <= 0) return setError("You need a little ETH on Base for the network fee (a few cents' worth is plenty). Send some to your Connect wallet, then try again.");
    if (totalTokens > asset.amount) return setError(`You have ${fmt(asset.amount)} ${asset.symbol} on Base. Add more, or pick fewer accounts.`);
    setState('sending');
    const done = [...sent.fids];
    const hashes = [...sent.hashes];
    // First any payments whose outcome wasn't known, exactly as before; then everyone else, with
    // accounts and Hypersnap-made accounts separately, 10 at most per payment
    const retry = unresolved.current.filter((b) => !b.fids.every((f) => done.includes(f)));
    const covered = new Set(retry.flatMap((b) => b.fids));
    const rest = toPay.filter((f) => !covered.has(f));
    const amount = unitsOf(perText, asset.decimals);
    const fresh: Batch[] = [rest.filter((f) => f < 2 ** 32), rest.filter((f) => f >= 2 ** 32)].flatMap((g) =>
      Array.from({ length: Math.ceil(g.length / 10) }, (_, i) => ({ id: crypto.randomUUID(), fids: g.slice(i * 10, i * 10 + 10), usd: per, token: asset.contract!, amount })),
    );
    unresolved.current = retry;
    try {
      for (const b of [...retry, ...fresh]) {
        let accepted = false;
        if (!unresolved.current.includes(b)) unresolved.current.push(b);
        try {
          let r: { hash?: string; pending?: boolean } = { pending: true };
          for (let i = 0; i < 8 && r.pending; i++) {
            if (i) await new Promise((res) => setTimeout(res, 2500)); // Connect is setting up wallets for new people
            r = await api('send', saved.key, { fids: b.fids, usd: b.usd, id: b.id, chainId: 8453, token: b.token, amount: b.amount, symbol: asset.symbol, decimals: asset.decimals, cast: cast.hash, note: note.trim() });
            if (r.pending) accepted = true;
          }
          if (r.pending) throw new Error('Still working on it. Check your Connect history in a minute; trying again sends the same payments, not new ones.');
          if (r.hash) hashes.push(r.hash);
        } catch (e) {
          if (definitelyNotSent(e, accepted)) unresolved.current = unresolved.current.filter((x) => x !== b); // never went out
          throw e;
        }
        unresolved.current = unresolved.current.filter((x) => x !== b);
        done.push(...b.fids);
        markThanked(cast.hash, b.fids);
        onSpent(b.usd * b.fids.length);
        setSent({ fids: [...done], hashes: [...hashes] });
      }
      save({ ...(load() ?? saved), lastPer: per }); // start here next time
      setState('sent');
    } catch (e) {
      setState('idle');
      const m = (e as Error).message;
      setError(m === 'smart-send-off' ? 'Smart Send is off. Turn it on at connect.quid.li, then try again.' : m);
    }
  };

  if (state === 'sent')
    return (
      <>
        <div className="tip-icon">🐟</div>
        <h2>
          Sent {fmt(perTokens)} {sym} each to {sent.fids.length} {sent.fids.length === 1 ? 'account' : 'accounts'}
        </h2>
        <p className="hint">
          {fmt(perTokens * sent.fids.length)} {sym} on Base (≈ {money(Math.round(per * sent.fids.length * 100) / 100)}), from your Connect wallet.
        </p>
        <div className="tip-actions tip-share">
          <button className="btn-quiet" onClick={onClose}>
            Done
          </button>
          <ThankReply fids={sent.fids} each={`${fmt(perTokens)} ${sym} (on Base)`} hash={sent.hashes[0]} cast={cast} onClose={onClose} />
        </div>
      </>
    );

  return (
    <>
      <div className="tip-icon">🐟</div>
      <h2>Treat every account that engaged</h2>
      {!repliers && <p className="hint">Finding who replied, quoted, recast and liked…</p>}
      {repliers && !repliers.length && <p className="hint">No one else has engaged with this cast yet.</p>}
      {repliers && repliers.length > 0 && (
        <>
          <div className="thank-list">
            {HOW.map(({ how, label }) => {
              const group = repliers.filter((r) => r.how === how);
              const pickable = group.filter((r) => canGet.has(r.fid) && !sent.fids.includes(r.fid));
              if (!group.length) return null;
              const allOn = pickable.length > 0 && pickable.every((r) => picked.has(r.fid));
              return (
                <div key={how} className="thank-group">
                  <label className="thank-group-head">
                    <input
                      type="checkbox"
                      checked={allOn}
                      disabled={!pickable.length}
                      onChange={() =>
                        setPicked((s) => {
                          const n = new Set(s);
                          for (const r of pickable) {
                            if (allOn) n.delete(r.fid);
                            else n.add(r.fid);
                          }
                          return n;
                        })
                      }
                    />
                    {label} ({group.length})
                  </label>
                  {group.map((r) => (
              <ReplierRow
                key={r.fid}
                r={r}
                disabled={!canGet.has(r.fid)}
                paid={sent.fids.includes(r.fid)}
                checked={picked.has(r.fid)}
                onToggle={() =>
                  setPicked((s) => {
                    const n = new Set(s);
                    if (n.has(r.fid)) n.delete(r.fid);
                    else n.add(r.fid);
                    return n;
                  })
                }
              />
                  ))}
                </div>
              );
            })}
          </div>
          {thanked.length > 0 && <p className="hint">Accounts you've already treated for this cast start unticked.</p>}
          <div className="thank-per">
            <TokenAmount value={perText} symbol={sym} decimals={asset?.decimals ?? 18} onChange={setPerText} label={`Amount per account in ${sym || 'tokens'}`} />
            <span className="hint">each</span>
          </div>
          <TreatNote value={note} onChange={setNote} />
          <p className="hint">
            {count} {count === 1 ? 'account' : 'accounts'} × {fmt(perTokens)} {sym} = <b>{fmt(totalTokens)} {sym}</b>
            {asset?.price ? ` (≈ ${money(total)})` : ''} on Base · {money(left)} of your daily limit left
          </p>
          {assets.length > 1 && (
            <div className="tip-pay">
              <span className="tip-pay-label">Pay with</span>
              <select value={String(asset?.contract)} onChange={(e) => setPick(e.target.value)} aria-label="Token">
                {assets.map((a) => (
                  <option key={String(a.contract)} value={String(a.contract)}>
                    {a.symbol} · {fmt(a.amount)}
                    {a.price ? ` (${money(Math.round(a.amount * a.price * 100) / 100)})` : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
          {error && <p className="error">{error}</p>}
          <div className="tip-actions">
            <button className="btn-quiet" onClick={onClose}>
              Cancel
            </button>
            {count > 0 && (
              <button className="btn" disabled={state === 'sending'} onClick={send}>
                {state === 'sending' ? 'Sending…' : `Send ${fmt(totalTokens)} ${sym}`.trim()}
              </button>
            )}
          </div>
        </>
      )}
    </>
  );
}

// "Reply about it": a reply on your cast naming everyone you thanked
function ThankReply({ fids, each, hash, cast, onClose }: { fids: number[]; each: string; hash?: string; cast: Cast; onClose: () => void }) {
  const write = useWrite();
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => {
    Promise.all(fids.map((f) => getProfile(f >= 2 ** 32 ? 'hypersnap' : 'farcaster', f).then((p) => p.username, () => undefined))).then((u) =>
      setNames(u.filter((x): x is string => !!x)),
    );
  }, [fids]);
  return (
    <button
      className="btn"
      onClick={() => {
        const who = names.map((n) => `@${n}`).join(' ');
        onClose();
        write.compose(cast, `🐟 thanks for the love! sent ${each} each to ${who} on @tabbycats via @quidli${hash ? `\nhttps://basescan.org/tx/${hash}` : ''}`);
      }}
    >
      Reply about it
    </button>
  );
}

// tabbycats.party/?treats=receive: the link a sender shares with someone who can't receive treats yet
export function ReceiveModal({ onClose }: { onClose: () => void }) {
  const write = useWrite();
  const [saved, setSaved] = useState(load);
  const hs = write.accounts.hypersnap;
  const native = !!hs && hs.fid >= 2 ** 32;
  const farcasterOnly = !native && Object.values(write.accounts).some((a) => a && a.fid < 2 ** 32);
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tip-modal" role="dialog" aria-modal="true" aria-label="Receive treats" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        {farcasterOnly ? (
          <>
            <div className="tip-icon">🐟</div>
            <h2>You're all set</h2>
            <p className="hint">Your account is on both Farcaster and Hypersnap, so treats reach you through Quidli Connect automatically. Sign in at connect.quid.li to see them.</p>
          </>
        ) : !native ? (
          <>
            <div className="tip-icon">🐟</div>
            <h2>Receive treats</h2>
            <p className="hint">Sign in to TabbyCats with Hypersnap first, then open this link again.</p>
            <div className="tip-actions tip-share">
              <button className="btn" onClick={() => (onClose(), write.signIn('hypersnap'))}>
                Sign in with Hypersnap
              </button>
            </div>
          </>
        ) : !saved ? (
          <Setup onDone={(s) => (save(s), setSaved(s))} onCancel={onClose} />
        ) : (
          <>
            <div className="tip-icon">🐟</div>
            <h2>Receive treats</h2>
            <ReceiveTips saved={saved} />
          </>
        )}
        <PoweredBy />
      </div>
    </div>
  );
}

// ── Treats you received (through TabbyCats), for Notifications ─────────────────────────────────
export interface ReceivedTreat {
  from: { fid: number; username: string | null } | null;
  units: string;
  decimals: number | null;
  symbol: string | null;
  chainId: number;
  chain: string | null;
  hash: string | null;
  cast: string | null;
  note?: string | null;
  ts: number;
}

// Only the account itself can read its list: the request is signed with one of its posting keys
// `nudge` changes whenever something new lands in Notifications: a good moment to look for treats too
export function useReceivedTreats(fid?: number, nudge = 0): ReceivedTreat[] {
  const { accounts } = useWrite();
  const account = fid ? Object.values(accounts).find((a) => a?.fid === fid) : undefined;
  const [treats, setTreats] = useState<ReceivedTreat[]>([]);
  useEffect(() => {
    if (!fid || !account) return setTreats([]);
    let live = true;
    const load = async () => {
      const signer = await getSigner(account.signer);
      if (!signer) return;
      const at = new Date().toISOString();
      const sig = await signer.sign(new TextEncoder().encode(`TabbyCats: show the treats sent to account ${fid} (${at})`));
      const hex = (b: Uint8Array) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
      const r = await fetch('/api/tip/received', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fid, signer: hex(signer.pub), at, signature: hex(sig) }) });
      const d = await r.json().catch(() => ({}));
      if (live && Array.isArray(d.treats)) setTreats(d.treats);
    };
    load().catch(() => {});
    // New treats arrive while the tab is open: look again every 2 minutes, and when you come back to the page
    const timer = setInterval(() => document.visibilityState === 'visible' && load().catch(() => {}), 2 * 60 * 1000);
    const onShow = () => document.visibilityState === 'visible' && load().catch(() => {});
    document.addEventListener('visibilitychange', onShow);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [fid, account?.signer, nudge]);
  return treats;
}

// The exact amount, written out (e.g. 250000000000000000 with 18 decimals is 0.25)
export function treatAmount(t: ReceivedTreat): string {
  if (t.decimals === null) return t.units;
  const v = BigInt(t.units);
  const base = 10n ** BigInt(t.decimals);
  const whole = v / base;
  const frac = (v % base).toString().padStart(t.decimals, '0').replace(/0+$/, '').slice(0, 6);
  return `${whole.toLocaleString()}${frac ? `.${frac}` : ''}`;
}

export const treatTxLink = (t: ReceivedTreat) =>
  !t.hash ? null : t.chainId === SOLANA ? `https://solscan.io/tx/${t.hash}` : t.chainId === 8453 ? `https://basescan.org/tx/${t.hash}` : `https://blockscan.com/tx/${t.hash}`;
