// 🐟 The light half of Treats: the buttons, the window host and treats you received. The Treat window
// itself (tips.tsx: Connect, tokens, prices) loads the first time someone opens it, not on every visit.
import { Suspense, lazy, useEffect, useState } from 'react';
import { t } from './i18n';
import { createPortal } from 'react-dom';
import type { Cast } from './api';
import { useWrite } from './account';
import { getSigner } from './vault';

const TipModal = lazy(() => import('./tips').then((m) => ({ default: m.TipModal })));
const ThankModal = lazy(() => import('./tips').then((m) => ({ default: m.ThankModal })));
const ReceiveModalLazy = lazy(() => import('./tips').then((m) => ({ default: m.ReceiveModal })));
const TreatsModalLazy = lazy(() => import('./tips').then((m) => ({ default: m.TreatsModal })));

// Has this browser turned treats on (a Connect key saved)? Read without loading the Treat code.
const treatsOn = () => {
  try {
    return !!localStorage.getItem('tabbycats:tips');
  } catch {
    return false;
  }
};

// On a treat you received: wire your Connect wallet up to TabbyCats, so you see it here and can pass treats on
export function TurnOnTreats({ className = '' }: { className?: string }) {
  const [on, setOn] = useState(treatsOn);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const f = () => setOn(treatsOn());
    window.addEventListener('tabbycats:treats', f);
    window.addEventListener('storage', f);
    return () => (window.removeEventListener('tabbycats:treats', f), window.removeEventListener('storage', f));
  }, []);
  if (on && !open) return null;
  return (
    <>
      {!on && (
        <button className={className} onClick={() => setOpen(true)}>
          🐟 {t('Turn on treats')}
        </button>
      )}
      {open && portal(<TreatsModalLazy onClose={() => setOpen(false)} />)}
    </>
  );
}
const portal = (node: React.ReactNode) => createPortal(<Suspense fallback={null}>{node}</Suspense>, document.body);

export const openTip = (fid: number) => window.dispatchEvent(new CustomEvent('tabbycats:tip', { detail: fid }));

// Mounted once in App: shows a tip window for openTip(), independent of whatever opened it
export function TipHost() {
  const [fid, setFid] = useState<number | null>(null);
  useEffect(() => {
    const on = (e: Event) => setFid((e as CustomEvent<number>).detail);
    window.addEventListener('tabbycats:tip', on);
    return () => window.removeEventListener('tabbycats:tip', on);
  }, []);
  return fid === null ? null : portal(<TipModal fid={fid} onClose={() => setFid(null)} />);
}

export function TipButton({ fid, cast, className = '', label, onOpen }: { fid: number; cast?: Cast; className?: string; label?: string; onOpen?: () => void }) {
  const [open, setOpen] = useState(false);
  const { accounts } = useWrite();
  if (Object.values(accounts).some((a) => a?.fid === fid)) return null; // not yourself
  return (
    <>
      <button className={className} title={t('Send a treat')} aria-label={label ?? t('Treat')} onClick={() => setOpen(true)}>
        {label ?? (
          <>
            <span className="ico">🐟</span>
            <span className="act-lbl treat-lbl"> {t('Treat')}</span>
          </>
        )}
      </button>
      {open && portal(<TipModal fid={fid} cast={cast} onClose={() => (setOpen(false), onOpen?.())} />)}
    </>
  );
}

// On your own cast: treat the accounts that engaged, in one go
export function ThankButton({ cast }: { cast: Cast }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button title={t('Treat the accounts that replied, quoted, recast or liked')} aria-label={t('Treat')} onClick={() => setOpen(true)}>
        <span className="ico">🐟</span>
        <span className="act-lbl treat-lbl"> {t('Treat')}</span>
      </button>
      {open && portal(<ThankModal cast={cast} onClose={() => setOpen(false)} />)}
    </>
  );
}

// tabbycats.party/?treats=receive
export function ReceiveModal({ onClose }: { onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <ReceiveModalLazy onClose={onClose} />
    </Suspense>
  );
}

const SOLANA = 1399811149;

// ── Treats you received (through TabbyCats), for Notifications ─────────────────────────────────
export interface TreatFrom {
  fid?: number;
  network?: 'farcaster' | 'hypersnap';
  username?: string | null;
  name?: string | null;
  pfp?: string | null;
  url?: string | null;
}

export interface ReceivedTreat {
  from: TreatFrom | null;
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
    // New treats arrive while the tab is open (including in the background, for badges & alerts)
    const timer = setInterval(() => load().catch(() => {}), 2 * 60 * 1000);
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
