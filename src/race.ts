import { useEffect, useState } from 'react';

// The sign-in race: how many accounts signed in to TabbyCats with Farcaster vs Hypersnap. The logo wears
// the leader's emoji, and when Hypersnap leads, the tabby turns black: the whole app goes dark.
// The last score is remembered on this device and applied before the first paint (no orange flash on
// every load), then refreshed in the background.
// Preview the black cat any time: tabbycats.party/?blackcat (and ?blackcat=off to stop).

export interface Race {
  farcaster: number;
  hypersnap: number;
}
const KEY = 'tabbycats:race';
const PREVIEW = 'tabbycats:blackcat';

const read = (): Race | null => {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    return d && Number.isFinite(d.farcaster) && Number.isFinite(d.hypersnap) ? d : null;
  } catch {
    return null;
  }
};

// ?blackcat turns the preview on for this browser session, ?blackcat=off turns it off
function previewing(): boolean {
  try {
    const q = new URLSearchParams(location.search);
    if (q.has('blackcat')) {
      if (q.get('blackcat') === 'off') sessionStorage.removeItem(PREVIEW);
      else sessionStorage.setItem(PREVIEW, '1');
      q.delete('blackcat');
      history.replaceState(null, '', location.pathname + (q.toString() ? `?${q}` : '') + location.hash);
    }
    return sessionStorage.getItem(PREVIEW) === '1';
  } catch {
    return false;
  }
}

const preview = previewing();
let current = read();
const listeners = new Set<(r: Race | null) => void>();

export const blackCat = (r: Race | null) => preview || (!!r && r.hypersnap > r.farcaster);
const apply = () => document.documentElement.classList.toggle('black-cat', blackCat(current));
apply(); // before React draws anything

let asked = false;
function refresh() {
  if (asked) return;
  asked = true;
  fetch('/api/race')
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      if (!d || !Number.isFinite(d.farcaster) || !Number.isFinite(d.hypersnap)) return;
      current = { farcaster: d.farcaster, hypersnap: d.hypersnap };
      try {
        localStorage.setItem(KEY, JSON.stringify(current));
      } catch {
        /* fine: just not remembered */
      }
      apply();
      listeners.forEach((l) => l(current));
    })
    .catch(() => {});
}

export function useRace() {
  const [race, setRace] = useState(current);
  useEffect(() => {
    listeners.add(setRace);
    refresh();
    return () => {
      listeners.delete(setRace);
    };
  }, []);
  return { race, black: blackCat(race), preview };
}
