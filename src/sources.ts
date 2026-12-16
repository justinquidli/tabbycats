// Feeds read from both networks at once. Accounts from before the Nov 12, 2026 split post to
// both, so ~98% of casts exist on both nodes with the same hash; feeds show each one once.
//
// The Farcaster and Hypersnap feeds split casts by where they were *written*:
//  - Hypersnap: native Hypersnap accounts, and posts signed with a key from Hypersnap's free
//    ("offchain") key system, which is what Hypersnap apps like Quorum and Quilcast use.
//  - Farcaster: posts signed with keys registered on Optimism, which Farcaster-side apps use.
import { useEffect, useMemo, useState } from 'react';
import { type Cast, NETWORKS, type Network, getCast } from './api';
import { useFirehose } from './firehose';

export type Source = 'combined' | 'farcaster' | 'hypersnap';

export const SOURCES: Record<Source, { label: string; tag: string; about: string }> = {
  combined: { label: 'Combined', tag: 'Both', about: 'Farcaster and Hypersnap together, without duplicates' },
  farcaster: { label: 'Farcaster', tag: 'Farcaster', about: 'Casts written in Farcaster apps' },
  hypersnap: { label: 'Hypersnap', tag: 'Hypersnap', about: 'Casts written in Hypersnap apps, plus native Hypersnap accounts' },
};

export const ALL_SOURCES = Object.keys(SOURCES) as Source[];
export const FIRST_NATIVE_FID = 4294967296; // Hypersnap-native accounts can't exist on Farcaster

// Combine per-network lists by hash, remembering where each cast was seen. Farcaster's copy is
// kept as the main one (its profile data and links are the most widely supported).
export function mergeByHash(lists: { network: Network; casts: Cast[] }[]): Cast[] {
  const byHash = new Map<string, Cast>();
  for (const { network, casts } of lists) {
    for (const c of casts) {
      const seenOn = c.on ?? [network]; // already-merged casts carry their own list
      // A cast can be on both networks signed with different keys (TabbyCats sends a Hypersnap-key
      // copy when you're signed in to both), so each copy's key is kept for the tab filters.
      const keys = c.signers ?? (c.signer ? { [c.network]: c.signer } : {});
      const prev = byHash.get(c.hash);
      if (!prev) byHash.set(c.hash, { ...c, on: seenOn, signers: keys });
      else {
        const on = [...new Set([...(prev.on ?? []), ...seenOn])];
        const signers = { ...keys, ...prev.signers };
        byHash.set(c.hash, c.network === 'farcaster' && prev.network !== 'farcaster' ? { ...c, on, signers } : { ...prev, on, signers });
      }
    }
  }
  return [...byHash.values()].sort((a, b) => b.ts - a.ts);
}

// ---- where was a cast written? (one lookup per account+key, remembered) ----
const KEY = 'tabbycats:key-origins';
const origins = new Map<string, Network>();
const pending = new Set<string>();
const listeners = new Set<() => void>();
try {
  for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem(KEY) ?? '{}'))) origins.set(k, v as Network);
} catch {
  /* ignore */
}
let saveTimer: ReturnType<typeof setTimeout> | undefined;
const persist = () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...origins].slice(-5000))));
    } catch {
      /* ignore */
    }
  }, 1000);
};

let active = 0;
const queue: (() => void)[] = [];
const slot = (fn: () => Promise<void>) => {
  const run = () => {
    active++;
    fn().finally(() => {
      active--;
      queue.shift()?.();
    });
  };
  if (active < 6) run();
  else queue.push(run);
};

const missed = new Set<string>(); // keys neither node knows (removed ones): not asked again this visit

function lookup(fid: number, signer: string) {
  const k = `${fid}:${signer}`;
  if (origins.has(k) || pending.has(k) || missed.has(k)) return;
  pending.add(k);
  slot(async () => {
    try {
      const ask = async (node: string) => {
        const r = await fetch(`${node}/v1/signer?fid=${fid}&signer=${encodeURIComponent(signer)}`);
        return r.ok ? ((await r.json()).signer?.source as string | undefined) : undefined;
      };
      // Farcaster's node knows every key, Hypersnap ones included. If it can't be reached (some
      // networks block its port) or doesn't know the key, Hypersnap's node is asked too.
      // (a Hypersnap-native account, from 2^32 up, only on Hypersnap's: Farcaster's would wrap its number to another account)
      const source =
        (fid >= FIRST_NATIVE_FID ? undefined : await ask(NETWORKS.farcaster.node).catch(() => undefined)) ?? (await ask(NETWORKS.hypersnap.node).catch(() => undefined));
      if (source) {
        origins.set(k, source === 'SIGNER_SOURCE_OFFCHAIN' ? 'hypersnap' : 'farcaster');
        persist();
        listeners.forEach((l) => l());
      } else {
        missed.add(k);
        listeners.forEach((l) => l());
      }
    } finally {
      pending.delete(k);
    }
  });
}

