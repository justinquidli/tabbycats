// Unread notifications badge (tab title, favicon dot, installed web app Dock/taskbar badge) and
// opt-in desktop browser alerts for live notifications.
// Never asks for notification permission on load; only when the user turns alerts on or tests them.
import { useSyncExternalStore } from 'react';
import { type Cast, getProfile, peekProfile } from './api';
import { openThread } from './ThreadView';
import { t } from './i18n';

const BASE_TITLE = 'TabbyCats';
const PREF_KEY = 'tabbycats:desktop-alerts';
const ALL_KEY = 'tabbycats:desktop-alerts-all';
const COALESCE_MS = 1200;
const BURST_WINDOW_MS = 4000;

export type AlertKind = 'reply' | 'followup' | 'thread' | 'quote' | 'mention' | 'treat' | 'like' | 'recast' | 'follow';

export interface AlertEvent {
  key: string; // stable dedupe key, e.g. "c:<hash>" or "t:<hash|ts>"
  boardId: string; // which board's Notifications tab received it ('main' when single-board)
  background?: boolean; // true when coming from a resting board you're not currently viewing
  kind: AlertKind;
  cast?: Cast; // opens its thread when clicked
  actorFid?: number; // for like/recast/follow when cast isn't the actor's
  actorNetwork?: 'farcaster' | 'hypersnap';
  authorName?: string; // pre-resolved label (e.g. treat sender)
  body?: string;
}

// ---- Minimal notification-only service worker registration ----
let swReady: Promise<ServiceWorkerRegistration | null> | null = null;
function getSwRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return Promise.resolve(null);
  if (!swReady) {
    swReady = navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then(() => navigator.serviceWorker.ready)
      .catch(() => null);
  }
  return swReady;
}

if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'tabbycats:open-thread' && e.data.cast) openThread(e.data.cast);
  });
}

// ---- Opt-in desktop alerts preference ----
type AlertState = {
  supported: boolean;
  enabled: boolean;
  includeReactions: boolean;
  permission: NotificationPermission | 'unsupported';
};

const hasNotificationApi = () => typeof window !== 'undefined' && 'Notification' in window;

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function computeState(): AlertState {
  if (!hasNotificationApi()) return { supported: false, enabled: false, includeReactions: false, permission: 'unsupported' };
  const permission = Notification.permission;
  const enabled = permission === 'granted' && readFlag(PREF_KEY);
  return { supported: true, enabled, includeReactions: readFlag(ALL_KEY), permission };
}

let prefState: AlertState = computeState();
const prefSubs = new Set<() => void>();

function refreshPrefState() {
  const next = computeState();
  if (
    next.supported === prefState.supported &&
    next.enabled === prefState.enabled &&
    next.includeReactions === prefState.includeReactions &&
    next.permission === prefState.permission
  )
    return;
  prefState = next;
  prefSubs.forEach((fn) => fn());
}

const subscribePref = (fn: () => void) => (prefSubs.add(fn), () => prefSubs.delete(fn));
export const useDesktopAlerts = () => useSyncExternalStore(subscribePref, () => prefState);

/** Toggle opt-in desktop alerts. Prompts for browser permission only when turning on. */
export async function setDesktopAlerts(on: boolean): Promise<AlertState> {
  if (!hasNotificationApi()) return prefState;
  if (!on) {
    try {
      localStorage.removeItem(PREF_KEY);
    } catch {
      /* ignore */
    }
    refreshPrefState();
    return prefState;
  }
  let perm = Notification.permission;
  if (perm === 'default') {
    try {
      perm = await Notification.requestPermission();
    } catch {
      perm = Notification.permission;
    }
  }
  if (perm === 'granted') {
    try {
      localStorage.setItem(PREF_KEY, '1');
    } catch {
      /* private mode: this visit only */
    }
    void getSwRegistration();
  }
  refreshPrefState();
  return prefState;
}

/** Also alert for likes, recasts and new followers (off by default to keep alerts quiet). */
export function setIncludeReactions(on: boolean) {
  try {
    if (on) localStorage.setItem(ALL_KEY, '1');
    else localStorage.removeItem(ALL_KEY);
  } catch {
    /* ignore */
  }
  refreshPrefState();
}

export const alertsIncludeReactions = () => prefState.includeReactions;

// ---- Favicon dot (drawn once per theme icon on a 64x64 canvas) ----
const badgedFavicons = new Map<string, Promise<string | null>>();
let faviconBadged = false;

function iconLink(): HTMLLinkElement | null {
  return typeof document === 'undefined' ? null : document.querySelector<HTMLLinkElement>('link[rel="icon"]');
}

function baseFavicon(): string {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('black-cat') ? '/pfp-black.png' : '/favicon.png';
}

function getBadgedFavicon(src: string): Promise<string | null> {
  const cached = badgedFavicons.get(src);
  if (cached) return cached;
  const p = new Promise<string | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 64;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, size, size);
        // Burnt-orange dot with warm cream ring so it stands out on both light and dark tab bars
        const cx = size - 15;
        const cy = 15;
        ctx.beginPath();
        ctx.arc(cx, cy, 13, 0, Math.PI * 2);
        ctx.fillStyle = '#fff8ea';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(cx, cy, 9.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ec5800';
        ctx.fill();
        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
  badgedFavicons.set(src, p);
  return p;
}

