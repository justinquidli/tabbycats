// Sticker pack use counts, counted by the server across both networks and every app (worker/stickeruse.js)
import { useEffect, useState } from 'react';

let week: Promise<Record<string, number>> | null = null;
/** Uses of a pack over the last 7 days (0 until known) */
export function usePackWeek(manifestUrl: string): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    (week ??= fetch('/api/stickers/week', { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : { packs: {} }))
      .then((d) => d.packs ?? {})
      .catch(() => ({})))
      .then((packs) => live && setN(packs[manifestUrl] ?? 0));
    return () => {
      live = false;
    };
  }, [manifestUrl]);
  return n;
}

export interface PackUses {
  manifest: string;
  name: string;
  n: number; // uses today
  s: Record<string, number>; // per sticker image
  u: number[]; // who used them (fids)
  c: [number, string, number][]; // latest casts: fid, hash, time
  t?: number; // latest use
}

/** Today's uses of the packs this account made; refreshed every 10 minutes */
export function useMyStickerUses(fid: number | undefined): { owner: boolean; packs: PackUses[] } {
  const [d, setD] = useState<{ owner: boolean; packs: PackUses[] }>({ owner: false, packs: [] });
  useEffect(() => {
    if (!fid) return;
    let live = true;
    const pull = () =>
      fetch(`/api/stickers/mine?fid=${fid}`, { cache: 'no-cache' })
        .then((r) => (r.ok ? r.json() : null))
        .then((x) => live && x && setD({ owner: !!x.owner, packs: Array.isArray(x.packs) ? x.packs : [] }))
        .catch(() => {});
    pull();
    const t = setInterval(pull, 10 * 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [fid]);
  return d;
}
