// The TabbyCats badge: a small TabbyCats mark beside the name of every account that has signed in to
// TabbyCats (worker/badges.js), shown only here. One list for the whole page, fetched once and every
// 30 minutes after. An account can hide its own badge in Settings (signed with its posting key).
import { useEffect, useState, useSyncExternalStore } from 'react';
import { t } from './i18n';
import { getSigner } from './vault';
import type { Account } from './account';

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
const subscribe = (f: () => void) => {
  subs.add(f);
  if (!loaded || Date.now() - loaded > 30 * 60 * 1000) void load();
  return () => subs.delete(f);
};
export const useHasBadge = (fid?: number) => useSyncExternalStore(subscribe, () => (fid ? fids.has(fid) : false));

export function TabbyBadge({ fid }: { fid?: number }) {
  if (!useHasBadge(fid)) return null;
  return (
    <span className="tabby-badge" title={t('Uses TabbyCats')} aria-label={t('Uses TabbyCats')} role="img">
      <img src="/favicon.png" alt="" />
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
        {t('Show my TabbyCats badge (@{name})', { name: account.username ?? account.fid })} <span className="tabby-badge"><img src="/favicon.png" alt="" /></span>
        {error && <span className="error"> {error}</span>}
      </span>
    </label>
  );
}
