import { type CSSProperties, createContext, useContext, useEffect, useRef, useState, useLayoutEffect } from 'react';
import { noteCasted } from './badges';
import { countSignin } from './signincount';
import { t } from './i18n';
import { type Cast, type CastId, NETWORKS, type Network, type Profile, farcasterNodeReady, farcasterReachable, getCast, getProfile, peekProfile } from './api';
import { FIRST_NATIVE_FID, writtenOnHypersnap } from './sources';
import { CAST_LIMIT, MAX_EMBEDS, type SignAs, canChooseSigner, castEmbeds, getSignAs, postCast, setSignAs, targetsFor, writerFor } from './write';
import { CastText, LinkCard } from './CastCard';
import { MAX_PHOTOS, isVideoFile, uploadPhoto, uploadVideo } from './upload';
import { type Gif, GifPicker } from './gifs';
import { type Pack, type Sticker, StickerPicker, stickerEmbed } from './stickers';
import { createKey, deleteKey, getSigner, importKey } from './vault';
import { mentionAt, useMentionSuggestions } from './mentions';
import { ChannelPicker, channelAt, useChannelSuggestions } from './channels';
import { type Why, track } from './funnel';
import type { Channel } from './store';

// Phones: open the composer without popping the keyboard; a tap on the box brings it up
const canAutoFocus = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
import { Window } from './Window';

export interface Account {
  fid: number;
  signer: string; // public key of the posting key; the key itself is non-exportable, in the browser's vault
  username?: string;
  expiresAt?: number; // Hypersnap keys expire (ms)
  follow?: true; // a Hypersnap key made with follow permission (keys from before it can't follow)
  farcaster?: boolean; // Hypersnap key confirmed active on Farcaster too (pre-Dec 4 self-approved keys)
}

export type Accounts = Partial<Record<Network, Account>>;

const KEYS: Record<Network, string> = {
  farcaster: 'tabbycats:farcaster-account',
  hypersnap: 'tabbycats:hypersnap-account',
};

export function loadAccounts(): Accounts {
  const out: Accounts = {};
  for (const n of Object.keys(KEYS) as Network[]) {
    try {
      const a = JSON.parse(localStorage.getItem(KEYS[n]) ?? 'null');
      if (a?.fid && (a?.signer || a?.privateKey) && !(a.expiresAt && a.expiresAt < Date.now())) out[n] = a;
    } catch {
      /* ignore */
    }
  }
  return out;
}

// Older versions kept the raw posting key in localStorage. Move any such key into the vault
// (non-exportable) and drop the readable copy. Runs once per key; nobody has to sign in again.
export async function migrateKeys(accounts: Accounts): Promise<Accounts | null> {
  let changed = false;
  const next: Accounts = { ...accounts };
  for (const n of Object.keys(accounts) as Network[]) {
    const legacy = accounts[n] as (Account & { privateKey?: string }) | undefined;
    if (!legacy?.privateKey) continue;
    try {
      const signer = await importKey(legacy.privateKey);
      const { privateKey: _drop, ...rest } = legacy; // eslint-disable-line @typescript-eslint/no-unused-vars
      next[n] = { ...rest, signer };
      saveAccount(n, next[n]!);
      changed = true;
    } catch {
      /* vault unavailable (e.g. private mode); keep working as before */
    }
  }
  return changed ? next : null;
}

/** Delete a signed-out account's key from this browser, unless another network still casts with it */
export function forgetKey(a: Account | undefined, others: (Account | undefined)[] = []) {
  if (a?.signer && !others.some((o) => o?.signer === a.signer)) deleteKey(a.signer);
}

// Signed in with Hypersnap (wallet or recovery phrase), and the account is older than the split: the
// same key is a Farcaster posting key too (Farcaster takes these keys as well). Offer it once, so
// casts can go to both. Nothing new to approve: it's the key they already added.
const ALSO_NO = (fid: number) => `tabbycats:also-farcaster-no:${fid}`;

export function AlsoFarcaster({ accounts, onAdd }: { accounts: Accounts; onAdd: (a: Account) => void }) {
  const hs = accounts.hypersnap;
  const [dismissed, setDismissed] = useState<number | null>(null);
  const eligible = !!hs && !accounts.farcaster && hs.fid < FIRST_NATIVE_FID && hs.farcaster === true && dismissed !== hs.fid && !localStorage.getItem(ALSO_NO(hs.fid));
  if (!eligible || !hs) return null;
  const no = () => {
    try {
      localStorage.setItem(ALSO_NO(hs.fid), '1');
    } catch {
      /* asks again next visit */
    }
    setDismissed(hs.fid);
  };
  return (
    <div className="also-farcaster" role="dialog" aria-label={t('Cast to Farcaster as well')}>
      <span>{t('Your account is on Farcaster too. Cast there as well?')}</span>
      <button className="btn small" onClick={() => onAdd({ ...hs })}>
        {t('Yes')}
      </button>
      <button className="btn small" onClick={no}>
        {t('No')}
      </button>
    </div>
  );
}

export function saveAccount(network: Network, a: Account | null) {
  try {
    if (a) localStorage.setItem(KEYS[network], JSON.stringify(a));
    else localStorage.removeItem(KEYS[network]);
  } catch {
    /* storage blocked: stays signed in for this visit only */
  }
}

export interface WriteApi {
  accounts: Accounts;
  signIn: (network?: Network, why?: Why) => void; // why: what it's for (titles the chooser, counted anonymously)
  compose: (parent?: Cast, text?: string) => void; // text: start the composer with this (e.g. a tip note)
  quote: (cast: Cast) => void; // a new cast with this one attached
  react: (kind: 'like' | 'recast', cast: Cast) => Promise<void>;
}

export const WriteContext = createContext<WriteApi>({
  accounts: {},
  signIn: () => {},
  compose: () => {},
  quote: () => {},
  react: async () => {},
});

export const useWrite = () => useContext(WriteContext);

function Modal({ label, onClose, className = '', children }: { label: string; onClose: () => void; className?: string; children: React.ReactNode }) {
  return (
    <Window label={label} className={className} onClose={onClose}>
      {children}
    </Window>
  );
}

