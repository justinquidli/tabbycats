// The TabbyCats badge: a small TabbyCats mark beside the name of every account that has cast from
// TabbyCats in the last 14 days (worker/badges.js), shown only here. One list for the whole page,
// fetched once and again every 5 minutes while the page is open. An account can hide its own badge in Settings (signed with its posting key).
import { useEffect, useState, useSyncExternalStore } from 'react';
import { t } from './i18n';
import { getSigner } from './vault';
import type { Account } from './account';
import type { Sent, Target } from './write';

let fids = new Set<number>();
const subs = new Set<() => void>();
let loaded = 0;
async function load() {
  loaded = Date.now();
  try {
    const d = await (await fetch('/api/badges')).json();
    if (Array.isArray(d?.fids)) {
      fids = new Set(d.fids.filter((n: unknown) => Number.isSafeInteger(n)));
      subs.forEach((f) => f());
    }
  } catch {
    /* no badges this time */
  }
}
const EVERY = 5 * 60 * 1000;
if (typeof window !== 'undefined') setInterval(() => document.visibilityState === 'visible' && subs.size && void load(), EVERY);
const subscribe = (f: () => void) => {
  subs.add(f);
  if (!loaded || Date.now() - loaded > EVERY) void load();
  return () => subs.delete(f);
};
export const useHasBadge = (fid?: number) => useSyncExternalStore(subscribe, () => (fid ? fids.has(fid) : false));

// A filled orange tile with a white paw, drawn (not an emoji or a pasted picture), like the badges
// other apps give their own accounts, so it reads as TabbyCats' mark and not something typed into a name
export function BadgeMark() {
  return (
    <svg className="tabby-badge-mark" viewBox="0 0 20 20" aria-hidden="true">
      <rect width="20" height="20" rx="5" />
      <g fill="#fff">
        <ellipse cx="10" cy="13.3" rx="3.6" ry="3" />
        <ellipse cx="5.4" cy="9" rx="1.55" ry="1.95" />
        <ellipse cx="8.3" cy="6.2" rx="1.55" ry="2" />
        <ellipse cx="11.7" cy="6.2" rx="1.55" ry="2" />
        <ellipse cx="14.6" cy="9" rx="1.55" ry="1.95" />
      </g>
    </svg>
  );
}

export function TabbyBadge({ fid }: { fid?: number }) {
  if (!useHasBadge(fid)) return null;
  return (
    <span className="tabby-badge" title={t('Casts from TabbyCats')} aria-label={t('Casts from TabbyCats')} role="img">
      <BadgeMark />
    </span>
  );
}

// Settings: show or hide your own badge (per account you're signed in with)
const hex = (b: Uint8Array) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
export function BadgeSetting({ account }: { account: Account }) {
  const [hidden, setHidden] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch(`/api/badges/me?fid=${account.fid}`)
      .then((r) => r.json())
      .then((d) => setHidden(!!d.hidden), () => setHidden(false));
  }, [account.fid]);
  if (hidden === null) return null;
  const toggle = async () => {
    setBusy(true);
    setError('');
    try {
      const signer = await getSigner(account.signer);
      if (!signer) throw new Error(t('Sign in again to change this.'));
      const show = hidden;
      const at = new Date().toISOString();
      const sig = await signer.sign(new TextEncoder().encode(`TabbyCats: ${show ? 'show' : 'hide'} the TabbyCats badge for account ${account.fid} (${at})`));
      const r = await fetch('/api/badges/me', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fid: account.fid, show, signer: hex(signer.pub), at, signature: hex(sig) }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || t("Couldn't change it right now."));
      setHidden(!show);
      if (show) fids.add(account.fid);
      else fids.delete(account.fid);
      fids = new Set(fids);
      subs.forEach((f) => f());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <label className="check">
      <input type="checkbox" checked={!hidden} disabled={busy} onChange={toggle} />
      <span>
        {t('Show my TabbyCats badge (@{name})', { name: account.username ?? account.fid })} <span className="tabby-badge">
          <BadgeMark />
        </span>
        {error && <span className="error"> {error}</span>}
      </span>
    </label>
  );
}

// A cast from TabbyCats keeps the badge going for 14 days: tell the Worker once a day per account (it
// checks the cast on the network itself). Remembered on this device so it's one request a day, not one per cast.
const NOTED = 'tabbycats:badge-noted-day';
export function noteCasted(targets: Target[], sent: Sent) {
  const today = new Date().toISOString().slice(0, 10);
  let noted: number[] = [];
  try {
    const d = JSON.parse(localStorage.getItem(NOTED) ?? '{}');
    if (d.day === today && Array.isArray(d.fids)) noted = d.fids;
  } catch {
    /* fine */
  }
  for (const tg of targets) {
    if (!sent.posted.includes(tg.network) || noted.includes(tg.account.fid)) continue;
    const fid = tg.account.fid;
    fetch('/api/badges/cast', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fid, network: tg.network, hash: sent.hash }) })
      .then((r) => {
        if (!r.ok) return;
        noted = [...new Set([...noted, fid])];
        try {
          localStorage.setItem(NOTED, JSON.stringify({ day: today, fids: noted }));
        } catch {
          /* fine */
        }
        if (!fids.has(fid)) {
          fids = new Set([...fids, fid]);
          subs.forEach((f) => f());
        }
      })
      .catch(() => {});
  }
}