function applyBadge(count: number) {
  if (typeof document === 'undefined') return;
  document.title = count > 0 ? `(${count}) ${BASE_TITLE}` : BASE_TITLE;

  const link = iconLink();
  if (link) {
    const base = baseFavicon();
    if (count > 0) {
      faviconBadged = true;
      void getBadgedFavicon(base).then((url) => {
        if (url && faviconBadged && baseFavicon() === base) link.href = url;
      });
    } else if (faviconBadged) {
      faviconBadged = false;
      link.href = base;
    }
  }

  // Installed desktop/mobile web app (PWA): native OS Dock / taskbar unread badge
  const nav = navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  if (count > 0) nav.setAppBadge?.(count).catch(() => {});
  else nav.clearAppBadge?.().catch(() => {});
}

// ---- Unread tracking across boards ----
let activeBoardId = 'main';
const unreadByBoard = new Map<string, Set<string>>();
const reportedKeys = new Set<string>(); // prevents duplicate alerts across tabs/networks
const MAX_REPORTED = 500;
let testBadgeTimer: ReturnType<typeof setTimeout> | null = null;

function totalUnread(): number {
  let n = 0;
  for (const s of unreadByBoard.values()) n += s.size;
  return n;
}

function isWindowAway(): boolean {
  if (typeof document === 'undefined') return false;
  return document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus());
}

/** True when a Notifications column is currently visible in the user's viewport on the open board. */
function notificationsVisibleOnScreen(): boolean {
  if (typeof document === 'undefined') return false;
  const cols = document.querySelectorAll<HTMLElement>('section.column[data-kind="notifications"]');
  for (const el of cols) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.right > 40 && r.left < window.innerWidth - 40) return true;
  }
  return false;
}

/** Keep track of which board is open and clear its unread badge when focused. */
export function setActiveBoard(boardId: string) {
  activeBoardId = boardId || 'main';
  if (!isWindowAway()) clearBoardUnread(activeBoardId);
}

/** Clear unread count for a specific board (e.g. when returning to it or viewing its Notifications). */
export function clearBoardUnread(boardId: string) {
  const id = boardId || 'main';
  if (!unreadByBoard.has(id)) return;
  unreadByBoard.delete(id);
  applyBadge(totalUnread());
}

// ---- OS Notification delivery (Service Worker first for PWA/mobile reliability, then Notification constructor) ----
async function showOsNotification(
  title: string,
  options: NotificationOptions & { data?: { cast?: Cast } },
  onClickCast?: Cast,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!hasNotificationApi()) return { ok: false, error: t('This browser does not support desktop notifications.') };
  if (Notification.permission !== 'granted') return { ok: false, error: t('Notification permission is not granted.') };

  // Prefer ServiceWorkerRegistration.showNotification when active (works on desktop PWAs & mobile Chrome)
  const reg = await Promise.race([getSwRegistration(), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
  if (reg && 'showNotification' in reg) {
    try {
      await reg.showNotification(title, options);
      return { ok: true };
    } catch {
      /* fall through to window.Notification */
    }
  }
  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      window.focus();
      n.close();
      if (onClickCast) openThread(onClickCast);
    };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message || t("Couldn't show a browser notification here.") };
  }
}

/** Send a real test alert and flash the tab/Dock badge for 4s so the user can verify OS delivery. */
export async function sendTestAlert(): Promise<{ ok: boolean; message: string }> {
  const state = await setDesktopAlerts(true);
  if (!state.supported) return { ok: false, message: t('This browser does not support desktop notifications.') };
  if (state.permission === 'denied') {
    return { ok: false, message: t('Blocked in your browser or OS settings. Allow notifications for tabbycats.party to turn this on.') };
  }
  if (!state.enabled) return { ok: false, message: t('Notification permission was dismissed. Try again and choose Allow.') };

  // Flash badge for 4s so tab title, favicon dot, and Dock badge can be verified immediately
  if (testBadgeTimer) clearTimeout(testBadgeTimer);
  applyBadge(Math.max(1, totalUnread()));
  testBadgeTimer = setTimeout(() => {
    testBadgeTimer = null;
    applyBadge(totalUnread());
  }, 4000);

  const res = await showOsNotification(BASE_TITLE, {
    body: t('Desktop alerts are working 🐾'),
    icon: '/icon-192.png',
    badge: '/favicon.png',
    tag: 'tabbycats-test',
  });
  if (!res.ok) return { ok: false, message: res.error };
  return {
    ok: true,
    message: t("Test sent! Don't see a banner? Check your OS notification settings (e.g. macOS System Settings → Notifications → your browser or TabbyCats) and Focus / Do Not Disturb."),
  };
}