// Pick a network to sign in to.
// What the chooser says it's for, so a sign-in that pops up after tapping Like doesn't feel like an error
const CHOOSER_TITLE: Partial<Record<Why, string>> = {
  like: t('Sign in to like this cast'),
  recast: t('Sign in to recast this'),
  reply: t('Sign in to reply'),
  quote: t('Sign in to quote this cast'),
  follow: t('Sign in to follow'),
  personal: t('Sign in to use your own'),
  link: t('Sign in to join the conversation'),
};

export function SignInChooser({ accounts, why = '', onPick, onClose }: { accounts: Accounts; why?: Why | ''; onPick: (n: Network) => void; onClose: () => void }) {
  return (
    <Modal label={t('Sign in')} onClose={onClose} className="chooser">
      <h2>{(why && CHOOSER_TITLE[why]) || t('Sign in to cast')}</h2>
      <p className="hint">{t('Pick how to sign in. Each gives TabbyCats its own posting key.')}</p>
      <div className="choices">
        <button className="choice" disabled={!!accounts.farcaster} onClick={() => onPick('farcaster')}>
          <span className="net net-farcaster">Farcaster</span>
          <b>{accounts.farcaster ? t('Signed in') : t('Approve in Farcaster')}</b>
          <small>{t('Cast with your Farcaster account.')}</small>
        </button>
        <button className="choice" disabled={!!accounts.hypersnap} onClick={() => onPick('hypersnap')}>
          <span className="net net-hypersnap">Hypersnap</span>
          <b>{accounts.hypersnap ? t('Signed in') : t('Connect your wallet')}</b>
          {/* (A Hypersnap key also works on Farcaster for accounts from before the split: writerFor in write.ts.
              Casts by accounts from before the split reach both networks; accounts made after it stay on their own.) */}
          <small>{t('Cast with your Hypersnap account.')}</small>
        </button>
      </div>
    </Modal>
  );
}

type Step =
  | { kind: 'starting' }
  | { kind: 'waiting'; qr: string; link: string }
  | { kind: 'approved' }
  | { kind: 'error'; message: string };

// Remember an in-flight Farcaster sign-in across mobile app-switches and background tab reloads
// (the Worker's signer-request deadline is 15 min; keep the public key + token here while the
// private key stays safely in IndexedDB).
const FC_PENDING = 'tabbycats:fc-pending';
const FC_PENDING_TTL = 14 * 60 * 1000;
export interface PendingFarcaster {
  token: string;
  key: string;
  link: string;
  started: number;
  why?: Why | '';
}

export function loadPendingFarcaster(): PendingFarcaster | null {
  try {
    const raw = JSON.parse(localStorage.getItem(FC_PENDING) ?? 'null');
    if (
      raw &&
      typeof raw.token === 'string' &&
      typeof raw.key === 'string' &&
      typeof raw.link === 'string' &&
      typeof raw.started === 'number' &&
      Date.now() - raw.started < FC_PENDING_TTL
    ) {
      return raw;
    }
    if (raw) localStorage.removeItem(FC_PENDING);
  } catch {
    /* ignore */
  }
  return null;
}

export function savePendingFarcaster(p: PendingFarcaster | null) {
  try {
    if (p) localStorage.setItem(FC_PENDING, JSON.stringify(p));
    else localStorage.removeItem(FC_PENDING);
  } catch {
    /* storage blocked */
  }
}

async function checkPendingFarcaster(p: PendingFarcaster): Promise<'pending' | 'approved' | 'expired' | Account> {
  if (Date.now() - p.started > FC_PENDING_TTL) {
    savePendingFarcaster(null);
    return 'expired';
  }
  if (!(await getSigner(p.key))) {
    savePendingFarcaster(null);
    return 'expired';
  }
  const r = await fetch(`https://api.farcaster.xyz/v2/signed-key-request?token=${encodeURIComponent(p.token)}`);
  if (r.status === 404) {
    savePendingFarcaster(null);
    return 'expired';
  }
  const req = (await r.json().catch(() => null))?.result?.signedKeyRequest;
  if (req?.state === 'revoked') {
    savePendingFarcaster(null);
    return 'expired';
  }
  if (req?.state === 'completed' && req.userFid) {
    // The key is live onchain now; a slow profile lookup shouldn't undo the sign-in
    const prof = await getProfile('farcaster', req.userFid).catch(() => null);
    countSignin('/api/farcaster-signin', { fid: req.userFid, signer: p.key });
    savePendingFarcaster(null);
    return { fid: req.userFid, signer: p.key, username: prof?.username ?? prof?.display };
  }
  if (req?.state === 'approved') return 'approved';
  return 'pending';
}

// Resumes a Farcaster sign-in automatically when a mobile browser reloads or returns from the
// Farcaster app after the user approved the key.
export function usePendingFarcaster(
  active: boolean,
  onDone: (a: Account, why: Why | '') => void,
  onApproved: () => void,
) {
  const doneRef = useRef(onDone);
  const approvedRef = useRef(onApproved);
  doneRef.current = onDone;
  approvedRef.current = onApproved;
  useEffect(() => {
    if (!active) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let notifiedApproved = false;
    const poll = async () => {
      clearTimeout(timer);
      const p = loadPendingFarcaster();
      if (!live || !p) return;
      try {
        const res = await checkPendingFarcaster(p);
        if (!live) return;
        if (typeof res === 'object') {
          doneRef.current(res, p.why ?? '');
          return;
        }
        if (res === 'expired') return;
        if (res === 'approved' && !notifiedApproved) {
          notifiedApproved = true;
          approvedRef.current();
        }
      } catch {
        /* keep polling */
      }
      if (live) timer = setTimeout(poll, 2500);
    };
    const wake = () => {
      if (document.visibilityState !== 'hidden') poll();
    };
    poll();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => {
      live = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
    };
  }, [active]);
}

