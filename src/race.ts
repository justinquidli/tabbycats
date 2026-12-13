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

// Appearance (⚙ Settings): the sign-in race decides (the default), or always light, always dark, or
// the device's own setting. The logo still shows the race either way.
export type Theme = 'race' | 'light' | 'dark' | 'device';
const THEME = 'tabbycats:theme';
const THEMES: Theme[] = ['race', 'light', 'dark', 'device'];
export function chosenTheme(): Theme {
  try {
    const v = localStorage.getItem(THEME) as Theme;
    return THEMES.includes(v) ? v : 'race';
  } catch {
    return 'race';
  }
}
const deviceDark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const dark = () => {
  const th = chosenTheme();
  if (th === 'light') return false;
  if (th === 'dark') return true;
  if (th === 'device') return !!deviceDark?.matches;
  return blackCat(current);
};
const apply = () => {
  const on = dark();
  document.documentElement.classList.toggle('black-cat', on);
  // the phone's status bar and the installed app's title bar match the backdrop
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', on ? '#120e0b' : '#FFC000');
  document.querySelector('link[rel="icon"]')?.setAttribute('href', on ? '/pfp-black.png' : '/favicon.png'); // the browser tab's cat too
};
apply(); // before React draws anything
deviceDark?.addEventListener('change', () => chosenTheme() === 'device' && apply());
const themeListeners = new Set<(th: Theme) => void>();
export function setTheme(th: Theme) {
  try {
    if (th === 'race') localStorage.removeItem(THEME);
    else localStorage.setItem(THEME, th);
  } catch {
    /* fine: this visit only */
  }
  apply();
  themeListeners.forEach((l) => l(th));
}
export function useTheme(): Theme {
  const [th, setTh] = useState(chosenTheme);
  useEffect(() => {
    themeListeners.add(setTh);
    return () => {
      themeListeners.delete(setTh);
    };
  }, []);
  return th;
}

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
  useTheme(); // redraw when the theme changes
  const [, setDevice] = useState(0);
  useEffect(() => {
    listeners.add(setRace);
    refresh();
    const onDevice = () => setDevice((n) => n + 1);
    deviceDark?.addEventListener('change', onDevice);
    return () => {
      listeners.delete(setRace);
      deviceDark?.removeEventListener('change', onDevice);
    };
  }, []);
  // black: the race says Hypersnap leads (the logo's badge); dark: the app is dark now, so the logo is the black cat
  return { race, black: blackCat(race), dark: dark(), preview };
}
