// Likes, recasts and replies under each cast, fetched for cards near the screen, 25 at a time, and
// kept for two minutes. Counts come from the Hypersnap node's view of the cast.
import { useEffect, useState } from 'react';
import { getCastCounts } from './api';
import { onLiveEvent } from './firehose';

export interface Counts {
  likes: number;
  recasts: number;
  replies: number;
  liked?: boolean; // by you (the signed-in account)
  recasted?: boolean;
  at: number; // when fetched
}
const FRESH = 2 * 60_000;
const MAX_KNOWN = 2500;
const MAX_COUNTED = 5000;
const known = new Map<string, Counts>();
const queued = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
let timer: ReturnType<typeof setTimeout> | undefined;
let viewer: number | undefined; // whose likes and recasts to mark (changing account starts over)

async function flush() {
  timer = undefined;
  const batch = [...queued].slice(0, 25);
  batch.forEach((h) => queued.delete(h));
  if (queued.size) timer = setTimeout(flush, 300);
  try {
    const got = await getCastCounts(batch, viewer);
    const at = Date.now();
    for (const h of batch) {
      if (got[h]) {
        known.delete(h);
        known.set(h, { ...got[h], at });
      }
      listeners.get(h)?.forEach((f) => f());
    }
    if (known.size > MAX_KNOWN) {
      for (const k of known.keys()) {
        if (known.size <= MAX_KNOWN) break;
        if (!listeners.get(k)?.size) known.delete(k);
      }
    }
  } catch {
    /* counts are a nice-to-have: try again next time the card shows */
  }
}

// Live: a like, recast or reply on a cast whose counts are showing bumps them right away (each once, even
// when it arrives from both networks; nothing older than the counts themselves)
const counted = new Set<string>();
onLiveEvent(({ kind, hash, fid, ts }) => {
  const h = hash.toLowerCase();
  const c = known.get(h);
  if (!c || ts <= c.at - 5000) return;
  const once = `${kind}:${fid}:${h}`;
  if (counted.has(once)) return;
  counted.add(once);
  if (counted.size > MAX_COUNTED) {
    const first = counted.values().next().value;
    if (first) counted.delete(first);
  }
  const next = { ...c };
  if (kind === 'like') (next.likes++, fid === viewer && (next.liked = true));
  else if (kind === 'recast') (next.recasts++, fid === viewer && (next.recasted = true));
  else next.replies++;
  known.set(h, next);
  listeners.get(h)?.forEach((f) => f());
});

export function primeCounts(hash: string, c: Omit<Counts, 'at'>) {
  known.set(hash.toLowerCase(), { ...c, at: Date.now() + 3_600_000 });
}

/** The cast's counts once known (undefined until then, or if the node doesn't have it) */
export function useCounts(hash: string, on: boolean, me?: number): Counts | undefined {
  const h = hash.toLowerCase();
  if (me !== viewer) {
    viewer = me;
    known.clear();
  }
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!on) return;
    const f = () => redraw((n) => n + 1);
    let set = listeners.get(h);
    if (!set) listeners.set(h, (set = new Set()));
    set.add(f);
    const have = known.get(h);
    if (!have || Date.now() - have.at > FRESH) {
      queued.add(h);
      timer ??= setTimeout(flush, 300);
    }
    return () => {
      set!.delete(f);
    };
  }, [h, on, me]);
  return known.get(h);
}