export function FarcasterSignIn({ note, why = '', onClose, onDone }: { note?: string; why?: Why | ''; onClose: () => void; onDone: (a: Account) => void }) {
  const [step, setStep] = useState<Step>({ kind: 'starting' });
  const [attempt, setAttempt] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let wake: (() => void) | null = null;
    (async () => {
      try {
        // Reuse a still-valid pending request (e.g. mobile user returned after approving, or reopened sign-in)
        // so we don't mint a duplicate onchain key request.
        let pending = attempt === 0 ? loadPendingFarcaster() : null;
        if (pending && !(await getSigner(pending.key))) {
          savePendingFarcaster(null);
          pending = null;
        }
        if (!pending) {
          savePendingFarcaster(null);
          const key = await createKey(); // non-exportable, kept in the browser's vault
          const res = await fetch('/api/signer-request', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ key }),
          });
          if (!res.ok) throw new Error(t("Couldn't reach Farcaster. Give it a moment and try again."));
          const { token, deeplinkUrl } = await res.json();
          if (!live) return;
          pending = { token, key, link: deeplinkUrl, started: Date.now(), why };
          savePendingFarcaster(pending);
        }
        const activePending = pending;
        const QR = (await import('qrcode')).default; // only when a sign-in QR is shown
        // The QR opens a TabbyCats page that hands off to the app: some Android scanners (Samsung's,
        // Chrome's) won't open a farcaster:// link themselves. The token goes after the #, never to a server.
        const prefix = 'farcaster://signed-key-request?token=';
        const scan = activePending.link.startsWith(prefix) ? `https://tabbycats.party/approve#${activePending.link.slice(prefix.length)}` : activePending.link;
        const qr = await QR.toDataURL(scan, { margin: 1, width: 240, color: { dark: '#2b1700', light: '#fff8ea' } });
        if (!live) return;
        setStep({ kind: 'waiting', qr, link: activePending.link });
        if (attempt === 0) track('fc_qr');
        const poll = async () => {
          clearTimeout(timer);
          if (!live) return;
          try {
            const res = await checkPendingFarcaster(activePending);
            if (!live) return;
            if (typeof res === 'object') {
              done.current(res);
              return;
            }
            if (res === 'expired') {
              setStep({ kind: 'error', message: t('This request wandered off. Try again.') });
              return;
            }
            if (res === 'approved') setStep({ kind: 'approved' });
          } catch {
            /* keep polling */
          }
          if (live) timer = setTimeout(poll, 2000);
        };
        wake = () => {
          if (document.visibilityState !== 'hidden') poll();
        };
        document.addEventListener('visibilitychange', wake);
        window.addEventListener('focus', wake);
        // Check right away (in case we reused a request the user already approved), then every 2s
        timer = setTimeout(poll, attempt === 0 && Date.now() - activePending.started > 2000 ? 0 : 2000);
      } catch (e) {
        if (live) setStep({ kind: 'error', message: (e as Error).message });
      }
    })();
    return () => {
      live = false;
      clearTimeout(timer);
      if (wake) {
        document.removeEventListener('visibilitychange', wake);
        window.removeEventListener('focus', wake);
      }
    };
  }, [attempt, why]);

  return (
    <Modal label={t('Sign in with Farcaster')} onClose={onClose}>
      <h2>{t('Sign in with Farcaster')}</h2>
      {note && <p className="signin-note">{note}</p>}
      {step.kind === 'starting' && <p className="hint">{t('Stretching… preparing your request')}</p>}
      {step.kind === 'waiting' && (
        <>
          <p>{t("Scan with your phone's camera and approve TabbyCats in the Farcaster app.")}</p>
          <img className="qr" src={step.qr} alt={t('QR code to approve TabbyCats in Farcaster')} />
          <a className="btn" href={step.link}>
            {t('On your phone? Open Farcaster')}
          </a>
          <p className="hint">
            {t("TabbyCats gets a key that can cast as you. It can't move your account or funds, and you can remove it any time in Farcaster's settings under Connected apps.")}
          </p>
        </>
      )}
      {step.kind === 'approved' && <p>{t('Approved! Purring along while Farcaster confirms… just a few seconds.')}</p>}
      {step.kind === 'error' && (
        <>
          <p className="error">{step.message}</p>
          <button className="btn" onClick={() => setAttempt(attempt + 1)}>
            {t('Try again')}
          </button>
        </>
      )}
    </Modal>
  );
}

// Wallet apps that open a WalletConnect link directly (their universal links); any other wallet gets the plain wc: link
interface WalletApp {
  name: string;
  link: (uri: string) => string;
  open: string;
}
const WALLET_APPS: WalletApp[] = [
  { name: 'Rainbow', link: (u) => `https://rnbwapp.com/wc?uri=${encodeURIComponent(u)}`, open: 'https://rnbwapp.com/wc' },
  { name: 'MetaMask', link: (u) => `https://metamask.app.link/wc?uri=${encodeURIComponent(u)}`, open: 'https://metamask.app.link/wc' },
  { name: 'Trust', link: (u) => `https://link.trustwallet.com/wc?uri=${encodeURIComponent(u)}`, open: 'https://link.trustwallet.com/wc' },
  { name: 'Zerion', link: (u) => `https://wallet.zerion.io/wc?uri=${encodeURIComponent(u)}`, open: 'https://wallet.zerion.io/wc' },
];
const phone = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

