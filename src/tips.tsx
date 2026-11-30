// 🐾 Tips with Quidli Connect. You connect your own Connect API key once (Smart Send on), and
// then tipping is one tap: USDC on Base from your Connect wallet to theirs, no signing step.
// The key stays in this browser. TabbyCats's server only passes it along to Connect.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useWrite } from './account';

const STORE = 'tabbycats:tips';
const CONNECT = 'https://connect.quid.li';
const LIMITS = [1, 5, 10, 25];
const AMOUNTS = [0.5, 1, 2, 5];

interface Saved {
  key: string;
  limit: number; // dollars a day, enforced here (Connect keys have no limits of their own)
  day: string;
  spent: number;
}
interface Status {
  username: string | null;
  pfp: string | null;
  farcaster: { fid: number; username: string | null }[];
  usdc: number | null;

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

async function api<T>(path: string, key: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/tip/${path}`, { method: 'POST', headers: { 'x-connect-key': key, 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Try again.');
  return d as T;
}

export function TipButton({ fid, username, className = '' }: { fid: number; username?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const { accounts } = useWrite();
  if (Object.values(accounts).some((a) => a?.fid === fid)) return null; // not yourself
  return (
    <>
      <button className={className} title={`Tip @${username ?? fid} in USDC`} onClick={() => setOpen(true)}>
        🐾 Tip
      </button>
      {open && createPortal(<TipModal fid={fid} username={username} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

function TipModal({ fid, username, onClose }: { fid: number; username?: string; onClose: () => void }) {
  const [saved, setSaved] = useState(load);
  const [view, setView] = useState<'setup' | 'tip' | 'manage'>(saved ? 'tip' : 'setup');
  const [status, setStatus] = useState<Status | null>(null);
  const who = username ? `@${username}` : `fid ${fid}`;

  useEffect(() => {
    fetch('/api/tip/open', { method: 'POST' }).catch(() => {});
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  useEffect(() => {
    if (saved) api<Status>('status', saved.key).then(setStatus, () => setStatus(null));
  }, [saved?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const store = (s: Saved | null) => (save(s), setSaved(s));
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tip-modal" role="dialog" aria-modal="true" aria-label="Tip" onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        {view === 'setup' && <Setup onDone={(s, st) => (store(s), setStatus(st), setView('tip'))} onCancel={onClose} />}
        {view === 'tip' && saved && <Tip saved={saved} status={status} fid={fid} who={who} onSpent={(usd) => store({ ...saved, spent: saved.spent + usd })} onManage={() => setView('manage')} onReconnect={() => (store(null), setView('setup'))} />}
        {view === 'manage' && saved && (
          <Manage
            saved={saved}
            status={status}
            onLimit={(limit) => store({ ...saved, limit })}
            onBack={() => setView('tip')}
            onDisconnect={() => (store(null), setStatus(null), setView('setup'))}
          />
        )}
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
      <div className="tip-icon">🐾</div>
      <h2>Tip with Quidli</h2>
      <p className="hint">Tips are USDC on Base, sent from your Quidli Connect wallet. Set it up once, then every tip is one tap.</p>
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
          <label>Daily tip limit</label>
          <div className="switch small">
            {LIMITS.map((l) => (
              <button key={l} className={l === limit ? 'on' : ''} onClick={() => setLimit(l)}>
                {money(l)}
              </button>
            ))}
          </div>
        </li>
      </ol>
      <p className="tip-fine">
        Your key stays in this browser and is only passed to Connect when you tip. It can spend everything in your Connect wallet, so treat that wallet as a tip jar. Rotate the key at connect.quid.li to cut TabbyCats off anytime, and only ever paste it on tabbycats.party.
      </p>
      <div className="tip-actions">
        <button className="btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button className="btn" onClick={finish}>
          Turn on tipping
        </button>
      </div>
    </>
  );
}

function Tip({ saved, status, fid, who, onSpent, onManage, onReconnect }: { saved: Saved; status: Status | null; fid: number; who: string; onSpent: (usd: number) => void; onManage: () => void; onReconnect: () => void }) {
  const [amount, setAmount] = useState(1);
  const [custom, setCustom] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [hash, setHash] = useState<string | null>(null);
  const [error, setError] = useState('');
  const usd = custom ? Math.round(Number(custom) * 100) / 100 : amount;
  const left = Math.max(0, saved.limit - saved.spent);

  const send = async () => {
    setError('');
    if (!(usd >= 0.01)) return setError('Pick an amount.');
    if (usd > left) return setError(left ? `That's over your daily limit. ${money(left)} left today.` : 'You’ve hit your daily limit. Raise it in Manage, or tip again tomorrow.');
    if (status?.usdc !== null && status?.usdc !== undefined && usd > status.usdc) return setError(`Your Connect wallet has ${money(status.usdc)} USDC. Top it up at connect.quid.li.`);
    setState('sending');
    const id = crypto.randomUUID();
    try {
      for (let i = 0; i < 8; i++) {
        const r = await api<{ hash?: string; pending?: boolean }>('send', saved.key, { fid, usd, id });
        if (!r.pending) {
          setHash(r.hash ?? null);
          onSpent(usd);
          return setState('sent');
        }
        await new Promise((res) => setTimeout(res, 2500)); // Connect is still setting up their wallet
      }
      throw new Error('Still working on it. Check your Connect history in a minute before trying again.');
    } catch (e) {
      setState('idle');
      const m = (e as Error).message;
      setError(m === 'smart-send-off' ? 'Smart Send is off. Turn it on at connect.quid.li, then try again.' : m);
    }
  };

