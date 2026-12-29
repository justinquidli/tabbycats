// @mention suggestions for the composer: Hypersnap's user search (covers both networks) as you type,
// plus people you follow (loaded in the background, remembered on this device), anyone already loaded
// in your feeds, and an exact-name check. Ranked: the exact name, then usernames that start with what
// you typed (people you follow first, then most-followed), then display-name matches.
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Network, type Profile, getFollowing, getProfile, loadedProfiles, resolveHandle, searchAccounts } from './api';

const KEY = 'tabbycats:mention-names';
const MAX_FOLLOWS = 400;

type Known = Record<string, { fid: number; display?: string; pfp?: string; followed?: boolean }>;

let knownCache: Known | null = null;
function readKnown(): Known {
  if (knownCache) return knownCache;
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    knownCache = parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    knownCache = {};
  }
  return knownCache!;
}
function writeKnown(k: Known) {
  knownCache = k;
  try {
    localStorage.setItem(KEY, JSON.stringify(k));
  } catch {
    /* ignore */
  }
}
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) knownCache = null;
  });
}

const loadedFor = new Set<string>();
// Everyone each signed-in account follows (all of them, not just the ones whose names were learned)
const followsOf = new Map<string, Set<number>>();

// Learn the usernames of the people this account follows (once per page load).
async function learnFollows(network: Network, fid: number, onUpdate: () => void) {
  const k = `${network}:${fid}`;
  if (loadedFor.has(k)) return;
  loadedFor.add(k);
  try {
    const all = await getFollowing(network, fid);
    followsOf.set(k, new Set(all));
    onUpdate();
    const fids = all.slice(-MAX_FOLLOWS); // names for the most recent follows, for instant suggestions
    const known = readKnown();
    const have = new Set(Object.values(known).map((v) => v.fid));
    let n = 0;
    await Promise.all(
      fids.map(async (f) => {
        if (have.has(f)) {
          const entry = Object.values(known).find((v) => v.fid === f);
          if (entry) entry.followed = true;
          return;
        }
        const p = await getProfile(network, f);
        if (p.username) known[p.username] = { fid: f, display: p.display, pfp: p.pfp, followed: true };
        if (++n % 40 === 0) {
          writeKnown(known);
          onUpdate();
        }
      }),
    );
    writeKnown(known);
    onUpdate();
  } catch {
    loadedFor.delete(k);
  }
}

export interface Suggestion {
  username: string;
  fid: number;
  display?: string;
  pfp?: string;
}

export function useMentionSuggestions(query: string | null, network: Network, accountFid?: number) {
  const [version, setVersion] = useState(0);
  const [exact, setExact] = useState<Suggestion | null>(null);
  const [found, setFound] = useState<{ q: string; list: Suggestion[] }>({ q: '', list: [] });
  const timer = useRef<ReturnType<typeof setTimeout>>();

  // Search everyone (not just who's on this device) shortly after typing stops
  useEffect(() => {
    const q = query?.toLowerCase();
    if (!q || q.length < 2) return;
    let live = true;
    const t = setTimeout(
      () =>
        searchAccounts(q).then(
          (list) => live && setFound({ q, list: list.filter((u): u is Suggestion => !!u.username) }),
          () => {},
        ),
      300,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  useEffect(() => {
    if (accountFid) learnFollows(network, accountFid, () => setVersion((v) => v + 1));
  }, [network, accountFid]);

  // Exact match for what's typed, so any existing username can be picked
  useEffect(() => {
    setExact(null);
    clearTimeout(timer.current);
    const q = query?.toLowerCase();
    if (!q || q.length < 2) return;
    timer.current = setTimeout(async () => {
      try {
        const fid = await resolveHandle(network, q);
        const p: Profile = await getProfile(network, fid);
        setExact({ username: p.username ?? q, fid, display: p.display, pfp: p.pfp });
      } catch {
        /* no such name */
      }
    }, 250);
    return () => clearTimeout(timer.current);
  }, [query, network]);

  return useMemo(() => {
    if (query === null) return [];
    void version;
    const q = query.toLowerCase();
    const follows = accountFid ? followsOf.get(`${network}:${accountFid}`) : undefined;
    const pool = new Map<string, Suggestion & { followed?: boolean; rank: number }>();
    const add = (s: Suggestion & { followed?: boolean }, rank = Infinity) => {
      const had = pool.get(s.username);
      pool.set(s.username, { ...had, ...s, followed: had?.followed || s.followed || !!follows?.has(s.fid), rank: Math.min(rank, had?.rank ?? Infinity) });
    };
    if (found.q === q) found.list.forEach((s, i) => add(s, i)); // search order: best match, most-followed first
    for (const [username, v] of Object.entries(readKnown())) add({ username, ...v });
    for (const p of loadedProfiles()) if (p.username) add({ username: p.username, fid: p.fid, display: p.display, pfp: p.pfp });
    if (exact) add(exact);
    const tier = (s: Suggestion & { followed?: boolean }) => {
      const u = s.username.toLowerCase();
      if (u === q) return 0;
      if (u.startsWith(q)) return s.followed ? 1 : 2;
      if (q.length >= 2 && s.display?.toLowerCase().includes(q)) return s.followed ? 3 : 4;
      return 9;
    };
    return [...pool.values()]
      .map((s) => ({ s, t: tier(s) }))
      .filter((x) => x.t < 9)
      .sort((a, b) => a.t - b.t || a.s.rank - b.s.rank || a.s.username.length - b.s.username.length)
      .slice(0, 6)
      .map(({ s }) => ({ username: s.username, fid: s.fid, display: s.display, pfp: s.pfp }));
  }, [query, network, accountFid, version, exact, found]);
}

// The "@partial" right before the caret, if any
export function mentionAt(text: string, caret: number): { start: number; query: string } | null {
  const m = text.slice(0, caret).match(/(^|[\s(\[{"'“‘])@([a-z0-9][a-z0-9.-]{0,30})?$/i);
  if (!m) return null;
  return { start: caret - (m[2]?.length ?? 0) - 1, query: m[2] ?? '' };
}