export function HypersnapSignIn({ note, onClose, onDone }: { note?: string; onClose: () => void; onDone: (a: Account) => void }) {
  const [phrase, setPhrase] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [usePhrase, setUsePhrase] = useState(false);
  const [wallet, setWallet] = useState(false);
  useEffect(() => {
    import('./hypersnap').then((m) => setWallet(m.hasWallet()));
  }, []);
  // Count words the way the unlock reads them: numbers, commas and line breaks don't count
  const words = phrase.toLowerCase().replace(/[^a-z]+/g, ' ').trim().split(' ').filter(Boolean).length;
  const rightLength = [12, 15, 18, 21, 24].includes(words);

  // Where the Hypersnap step stalls (anonymous counters, see funnel.ts): the wallet connected, or how it failed
  const stepper = (via: 'wallet' | 'wc' | 'phrase') => {
    let counted = false;
    return (m: string) => {
      if (m === 'Finding your account…' && !counted) (counted = true), track('hs_connected', via);
      setBusy(m);
    };
  };
  const failed = (via: 'wallet' | 'wc' | 'phrase', e: unknown) => {
    const m = (e as Error)?.message ?? '';
    track(/^No Hypersnap account/.test(m) ? 'hs_no_account' : /declined|rejected the request|user rejected/i.test(m) ? 'hs_declined' : 'hs_failed', via);
  };

  const finish = async (key: { fid: number; signer: string; expiresAt: number; follow?: true; farcaster?: boolean }) => {
    // The key is live now; a slow profile lookup shouldn't undo the sign-in
    const p = await getProfile('hypersnap', key.fid).catch(() => null);
    onDone({ ...key, username: p?.username ?? p?.display });
  };

  // No wallet in this browser (a phone, the home-screen app): connect a wallet app through WalletConnect
  const [wcUri, setWcUri] = useState('');
  const [wcQr, setWcQr] = useState('');
  const [wcApp, setWcApp] = useState<WalletApp | null>(null);
  const connect = async () => {
    if (busy) return;
    setError('');
    setBusy(t('Connecting…'));
    try {
      const m = await import('./hypersnap');
      if (wallet) await finish(await m.connectWalletHypersnap(stepper('wallet')));
      else
        await finish(
          await m.connectWalletConnectHypersnap(stepper('wc'), async (uri) => {
            track('hs_wc_shown', 'wc');
            setWcUri(uri);
            if (!phone) setWcQr(await (await import('qrcode')).default.toDataURL(uri, { margin: 1, width: 220, color: { dark: '#2b1700', light: '#fff8ea' } }));
          }),
        );
    } catch (e) {
      failed(wallet ? 'wallet' : 'wc', e);
      setError((e as Error).message);
      setBusy('');
    } finally {
      setWcUri('');
      setWcQr('');
    }
  };

  const unlock = async () => {
    if (busy) return;
    if (!rightLength) {
      setError(t('Recovery phrases are 12 or 24 words. This has {n}.', { n: words }));
      return;
    }
    setError('');
    setBusy(t('Checking your phrase…'));
    try {
      const { unlockHypersnap } = await import('./hypersnap');
      await finish(await unlockHypersnap(phrase, stepper('phrase'), () => setPhrase(''))); // forgotten as soon as it's been used
    } catch (e) {
      failed('phrase', e);
      setError((e as Error).message);
      setBusy('');
    }
  };

  return (
    <Modal label={t('Sign in to Hypersnap')} onClose={onClose} className="unlock">
      <h2>{t('Sign in to Hypersnap')}</h2>
      {note && <p className="signin-note">{note}</p>}
      {!usePhrase ? (
        <>
          <p>{t('Connect the wallet that owns your account. No gas.')}</p>
          <div className="unlock-foot wallet-first">
            <button className="btn" disabled={!!busy} onClick={connect}>
              {(busy && t(busy)) || t('Connect wallet')}
            </button>
          </div>
          {busy === 'Finding your account…' && <p className="hint">{t('This can take up to 30 seconds.')}</p>}
          {!wallet && !busy && <p className="hint">{t(phone ? 'Opens your wallet app (Rainbow, MetaMask…) to approve.' : 'Scan a QR with your wallet app (Rainbow, MetaMask…) to approve.')}</p>}
          {wcUri && !phone && wcQr && (
            <div className="wc-pick">
              <img className="qr" src={wcQr} alt={t('QR code to connect your wallet app')} />
              <p className="hint">{t('Scan it with your wallet app.')}</p>
            </div>
          )}
          {wcUri && phone && (
            <div className="wc-pick">
              <p className="hint">{t('Open your wallet:')}</p>
              <div className="wc-apps">
                {WALLET_APPS.map((w) => (
                  <a key={w.name} className="btn-quiet" href={w.link(wcUri)} onClick={() => setWcApp(w)}>
                    {w.name}
                  </a>
                ))}
                <a className="btn-quiet" href={wcUri} onClick={() => setWcApp(null)}>
                  {t('Other wallet')}
                </a>
              </div>
            </div>
          )}
          {busy && phone && wcApp && (
            <a className="link quiet" href={wcApp.open}>
              {t('Open {name} to approve', { name: wcApp.name })}
            </a>
          )}
          {/* the phrase still works, but it's not the way we point people */}
          <button className="link quiet phrase-alt" disabled={!!busy} onClick={() => (setUsePhrase(true), setError(''))}>
            {t('or use your recovery phrase')}
          </button>
        </>
      ) : (
        <>
          <p>{t("Enter your account's recovery phrase.")}</p>
          <textarea
            value={phrase}
            onChange={(e) => setPhrase(e.target.value)}
            placeholder={t('12 or 24 words, separated by spaces')}
            rows={3}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={!!busy}
            aria-label={t('Recovery phrase')}
          />
          {busy === 'Finding your account…' && <p className="hint">{t('This can take up to 30 seconds.')}</p>}
          <div className="unlock-foot">
            <span className="hint">
              {words ? `${words === 1 ? t('{n} word', { n: words }) : t('{n} words', { n: words })}${rightLength ? ' ✓' : ''}` : ''}{' '}
              <button className="link" disabled={!!busy} onClick={() => (setUsePhrase(false), setPhrase(''), setError(''))}>
                {t('Connect a wallet instead')}
              </button>
            </span>
            <button className="btn" disabled={!!busy || !words} onClick={unlock}>
              {(busy && t(busy)) || t('Unlock')}
            </button>
          </div>
        </>
      )}
      {error && <p className="error">{error}</p>}
      <ul className="unlock-promises">
        {usePhrase ? (
          <li>{t('🔒 Used once in this browser, then forgotten. Never saved or sent.')}</li>
        ) : (
          <li>{t('🔒 Your wallet only approves a posting key. TabbyCats never sees its keys.')}</li>
        )}
        <li>{t('⏳ The key can cast, reply, like, recast and follow for 90 days. Nothing else.')}</li>
        <li>{t('📊 We only note your account number and sign-in date.')}</li>
        <li>{t('🐾 Open source.')}</li>
      </ul>
    </Modal>
  );
}

const COMPOSER_EMOJI = [
  '😺', '😸', '😹', '😻', '😼', '😽', '🙀', '😿', '😾', '🐈', '🐈‍⬛', '🐾',
  '😂', '🤣', '😊', '😍', '🥰', '😘', '😎', '🤔', '🫠', '🥲', '😭', '😤',
  '🙏', '👏', '🙌', '👀', '🫡', '🤝', '💪', '👋', '🫰', '✌️', '👍', '👎',
  '❤️', '🧡', '💛', '💜', '🔥', '✨', '⭐', '🎉', '💯', '✅', '❌', '⚡',
  '🚀', '🌊', '⛩️', '🎩', '🪙', '💸', '📈', '📉', '🧠', '🛠️', '☕', '🍿',
];