  if (state === 'sent')
    return (
      <>
        <div className="tip-icon">🐾</div>
        <h2>Sent {money(usd)} to {who}</h2>
        <p className="hint">USDC on Base, from your Connect wallet.</p>
        {hash && (
          <a className="hint" href={`https://basescan.org/tx/${hash}`} target="_blank" rel="noreferrer noopener">
            View on Basescan ↗
          </a>
        )}
      </>
    );
  return (
    <>
      <div className="tip-icon">🐾</div>
      <h2>Tip {who}</h2>
      <div className="tip-amounts">
        {AMOUNTS.map((a) => (
          <button key={a} className={!custom && a === amount ? 'on' : ''} onClick={() => (setAmount(a), setCustom(''))}>
            {money(a)}
          </button>
        ))}
        <input className={custom ? 'on' : ''} inputMode="decimal" placeholder="Other" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Other amount in dollars" />
      </div>
      <p className="hint">
        {money(left)} of your {money(saved.limit)} daily limit left
        {status?.usdc !== null && status?.usdc !== undefined && ` · ${money(status.usdc)} USDC in Connect`}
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
        <button className="btn" disabled={state === 'sending'} onClick={send}>
          {state === 'sending' ? 'Sending…' : `Send ${money(usd || 0)}`}
        </button>
      </div>
    </>
  );
}

function Manage({ saved, status, onLimit, onBack, onDisconnect }: { saved: Saved; status: Status | null; onLimit: (l: number) => void; onBack: () => void; onDisconnect: () => void }) {
  return (
    <>
      <div className="tip-icon">🐾</div>
      <h2>Tipping</h2>
      <p className="hint">
        Connected as {status?.username ? `@${status.username}` : 'your Connect account'}
        {status?.usdc !== null && status?.usdc !== undefined && ` · ${money(status.usdc)} USDC`}
      </p>
      <div className="field tip-limit">
        <label>Daily tip limit</label>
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
          Top up, choose where tips to you arrive, or rotate your key at connect.quid.li ↗
        </a>
      </p>
      <div className="tip-actions">
        <button className="btn-danger" onClick={() => confirm('Disconnect tipping from this browser?') && onDisconnect()}>
          Disconnect
        </button>
        <button className="btn" onClick={onBack}>
          Back
        </button>
      </div>
    </>
  );
}
