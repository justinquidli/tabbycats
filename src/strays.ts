// Strays: a tab of accounts you don't follow yet, reshuffled daily (or on 🎲 Shuffle).
//  - Mostly friends of friends: accounts the accounts you follow have liked lately (a built-in vouch).
//  - Topped up with accounts posting right now, when that's thin (or you're signed out).
//  - Never anyone already in your tabs, you or your follows, or the ~20 accounts that dominate your
//    board's feeds; and only accounts with a real profile, a few followers, a post this week, and
//    not posting at a bot's pace. The tab shows at most 3 casts per account.
//  - Remembers who it has shown you (on this device) and picks new faces first.
import { type Network, getCastsByFid, getFollowing, getProfile, getProfileCard, getRecentlyLiked } from './api';

export const STRAYS = 15;
const SEEN = 'tabbycats:strays-seen';
const DOMINANT = 20;
const MIN_FOLLOWERS = 20;

export const today = () => new Date().toISOString().slice(0, 10);

const loadSeen = (): number[] => {
  try {
    const v = JSON.parse(localStorage.getItem(SEEN) ?? '[]');
    return Array.isArray(v) ? v.filter((x) => Number.isSafeInteger(x)) : [];
  } catch {
    return [];
  }
};
const saveSeen = (fids: number[]) => {
  try {
    localStorage.setItem(SEEN, JSON.stringify([...new Set([...loadSeen(), ...fids])].slice(-3000)));
  } catch {
    /* storage full or unavailable */
  }
};

// Everyone in your other tabs (hand-picked accounts), read from the saved board
function inYourTabs(): Set<number> {
  try {
    const board = JSON.parse(localStorage.getItem('tabbycats:v3') ?? '{}');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return new Set((board.columns ?? []).flatMap((c: any) => (Array.isArray(c.members) ? c.members.map((m: any) => m?.fid) : [])).filter(Number.isSafeInteger));
  } catch {
    return new Set();
  }
}

const shuffle = <T>(a: T[]) => {
  const b = [...a];
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
};

export async function pickStrays({
  network,
  fallback,
  me,
  activeAuthors,
}: {
  network: Network;
  fallback?: Network;
  me?: number;
  activeAuthors: number[];
}): Promise<number[]> {
  const withFallback = <T>(net: Network, fn: (n: Network) => Promise<T>, empty: T): Promise<T> =>
    fn(net).catch(() => (fallback && fallback !== net ? fn(fallback).catch(() => empty) : empty));

  // Who dominates: the most frequent authors in what your board is showing right now
  const tally = new Map<number, number>();
  for (const f of activeAuthors) tally.set(f, (tally.get(f) ?? 0) + 1);
  const dominant = new Set([...tally].sort((a, b) => b[1] - a[1]).slice(0, DOMINANT).map(([f]) => f));

  const skip = new Set<number>([...inYourTabs(), ...dominant]);
  if (me) skip.add(me);
  const pool = new Map<number, number>(); // candidate -> how many of your follows vouch for them

  if (me) {
    const follows = await withFallback(network, (n) => getFollowing(n, me), [] as number[]);
    follows.forEach((f) => skip.add(f));
    // A dozen of your follows, at random: whose casts have they liked lately?
    const sample = shuffle(follows).slice(0, 12);
    const liked = await Promise.all(
      sample.map((f) => withFallback(f >= 2 ** 32 ? 'hypersnap' : network, (n) => getRecentlyLiked(n, f), [] as number[])),
    );
    for (const list of liked) for (const f of list.slice(0, 40)) if (!skip.has(f)) pool.set(f, (pool.get(f) ?? 0) + 1);
  }
  // Thin? Add accounts posting right now (outside the dominant ones)
  if (pool.size < 60) for (const f of tally.keys()) if (!skip.has(f) && !pool.has(f)) pool.set(f, 0);

  // New faces first, then ones vouched for by more of your follows, then at random
  const seen = new Set(loadSeen());
  const ranked = shuffle([...pool.keys()]).sort((a, b) => Number(seen.has(a)) - Number(seen.has(b)) || (pool.get(b) ?? 0) - (pool.get(a) ?? 0));

  // Keep accounts with a real profile and a few followers (skips empty and throwaway accounts)
  const picked: number[] = [];
  for (let i = 0; i < ranked.length && picked.length < STRAYS && i < STRAYS * 4; i += 6) {
    const batch = ranked.slice(i, i + 6);
    const ok = await Promise.all(
      // One failed lookup just skips that account, not the whole pick
      batch.map(async (f) => {
        try {
          const net = f >= 2 ** 32 ? 'hypersnap' : network;
          const p = await getProfile(net, f);
          if (!(p.username || p.display) || !p.pfp) return false;
          const card = await getProfileCard(f);
          if (card && card.followers !== null && card.followers < MIN_FOLLOWERS) return false;
          // Active this week, but not at a bot's pace (25 posts inside 12 hours)
          const recent = await withFallback(net, (n) => getCastsByFid(n, f, 25), []);
          if (!recent.length || Date.now() - Math.max(...recent.map((c) => c.ts)) > 7 * 86400e3) return false;
          const times = recent.map((c) => c.ts);
          return !(recent.length >= 25 && Math.max(...times) - Math.min(...times) < 12 * 3600e3);
        } catch {
          return false;
        }
      }),
    );
    batch.forEach((f, k) => ok[k] && picked.length < STRAYS && picked.push(f));
  }
  if (picked.length) saveSeen(picked);
  return picked;
}