// Phones already have an emoji key on the keyboard; desktops get the quick grid plus the
// shortcut for the system picker (pages can't open it themselves).
const isTouch = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;
function systemEmojiShortcut(): string | null {
  const platform = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform || navigator.platform || '';
  if (/mac/i.test(platform)) return 'Ctrl + ⌘ + Space';
  if (/win/i.test(platform)) return 'Win + .';
  return null;
}

function useCastAuthor(cast?: Cast): Profile | undefined {
  const net: Network | undefined = cast ? (cast.fid >= FIRST_NATIVE_FID ? 'hypersnap' : cast.network) : undefined;
  const [p, setP] = useState<Profile | undefined>(() => (cast && net ? peekProfile(net, cast.fid) : undefined));
  useEffect(() => {
    if (!cast || !net) return setP(undefined);
    const cached = peekProfile(net, cast.fid);
    if (cached) return setP(cached);
    let live = true;
    getProfile(net, cast.fid).then((got) => live && setP(got), () => {});
    return () => {
      live = false;
    };
  }, [net, cast?.fid]);
  return p;
}

export function Composer({
  accounts,
  parent,
  replyNetwork,
  initialText,
  quote,
  onClose,
  onSent,
}: {
  accounts: Accounts;
  parent?: Cast;
  quote?: Cast; // quote this cast: it's attached below your text
  replyNetwork?: Network; // replies go to the network chosen for the cast
  initialText?: string;
  onClose: () => void;
  onSent: (note?: string, unreached?: { name: string; reply: CastId }) => void;
}) {
  const parentProfile = useCastAuthor(parent);
  const quoteProfile = useCastAuthor(quote);
  const parentWho = parent ? (parentProfile?.username ? `@${parentProfile.username}` : parentProfile?.display || `fid ${parent.fid}`) : '';
  const quoteWho = quoteProfile?.username ? `@${quoteProfile.username}` : quoteProfile?.display || undefined;
  const available = (Object.keys(NETWORKS) as Network[]).filter((n) => accounts[n]);
  const [network, setNetwork] = useState<Network>(replyNetwork ?? (accounts.farcaster ? 'farcaster' : available[0]));
  const [text, setText] = useState(initialText ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const limit = CAST_LIMIT;
  const bytes = new TextEncoder().encode(text).length;
  const account = writerFor(accounts, network)!; // a Hypersnap key can also write to Farcaster (pre-split accounts)
  const { signIn } = useWrite();
  // Where this goes: a reply goes where its cast lives; when both sign-ins are the same account, it goes to both.
  // Feeds don't always know every network a cast is on (older casts are loaded from one), so check
  // the other networks you're signed in to before replying.
  const [parentOn, setParentOn] = useState<Network[]>(() =>
    parent ? (parent.on ?? [parent.network]).filter((n) => !(n === 'farcaster' && parent.fid >= FIRST_NATIVE_FID)) : [],
  );
  useEffect(() => {
    if (!parent) return;
    let live = true;
    const missing = (['farcaster', 'hypersnap'] as Network[]).filter(
      (n) => !(n === 'farcaster' && parent.fid >= FIRST_NATIVE_FID) && writerFor(accounts, n) && !parentOn.includes(n),
    );
    if (!missing.length) return;
    (async () => {
      if (missing.includes('farcaster')) await farcasterNodeReady();
      const found = await Promise.all(
        missing.map((n) =>
          n === 'farcaster' && parent.fid < 2 ** 32 && !farcasterReachable()
            ? Promise.resolve(n)
            : getCast(n, { fid: parent.fid, hash: parent.hash }).then(
                (c) => (c ? n : null),
                () => (n === 'farcaster' && parent.fid < 2 ** 32 ? n : null),
              ),
        ),
      );
      if (live && found.some(Boolean)) setParentOn((on) => [...new Set([...on, ...(found.filter(Boolean) as Network[])])]);
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parent?.hash]);
  const targets = targetsFor(accounts, parent ? parentOn : (['farcaster', 'hypersnap'] as Network[]), network); // new casts: everywhere you can write
  const everywhere = targets.length > 1;

  // @mention autocomplete
  const box = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  // @ suggests accounts, / suggests channels (both start a word; "and/or" and links don't count)
  const at = mentionAt(text, caret);
  const slash = at ? null : channelAt(text, caret);
  const open = at ? (dismissed !== at.start ? at : null) : slash && dismissed !== slash.start ? slash : null;
  const people = useMentionSuggestions(at && open ? open.query : null, network, account.fid);
  const channelSuggestions = useChannelSuggestions(slash && open ? open.query : null);
  type Suggest = { key: string; insert: string; label: string; sub?: string; img?: string; dot: string };
  const suggestions: Suggest[] = at
    ? people.map((x) => ({ key: x.username, insert: `@${x.username}`, label: `@${x.username}`, sub: x.display, img: x.pfp, dot: '🐈' }))
    : channelSuggestions.map((c) => ({ key: c.id, insert: `/${c.id}`, label: `/${c.id}`, sub: c.name && c.name.toLowerCase() !== c.id ? c.name : undefined, img: c.image || undefined, dot: '📺' }));
  const showList = !!open && suggestions.length > 0;
  useEffect(() => setPicked(0), [open?.query]);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const [stickerOpen, setStickerOpen] = useState(false);
  const [channel, setChannel] = useState<Channel>(); // new casts only: replies stay in their thread
  const [channelOpen, setChannelOpen] = useState(false);
  // One picker at a time: opening one closes the others; tapping the open one closes it
  const togglePanel = (which: 'emoji' | 'gif' | 'sticker' | 'channel') => {
    const isOpen = { emoji: emojiOpen, gif: gifOpen, sticker: stickerOpen, channel: channelOpen }[which];
    setEmojiOpen(which === 'emoji' && !isOpen);
    setGifOpen(which === 'gif' && !isOpen);
    setStickerOpen(which === 'sticker' && !isOpen);
    setChannelOpen(which === 'channel' && !isOpen);
  };
  // Where the emoji / GIF / sticker / channel panel fits: above the buttons if there's room under the
  // window's title, otherwise below them (over the page), never resizing the window
  const bodyRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [popPlace, setPopPlace] = useState<{ below: boolean; max: number }>({ below: false, max: 360 });
  const popOpen = channelOpen || gifOpen || stickerOpen || emojiOpen;
  useLayoutEffect(() => {
    if (!popOpen) return;
    const place = () => {
      const foot = footRef.current;
      const modal = foot?.closest('.modal');
      if (!foot || !modal) return;
      const f = foot.getBoundingClientRect();
      const title = modal.querySelector('h2')?.getBoundingClientRect();
      const above = f.top - 8 - (title ? title.bottom + 8 : modal.getBoundingClientRect().top + 8);
      const below = window.innerHeight - f.bottom - 12;
      const want = 360;
      setPopPlace(above >= Math.min(want, 260) || above >= below ? { below: false, max: Math.max(160, Math.min(want, above)) } : { below: true, max: Math.max(160, Math.min(want, below)) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [popOpen]);

  // Keep @mention / channel suggestions floating outside the scrollable body, anchored to the text box
  const [listPos, setListPos] = useState<{ top?: number; bottom?: number; left: number; width: number; max: number } | null>(null);
  useLayoutEffect(() => {
    if (!showList) {
      setListPos(null);
      return;
    }
    const place = () => {
      const ta = box.current;
      const modal = ta?.closest('.modal');
      if (!ta || !modal) return;
      const t = ta.getBoundingClientRect();
      const b = bodyRef.current?.getBoundingClientRect();
      if (b && (t.bottom <= b.top || t.top >= b.bottom)) {
        setListPos(null);
        return;
      }
      const m = modal.getBoundingClientRect();
      const topEdge = b ? Math.max(t.top, b.top) : t.top;
      const bottomEdge = b ? Math.min(t.bottom, b.bottom) : t.bottom;
      const below = window.innerHeight - bottomEdge - 12;
      const above = topEdge - 12;
      const left = t.left - m.left;
      const width = t.width;
      if (below >= 160 || below >= above) {
        setListPos({ top: bottomEdge - m.top + 4, left, width, max: Math.max(120, Math.min(240, below)) });
      } else {
        setListPos({ bottom: m.bottom - topEdge + 4, left, width, max: Math.max(120, Math.min(240, above)) });
      }
    };
    place();
    const body = bodyRef.current;
    body?.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    return () => {
      body?.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [showList]);

  // A tap anywhere outside the buttons and the panel (the text box included) closes it; so does Escape,
  // before it would close the window
  useEffect(() => {
    if (!popOpen) return;
    const closeAll = () => (setEmojiOpen(false), setGifOpen(false), setStickerOpen(false), setChannelOpen(false));
    const onDown = (e: PointerEvent) => {
      if (!footRef.current?.contains(e.target as Node)) closeAll();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      closeAll();
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [popOpen]);

  const [signAs, setSignAsState] = useState<SignAs>(getSignAs); // re-renders the targets when changed

  // Photos upload as soon as they're attached, so Cast is quick
  type Photo = { id: number; preview: string; url?: string; host?: string; error?: string; video?: true };
  const [photos, setPhotos] = useState<Photo[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const nextPhoto = useRef(0);
  // A quoted cast takes one of the cast's attachments
  const maxPhotos = MAX_PHOTOS - (quote ? 1 : 0);
  const addPhotos = (files: File[]) => {
    const room = maxPhotos - photos.length;
    const images = files.filter((f) => f.type.startsWith('image/') || isVideoFile(f));
    if (!images.length) return;
    if (room <= 0) return setError(t('Up to {n} photos or videos per cast', { n: maxPhotos }));
    setError('');
    for (const file of images.slice(0, room)) {
      const id = nextPhoto.current++;
      const video = isVideoFile(file);
      setPhotos((p) => [...p, { id, preview: URL.createObjectURL(file), ...(video ? { video: true as const } : {}) }]);
      (video ? uploadVideo : uploadPhoto)(file).then(
        (r) => setPhotos((p) => p.map((x) => (x.id === id ? { ...x, ...r } : x))),
        (e) => setPhotos((p) => p.map((x) => (x.id === id ? { ...x, error: (e as Error).message } : x))),
      );
    }
  };
  // A GIF is attached by its Tenor link: nothing to upload
  const addGif = (g: Gif) => {
    if (photos.length >= maxPhotos) return setError(t('Up to {n} photos or GIFs per cast', { n: maxPhotos }));
    setPhotos((p) => [...p, { id: nextPhoto.current++, preview: g.preview, url: g.url, host: 'Tenor' }]);
    setGifOpen(false);
  };
  // A sticker is attached by its image link plus the sticker marker: nothing to upload
  const addSticker = (s: Sticker, pack: Pack) => {
    if (photos.length >= maxPhotos) return setError(t('Up to {n} photos, GIFs or stickers per cast', { n: maxPhotos }));
    setPhotos((p) => [...p, { id: nextPhoto.current++, preview: s.url, url: stickerEmbed(s, pack), host: pack.name }]);
    setStickerOpen(false);
  };
  const removePhoto = (id: number) =>
    setPhotos((p) => {
      const gone = p.find((x) => x.id === id);
      if (gone?.preview.startsWith('blob:')) URL.revokeObjectURL(gone.preview);
      return p.filter((x) => x.id !== id);
    });
  const uploading = photos.some((p) => !p.url && !p.error);
  const ready = photos.filter((p) => p.url).map((p) => p.url!);

  // Links in the text get a preview card (once you pause typing, so half-typed links don't flash)
  const [settled, setSettled] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setSettled(text), 700);
    return () => clearTimeout(id);
  }, [text]);
  const [removedLinks, setRemovedLinks] = useState<Set<string>>(new Set());
  const photoSlots = photos.filter((p) => !p.error).length;
  const slots = MAX_EMBEDS - (quote ? 1 : 0); // a quoted cast takes one of the cast's attachments
  const linkCards = castEmbeds(settled, [], removedLinks).slice(0, Math.max(0, slots - photoSlots));
  const canSend = !busy && !uploading && (!!text.trim() || ready.length > 0 || !!quote) && bytes <= limit;

  const insert = (snippet: string) => {
    const el = box.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const next = text.slice(0, start) + snippet + text.slice(end);
    const pos = start + snippet.length;
    setText(next);
    setCaret(pos);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(pos, pos);
    });
  };
  const choose = (insert: string) => {
    if (!open) return;
    const next = text.slice(0, open.start) + insert + ' ' + text.slice(caret);
    const pos = open.start + insert.length + 1;
    setText(next);
    setCaret(pos);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(pos, pos);
    });
  };

  const send = async () => {
    if (!canSend) return;
    setBusy(true);
    setError('');
    try {
      const attached = castEmbeds(text, ready, removedLinks).slice(0, slots);
      const sent = await postCast(targets, text, parent ? { fid: parent.fid, hash: parent.hash } : undefined, quote ? [...attached, { fid: quote.fid, hash: quote.hash }] : attached, channel?.url);
      const missed = targets.filter((tg) => !sent.posted.includes(tg.network)).map((tg) => NETWORKS[tg.network].label);
      // Old cheat codes, cast from TabbyCats, unlock NINE LIVES for one session 😼
      // the word anywhere in the cast, any case ("iddqd 😼", "trying IDKFA"), but not inside other words or links
      if (/(^|[^\p{L}\p{N}_/.])(iddqd|idkfa)(?![\p{L}\p{N}_])/iu.test(text)) window.dispatchEvent(new Event('tabbycats:iddqd'));
      noteCasted(targets, sent);
      // Say why, in the network's own words, so a miss can be understood (and reported)
      const why = sent.failed[0]?.error.replace(/^[^:]*rejected it:\s*/, '').trim();
      // A reply to someone who writes from a Hypersnap app, sent from a Farcaster sign-in only: Hypersnap doesn't
      // know TabbyCats' Farcaster keys (added after the split), so they won't see it there. Say so, with a way to fix it.
      const unreached =
        parent && !missed.length && !accounts.hypersnap && sent.posted.includes('farcaster') && !sent.posted.includes('hypersnap') && writtenOnHypersnap(parent)
          ? { name: parentProfile?.username ?? parentProfile?.display ?? String(parent.fid), reply: { fid: targets[0].account.fid, hash: sent.hash } }
          : undefined;
      onSent(missed.length ? t('Sent, but not to {networks} this time', { networks: missed.join(t(' or ')) }) + (why ? ` (${why})` : '') : undefined, unreached);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Modal label={parent ? t('Reply') : quote ? t('Quote cast') : t('New cast')} onClose={onClose} className="composer">
      <h2>{parent ? t('Reply to {who}', { who: parentWho }) : quote ? (quoteWho ? t('Quote {who}', { who: quoteWho }) : t('Quote cast')) : t('New cast')}</h2>
      <div className="composer-body" ref={bodyRef}>
        {parent && (
          <blockquote className="quote">
            <CastText cast={parent} />
          </blockquote>
        )}
        <div className="composer-box">
          <textarea
            ref={box}
            autoFocus={canAutoFocus}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onPaste={(e) => {
              const files = [...e.clipboardData.files];
              if (files.some((f) => f.type.startsWith('image/') || isVideoFile(f))) {
                e.preventDefault();
                addPhotos(files);
              }
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const files = [...e.dataTransfer.files];
              if (files.length) {
                e.preventDefault();
                addPhotos(files);
              }
            }}
            onKeyDown={(e) => {
              if (showList) {
                if (e.key === 'ArrowDown') return e.preventDefault(), setPicked((picked + 1) % suggestions.length);
                if (e.key === 'ArrowUp') return e.preventDefault(), setPicked((picked - 1 + suggestions.length) % suggestions.length);
                if (e.key === 'Enter' || e.key === 'Tab') return e.preventDefault(), choose(suggestions[picked].insert);
                if (e.key === 'Escape') return e.stopPropagation(), setDismissed(open!.start);
              }
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send();
            }}
            placeholder={parent ? t('Write your reply…') : quote ? t('Add your take…') : t('What has your whiskers twitching?')}
            rows={5}
            aria-autocomplete="list"
          />
        </div>
        {photos.length > 0 && (
          <div className="composer-photos" style={{ '--photos': photos.length } as CSSProperties}>
            {photos.map((p) => (
              <figure key={p.id} className={p.error ? 'failed' : p.url ? '' : 'loading'}>
                {p.video ? <video src={p.preview} muted playsInline preload="metadata" /> : <img src={p.preview} alt="" />}
                {p.video && <span className="photo-video" aria-hidden="true">▶</span>}
                <button className="photo-remove" aria-label={p.video ? t('Remove video') : t('Remove photo')} onClick={() => removePhoto(p.id)}>
                  ×
                </button>
                <figcaption>{p.error ? t(p.error) : p.url ? t('via {host}', { host: p.host ?? '' }) : t('Uploading…')}</figcaption>
              </figure>
            ))}
          </div>
        )}
        {quote && (
          <blockquote className="quote quote-attached">
            <b>{quoteWho ?? t('Quoted cast')}</b>
            <CastText cast={quote} />
          </blockquote>
        )}
        {linkCards.length > 0 && (
          <div className="composer-links">
            {linkCards.map((url) => {
              let host = url;
              try {
                host = new URL(url).hostname.replace(/^www\./, '');
              } catch {
                /* keep raw */
              }
              return (
                <div key={url} className="composer-link">
                  <LinkCard url={url} host={host} />
                  <button className="photo-remove" aria-label={t('Remove link preview')} onClick={() => setRemovedLinks((r) => new Set(r).add(url))}>
                    ×
                  </button>
                </div>
              );
            })}
          </div>
        )}
        {channel && !parent && (
          <div className="composer-channel">
            <span className="hint">{t('In')}</span>
            {channel.image ? <img src={channel.image} alt="" referrerPolicy="no-referrer" /> : <span>📺</span>}
            <b>/{channel.id}</b>
            <button aria-label={t("Don't cast in /{id}", { id: channel.id })} title={t('Remove channel')} onClick={() => setChannel(undefined)}>
              ×
            </button>
          </div>
        )}
      </div>
      {showList && listPos && (
        <ul
          className="mention-list composer-mentions"
          role="listbox"
          aria-label={at ? t('Mention suggestions') : t('Channel suggestions')}
          style={{ top: listPos.top, bottom: listPos.bottom, left: listPos.left, width: listPos.width, maxHeight: listPos.max }}
        >
          {suggestions.map((s, i) => (
            <li key={s.key}>
              <button
                role="option"
                aria-selected={i === picked}
                className={i === picked ? 'on' : ''}
                onMouseDown={(e) => {
                  e.preventDefault(); // keep the cursor in the box
                  choose(s.insert);
                }}
              >
                {s.img ? <img src={s.img} alt="" referrerPolicy="no-referrer" /> : <span className="mention-dot">{s.dot}</span>}
                <b>{s.label}</b>
                {s.sub && <span>{s.sub}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-foot" ref={footRef}>
        {/* Pickers float above the buttons, over the text box, so the window keeps its size */}
        {(channelOpen || gifOpen || stickerOpen || emojiOpen) && (
          <div className={`composer-pop ${popPlace.below ? 'below' : 'above'}`} style={{ maxHeight: popPlace.max }} ref={popRef}>
      {channelOpen && (
        <div className="composer-channels">
          <ChannelPicker
            onPick={(c) => {
              setChannel(c);
              setChannelOpen(false);
            }}
          />
        </div>
      )}
      {gifOpen && <GifPicker onPick={addGif} onClose={() => setGifOpen(false)} />}
      {stickerOpen && <StickerPicker onPick={addSticker} onClose={() => setStickerOpen(false)} />}
      {emojiOpen && (
        <div className="emoji-picker-wrap">
        <div className="emoji-picker" role="listbox" aria-label={t('Emoji')}>
          {COMPOSER_EMOJI.map((e) => (
            <button
              key={e}
              onMouseDown={(ev) => {
                ev.preventDefault(); // keep the cursor where it was
                insert(e);
              }}
            >
              {e}
            </button>
          ))}
        </div>
        {systemEmojiShortcut() && <p className="hint emoji-more">{t('More emoji: {keys}', { keys: systemEmojiShortcut() ?? '' })}</p>}
        </div>
      )}
          </div>
        )}
        {!isTouch() && <button
          className={`emoji-toggle ${emojiOpen ? 'on' : ''}`}
          title={t('Emoji')}
          aria-label={t('Emoji')}
          aria-expanded={emojiOpen}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            togglePanel('emoji');
          }}
        >
          😺
        </button>}
        <button
          className="emoji-toggle"
          title={t('Add photo or video')}
          aria-label={t('Add photo or video')}
          disabled={photos.length >= maxPhotos}
          onClick={() => picker.current?.click()}
        >
          🏞️
        </button>
        <button
          className={`emoji-toggle gif-toggle ${gifOpen ? 'on' : ''}`}
          title={t('Add a GIF')}
          aria-label={t('Add a GIF')}
          aria-expanded={gifOpen}
          disabled={photos.length >= maxPhotos}
          onClick={() => {
            togglePanel('gif');
          }}
        >
          GIF
        </button>
        <button
          className={`emoji-toggle gif-toggle ${stickerOpen ? 'on' : ''}`}
          title={t('Add a sticker')}
          aria-label={t('Add a sticker')}
          aria-expanded={stickerOpen}
          disabled={photos.length >= maxPhotos}
          onClick={() => {
            togglePanel('sticker');
          }}
        >
          {t('Sticker')}
        </button>
        {!parent && !channel && (
          <button
            className={`emoji-toggle gif-toggle ${channelOpen ? 'on' : ''}`}
            title={t('Cast in a channel')}
            aria-label={t('Cast in a channel')}
            aria-expanded={channelOpen}
            onClick={() => {
              togglePanel('channel');
            }}
          >
            {t('Channel')}
          </button>
        )}
        <input
          ref={picker}
          type="file"
          accept="image/*,video/mp4,video/quicktime,video/webm"
          multiple
          hidden
          onChange={(e) => {
            addPhotos([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        {limit - bytes <= 60 && (
          <span className={bytes > limit ? 'error' : 'hint'}>
            {bytes > limit ? t('{n} over the limit', { n: bytes - limit }) : t('{n} characters left', { n: limit - bytes })}
          </span>
        )}
        {error && <span className="error">{error}</span>}
        <button className="btn" disabled={!canSend} onClick={send}>
          {busy ? t('Sending…') : uploading ? t('Uploading…') : parent ? t('Reply') : t('Cast')}
        </button>
      </div>
      {everywhere ? (
        <p className="hint composer-everywhere">
          {t('Casting to {networks} as @{name}', { networks: targets.map((tg) => NETWORKS[tg.network].label).join(t(' and ')), name: account.username ?? account.fid })}
          {canChooseSigner(accounts) && (
            <span className="sign-as" role="radiogroup" aria-label={t('Sign casts as')}>
              {t('· sign as')}
              {(['farcaster', 'hypersnap'] as SignAs[]).map((n) => (
                <button
                  key={n}
                  role="radio"
                  aria-checked={signAs === n}
                  className={signAs === n ? 'on' : ''}
                  title={n === 'hypersnap' ? t('Sign both copies with your Hypersnap key: Your casts show 🫰') : t('Sign each copy with its own network key: Your casts show ⛩️ (best reach)')}
                  onClick={() => (setSignAs(n), setSignAsState(n))}
                >
                  {n === 'hypersnap' ? '🫰' : '⛩️'}
                </button>
              ))}
            </span>
          )}
        </p>
      ) : !parent && available.length > 1 ? (
        <div className="composer-network">
          <span className="hint">{t('Cast to')}</span>
          <div className="switch small" role="radiogroup" aria-label={t('Network')}>
            {available.map((n) => (
              <button key={n} role="radio" aria-checked={n === network} className={n === network ? 'on' : ''} onClick={() => setNetwork(n)}>
                {NETWORKS[n].label}
              </button>
            ))}
          </div>
          <span className="hint">{t('as @{name}', { name: account.username ?? account.fid })}</span>
        </div>
      ) : (
        <p className="hint">
          {t('Casting to {networks} as @{name}', { networks: NETWORKS[targets[0]?.network ?? network].label, name: account.username ?? account.fid })}
        </p>
      )}
    </Modal>
  );
}
