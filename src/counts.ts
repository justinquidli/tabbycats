// Likes, recasts and replies under each cast, fetched for cards near the screen, 25 at a time, and
// kept for two minutes. Counts come from the Hypersnap node's view of the cast.
import { useEffect, useState } from 'react';
import { getCastCounts } from './api';

export interface Counts {
  likes: number;
  recasts: number;
  replies: number;
  liked?: boolean; // by you (the signed-in account)
  recasted?: boolean;
  at: number; // when fetched
}
const FRESH = 2 * 60_000;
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
      if (got[h]) known.set(h, { ...got[h], at });
      listeners.get(h)?.forEach((f) => f());
    }
  } catch {
    /* counts are a nice-to-have: try again next time the card shows */
  }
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