// ---- Burst-coalesced desktop alerts ----
let pendingAlerts: AlertEvent[] = [];
let coalesceTimer: ReturnType<typeof setTimeout> | null = null;
let lastFiredAt = 0;

function trimBody(s?: string): string {
  const clean = (s ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > 140 ? clean.slice(0, 139) + '…' : clean;
}

async function resolveAuthor(ev: AlertEvent): Promise<string> {
  if (ev.authorName) return ev.authorName;
  const fid = ev.actorFid ?? ev.cast?.fid;
  const net = ev.actorNetwork ?? ev.cast?.network ?? 'farcaster';
  if (!fid) return t('Someone');
  const cached = peekProfile(net, fid);
  if (cached?.username) return `@${cached.username}`;
  if (cached?.display) return cached.display;
  try {
    const p = await Promise.race([getProfile(net, fid), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
    if (p?.username) return `@${p.username}`;
    if (p?.display) return p.display;
  } catch {
    /* fall through */
  }
  return `fid:${fid}`;
}

function alertTitle(kind: AlertKind, who: string): string {
  switch (kind) {
    case 'quote':
      return t('{who} quoted you', { who });
    case 'mention':
      return t('{who} mentioned you', { who });
    case 'thread':
      return t('{who} replied in your thread', { who });
    case 'treat':
      return t('🐟 {who} sent you a treat', { who });
    case 'like':
      return t('❤️ {who} liked your cast', { who });
    case 'recast':
      return t('🔁 {who} recasted you', { who });
    case 'follow':
      return t('👥 {who} followed you', { who });
    case 'reply':
    case 'followup':
    default:
      return t('{who} replied to you', { who });
  }
}

async function flushDesktopAlerts() {
  coalesceTimer = null;
  const batch = pendingAlerts;
  pendingAlerts = [];
  if (!batch.length) return;
  refreshPrefState();
  if (!prefState.enabled) return;

  const away = isWindowAway();
  const notifOnScreen = !away && notificationsVisibleOnScreen();
  const relevant = away || !notifOnScreen ? batch : batch.filter((ev) => ev.background || ev.boardId !== activeBoardId);
  if (!relevant.length) return;

  lastFiredAt = Date.now();
  const latest = relevant[relevant.length - 1];
  const who = await resolveAuthor(latest);
  const title = relevant.length === 1 ? alertTitle(latest.kind, who) : BASE_TITLE;
  const body =
    relevant.length === 1
      ? trimBody(latest.body ?? latest.cast?.text) || t('Open TabbyCats to view')
      : t('{n} new notifications (latest from {who})', { n: relevant.length, who });

  await showOsNotification(
    title,
    {
      body,
      icon: '/icon-192.png',
      badge: '/favicon.png',
      tag: relevant.length > 1 ? 'tabbycats-alerts' : `tabbycats-${latest.key}`,
      data: relevant.length === 1 && latest.cast ? { cast: latest.cast } : undefined,
    },
    relevant.length === 1 ? latest.cast : undefined,
  );
}

/** Report a genuinely new notification arriving live. */
export function reportAlert(ev: AlertEvent) {
  if (ev.kind === 'like' || ev.kind === 'recast' || ev.kind === 'follow') {
    if (!prefState.includeReactions) return;
  }
  if (reportedKeys.has(ev.key)) return;
  reportedKeys.add(ev.key);
  if (reportedKeys.size > MAX_REPORTED) {
    const first = reportedKeys.values().next().value;
    if (first) reportedKeys.delete(first);
  }

  const away = isWindowAway();
  const otherBoard = !!ev.background || ev.boardId !== activeBoardId;
  const notifHidden = !notificationsVisibleOnScreen();
  // Skip only when the user is actively focused on TabbyCats with their Notifications column right in view
  if (!away && !otherBoard && !notifHidden) return;

  // 1. Update tab title, favicon dot, and installed web app Dock/taskbar badge
  const boardId = ev.boardId || 'main';
  let set = unreadByBoard.get(boardId);
  if (!set) {
    set = new Set();
    unreadByBoard.set(boardId, set);
  }
  set.add(ev.key);
  applyBadge(totalUnread());

  // 2. Queue opt-in desktop alert (burst-coalesced)
  refreshPrefState();
  if (!prefState.enabled) return;
  pendingAlerts.push(ev);
  if (!coalesceTimer) {
    const wait = Date.now() - lastFiredAt < BURST_WINDOW_MS ? BURST_WINDOW_MS : COALESCE_MS;
    coalesceTimer = setTimeout(() => void flushDesktopAlerts(), wait);
  }
}

// Clear active board's unread badge when returning to TabbyCats; keep preference synced across tabs
if (typeof window !== 'undefined') {
  if (prefState.enabled) void getSwRegistration();
  const onReturn = () => {
    if (!isWindowAway()) clearBoardUnread(activeBoardId);
    refreshPrefState();
  };
  window.addEventListener('focus', onReturn);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) onReturn();
  });
  window.addEventListener('storage', (e) => {
    if (e.key === PREF_KEY || e.key === ALL_KEY) refreshPrefState();
  });
}
