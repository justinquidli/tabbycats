import { useEffect, useState } from 'react';
import type { Cast } from './api';

// "via Terminus": the app each cast was posted with (see worker/via.js). Asked in small batches as
// casts come into view, and remembered for this visit.
export interface ViaApp {
  fid: number;
  name: string | null;
}
const known = new Map<string, ViaApp | null>();
const asking = new Set<string>();
const waiting = new Set<() => void>();
let batch: ReturnType<typeof setTimeout> | undefined;

function ask(key: string) {
  if (known.has(key) || asking.has(key)) return;
  asking.add(key);
  if (batch) return;
  batch = setTimeout(async () => {
    batch = undefined;
    const now = [...asking].slice(0, 40);
    now.forEach((k) => asking.delete(k));
    const res: Record<string, ViaApp | null> | null = await fetch(`/api/via?v=3&k=${now.join(',')}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (res) {
      now.forEach((k) => known.set(k, res[k] ?? null));
      waiting.forEach((w) => w());
    } else {
      // No answer (rate-limited, offline, a server error): that's not "no app". Ask again in a bit,
      // instead of leaving these casts unlabelled for the rest of the visit.
      setTimeout(() => now.forEach(ask), 30_000);
    }
    if (asking.size) {
      const next = [...asking][0];
      asking.delete(next);
      ask(next);
    }
  }, 200);
}

const keyOf = (c: Cast) => (c.signer ? `${c.fid}:${c.signer.toLowerCase()}` : '');

/** What's known so far: the app, null (own key or unknown), or undefined (not looked up yet) */
export const viaOf = (c: Cast): ViaApp | null | undefined => {
  const k = keyOf(c);
  if (!k) return null;
  return known.has(k) ? known.get(k)! : undefined;
};

/** Look up every cast's app (for a tab that hides some apps, or its settings listing them). Redraws as
 *  answers come in; returns a counter to use as a dependency. */
export function useViaFor(casts: Cast[], on: boolean): number {
  const [version, setVersion] = useState(0);
  const keys = on ? [...new Set(casts.slice(0, 300).map(keyOf).filter(Boolean))].filter((k) => !known.has(k)) : [];
  const sig = keys.join(',');
  useEffect(() => {
    if (!sig) return;
    const w = () => setVersion((v) => v + 1);
    waiting.add(w);
    sig.split(',').forEach(ask);
    return () => {
      waiting.delete(w);
    };
  }, [sig]);
  return version;
}

/** The app this cast was posted with, or null (the account's own key, or not known) */
export function useVia(cast: Cast, on: boolean): ViaApp | null {
  const key = keyOf(cast);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!on || !key || known.has(key)) return;
    const w = () => known.has(key) && redraw((n) => n + 1);
    waiting.add(w);
    ask(key);
    return () => {
      waiting.delete(w);
    };
  }, [on, key]);
  return (key && known.get(key)) || null;
}

// Apps whose own account is out of date: show (and link) their current one instead.
// The Farcaster app still signs as @warpcast (fid 9152, the old W picture); @farcaster (fid 1) is today's.
const CURRENT_ACCOUNT: Record<number, number> = { 9152: 1 };
export const appAccount = (fid: number): number => CURRENT_ACCOUNT[fid] ?? fid;

// A few apps get their own mark before their name ("🐈‍⬛ meowdy"): apps run by node operators we rely on.
// The network sign (⛩️/🫰) stays; this sits beside the app's name.
const APP_EMOJI: Record<number, string> = { 3356329: '🐈‍⬛' }; // meowdy (@arfonzo)
/** The app's own mark, if it has one (in a cast's header it stands in for the name) */
export const appEmoji = (fid: number): string | undefined => APP_EMOJI[fid];
export const appLabel = (app: { fid: number; name: string | null }): string => (APP_EMOJI[app.fid] ? `${APP_EMOJI[app.fid]} ${app.name ?? ''}`.trim() : app.name ?? '');
