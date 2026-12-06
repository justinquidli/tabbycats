// Muted mini apps: "Mute <app>" in a cast's ··· menu hides every cast that links to that mini app, in
// every tab, on this device (like muting an account). A mini app is known by its site, so muted casts
// never show, not even for a moment. Kept in localStorage; carried by the QR move.
import { useSyncExternalStore } from 'react';

export interface MutedApp {
  name: string; // from the app's card, e.g. "BASED SLOTS"
  keys: string[]; // its site(s): "basedslots.com", or "farcaster.xyz/miniapps/<id>" for a Farcaster app link
}

const KEY = 'tabbycats:muted-apps';
const read = (): MutedApp[] => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return clean(v);
  } catch {
    return [];
  }
};
export const clean = (v: unknown): MutedApp[] =>
  (Array.isArray(v) ? v : [])
    .filter((a) => a && typeof a.name === 'string' && Array.isArray(a.keys))
    .map((a) => ({ name: String(a.name).slice(0, 60), keys: (a.keys as unknown[]).filter((k): k is string => typeof k === 'string' && /^[a-z0-9.-]+(\/miniapps\/[\w-]+)?$/.test(k)).slice(0, 4) }))
    .filter((a) => a.keys.length)
    .slice(0, 500);

let apps: MutedApp[] = read();
let keys = new Set(apps.flatMap((a) => a.keys));
const subs = new Set<() => void>();
const save = (next: MutedApp[]) => {
  apps = next;
  keys = new Set(apps.flatMap((a) => a.keys));
  try {
    localStorage.setItem(KEY, JSON.stringify(apps));
  } catch {
    /* private mode: this visit only */
  }
  subs.forEach((f) => f());
};
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) {
      apps = read();
      keys = new Set(apps.flatMap((a) => a.keys));
      subs.forEach((f) => f());
    }
  });

// A link's mini-app key: its site, or for Farcaster's own app links (farcaster.xyz/miniapps/<id>/...) that app
export function appKey(url: string): string | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const m = u.pathname.match(/^\/(?:~\/)?mini-?apps\/([\w-]+)/i);
    if ((host === 'farcaster.xyz' || host === 'warpcast.com') && m) return `${host}/miniapps/${m[1].toLowerCase()}`;
    return host;
  } catch {
    return null;
  }
}

export const mutedAppKeys = () => keys;
export const currentMutedApps = () => apps;
export const hasMutedApp = (urls: (string | undefined)[]) => keys.size > 0 && urls.some((u) => !!u && keys.has(appKey(u) ?? ''));
export function muteApp(app: MutedApp) {
  const fresh = app.keys.filter((k) => !keys.has(k));
  if (!fresh.length) return;
  save([...apps, { name: app.name, keys: fresh }]);
}
export const unmuteApp = (app: MutedApp) => save(apps.filter((a) => a !== app));
export const addMutedApps = (more: MutedApp[]) => {
  const next = [...apps];
  for (const a of more) if (!a.keys.some((k) => keys.has(k))) next.push(a);
  if (next.length !== apps.length) save(next);
};

const subscribe = (f: () => void) => (subs.add(f), () => subs.delete(f));
export const useMutedApps = () => useSyncExternalStore(subscribe, () => apps);
