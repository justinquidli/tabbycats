import { useEffect, useState } from 'react';

// Appearance (⚙ Settings): Tabby Cat (light, the default), Black Cat (dark), or the device's own
// light or dark setting. Remembered on this device and applied before the first paint, so there's no
// flash of the wrong colours on load. In Black Cat the logo and the browser tab's icon are the black cat.

export type Theme = 'light' | 'dark' | 'device';
const KEY = 'tabbycats:theme';
const THEMES: Theme[] = ['light', 'dark', 'device'];

export function chosenTheme(): Theme {
  try {
    const v = localStorage.getItem(KEY) as Theme;
    return THEMES.includes(v) ? v : 'light';
  } catch {
    return 'light';
  }
}

const deviceDark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
const isDark = () => {
  const th = chosenTheme();
  return th === 'dark' || (th === 'device' && !!deviceDark?.matches);
};

const listeners = new Set<() => void>();
function apply() {
  const on = isDark();
  document.documentElement.classList.toggle('black-cat', on);
  // the phone's status bar and the installed app's title bar match the backdrop
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', on ? '#120e0b' : '#FFC000');
  document.querySelector('link[rel="icon"]')?.setAttribute('href', on ? '/pfp-black.png' : '/favicon.png'); // the browser tab's cat too
  listeners.forEach((l) => l());
}
apply(); // before React draws anything
deviceDark?.addEventListener('change', () => chosenTheme() === 'device' && apply());
try {
  localStorage.removeItem('tabbycats:race'); // left over from the sign-in race, which used to pick the colours
} catch {
  /* fine */
}

export function setTheme(th: Theme) {
  try {
    if (th === 'light') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, th);
  } catch {
    /* fine: this visit only */
  }
  apply();
}

/** The chosen theme, and whether the app is dark right now */
export function useTheme(): { theme: Theme; dark: boolean } {
  const [, redraw] = useState(0);
  useEffect(() => {
    const l = () => redraw((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return { theme: chosenTheme(), dark: isDark() };
}