// Every copy of a cast and its key: one for a single-network cast, two when merged
function copiesOf(c: Cast): [Network, string][] {
  const s = c.signers ?? (c.signer ? { [c.network]: c.signer } : {});
  return (Object.entries(s) as [Network, string][]).filter(([, k]) => !!k);
}

// Where any copy of a cast was written: a cast sent to both networks with each one's own key
// belongs in both tabs
/** Written in a Hypersnap app (or by a Hypersnap-native account), as far as is known yet */
export const writtenOnHypersnap = (c: Cast) => writtenFor(c, 'hypersnap') === true;
function writtenFor(c: Cast, source: Network): boolean | undefined {
  if (c.fid >= FIRST_NATIVE_FID) return source === 'hypersnap';
  let unknown = false;
  for (const [, k] of copiesOf(c)) {
    const o = origins.get(`${c.fid}:${k}`);
    if (o === source) return true;
    if (!o && !missed.has(`${c.fid}:${k}`)) unknown = true;
  }
  return unknown ? undefined : false;
}

// Where a cast was written, looked up on demand (for its network marks): both networks when each
// copy was signed with that network's kind of key. Empty until known.
const ORDER: Network[] = ['farcaster', 'hypersnap'];
// A cast loaded on its own (a thread, a profile, Linkcast) carries one network's copy. TabbyCats signs each
// network's copy with that network's kind of key, so for its casts the other copy is fetched once to show both.
const otherCopy = new Map<string, string | null>(); // hash → the other network's key (null: not there)
const withOther = (c: Cast): Cast => {
  const k = otherCopy.get(c.hash);
  if (!k || (c.signers?.farcaster && c.signers?.hypersnap)) return c;
  const other: Network = c.network === 'farcaster' ? 'hypersnap' : 'farcaster';
  return { ...c, signers: { ...(c.signer ? { [c.network]: c.signer } : {}), ...c.signers, [other]: k } };
};
const originsOf = (c: Cast): Network[] =>
  c.fid >= FIRST_NATIVE_FID
    ? ['hypersnap']
    : ORDER.filter((n) => copiesOf(withOther(c)).some(([, k]) => origins.get(`${c.fid}:${k}`) === n));
/** `checkOther`: also look at the other network's copy when this cast only has one (for casts sent from TabbyCats). */
export function useOrigins(c: Cast, checkOther = false): Network[] {
  const keys = copiesOf(c).map(([, k]) => k).join(',');
  const [found, setFound] = useState(() => originsOf(c));
  const single = c.fid < FIRST_NATIVE_FID && copiesOf(c).length < 2;
  useEffect(() => {
    const now = () => {
      const o = originsOf(c);
      setFound((prev) => (prev.join() === o.join() ? prev : o));
    };
    now();
    if (c.fid >= FIRST_NATIVE_FID) return;
    let live = true;
    listeners.add(now);
    const ask = () => {
      for (const [, k] of copiesOf(withOther(c))) lookup(c.fid, k);
      now();
    };
    ask();
    if (checkOther && single && !otherCopy.has(c.hash)) {
      const other: Network = c.network === 'farcaster' ? 'hypersnap' : 'farcaster';
      getCast(other, { fid: c.fid, hash: c.hash })
        .then((x) => x?.signer ?? null, () => undefined)
        .then((k) => {
          if (k === undefined) return; // couldn't ask: try again next time it's shown
          otherCopy.set(c.hash, k);
          if (live) ask();
        });
    }
    return () => {
      live = false;
      listeners.delete(now);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.fid, c.hash, keys, checkOther]);
  return found;
}

// Keep the casts a feed wants, looking up any keys it hasn't seen yet. Returns how many are
// still being checked so the feed can say so.
export function useSourceFilter(casts: Cast[], source: Source) {
  const [, bump] = useState(0);
  const unknown = useMemo(
    () => (source === 'combined' ? [] : casts.filter((c) => writtenFor(c, source) === undefined)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [casts, source, origins.size, missed.size],
  );
  useEffect(() => {
    if (source === 'combined') return;
    const l = () => bump((n) => n + 1);
    listeners.add(l);
    for (const c of unknown.slice(0, 400)) for (const [, k] of copiesOf(c)) lookup(c.fid, k);
    return () => {
      listeners.delete(l);
    };
  }, [unknown, source]);
  const shown = source === 'combined' ? casts : casts.filter((c) => writtenFor(c, source) === true);
  return { shown, checking: unknown.length };
}

// Both live streams, merged.
export function useCombinedFirehose() {
  const fc = useFirehose('farcaster');
  const hs = useFirehose('hypersnap');
  return useMemo(() => {
    const casts = mergeByHash([
      { network: 'farcaster', casts: fc.casts },
      { network: 'hypersnap', casts: hs.casts },
    ]);
    const removed = new Set([...fc.removed, ...hs.removed]);
    const actions = [...fc.actions, ...hs.actions].sort((a, b) => b.ts - a.ts);
    const status: 'loading' | 'live' | 'error' =
      fc.status === 'live' || hs.status === 'live' ? 'live' : fc.status === 'error' && hs.status === 'error' ? 'error' : 'loading';
    return { actions, casts, removed, status };
  }, [fc, hs]);
}
