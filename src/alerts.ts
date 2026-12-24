// Unread notifications badge (tab title, favicon dot, installed web app Dock/taskbar badge) and
// opt-in desktop browser alerts for high-signal events (replies, quotes, mentions and treats).
// Never asks for notification permission on load; only when the user turns alerts on in settings.
import { useSyncExternalStore } from 'react';
import { type Cast, getProfile, peekProfile } from './api';
import { openThread } from './ThreadView';
import { t } from './i18n';

const BASE_TITLE = 'TabbyCats';
const PREF_KEY = 'tabbycats:desktop-alerts';
const COALESCE_MS = 1200;
const BURST_WINDOW_MS = 4000;

export type AlertKind = 'reply' | 'followup' | 'thread' | 'quote' | 'mention' | 'treat';

export interface AlertEvent {
  key: string; // stable dedupe key, e.g. "c:<hash>" or "t:<hash|ts>"
  boardId: string; // which board's Notifications tab received it ('main' when single-board)
  background?: boolean; // true when coming from a resting board you're not currently viewing
  kind: AlertKind;
  cast?: Cast; // opens its thread when clicked
  authorName?: string; // pre-resolved label (e.g. treat sender)
  body?: string;
}

// ---- Opt-in desktop alerts preference ----
type AlertState = {
  supported: boolean;
  enabled: boolean;
  permission: NotificationPermission | 'unsupported';
};

const hasNotificationApi = () => typeof window !== 'undefined' && 'Notification' in window;

function readEnabled(): boolean {
  try {
    return localStorage.getItem(PREF_KEY) === '1';
  } catch {
    return false;
  }
}

function computeState(): AlertState {
  if (!hasNotificationApi()) return { supported: false, enabled: false, permission: 'unsupported' };
  const permission = Notification.permission;
  const enabled = permission === 'granted' && readEnabled();
  return { supported: true, enabled, permission };
}

let prefState: AlertState = computeState();
const prefSubs = new Set<() => void>();

function refreshPrefState() {
  const next = computeState();
  if (next.supported === prefState.supported && next.enabled === prefState.enabled && next.permission === prefState.permission) return;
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
  }
  refreshPrefState();
  return prefState;
}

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

function totalUnread(): number {
  let n = 0;
  for (const s of unreadByBoard.values()) n += s.size;
  return n;
}

function isWindowAway(): boolean {
  if (typeof document === 'undefined') return false;
  return document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus());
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
  if (!ev.cast) return t('Someone');
  const cached = peekProfile(ev.cast.network, ev.cast.fid);
  if (cached?.username) return `@${cached.username}`;
  if (cached?.display) return cached.display;
  try {
    const p = await Promise.race([
      getProfile(ev.cast.network, ev.cast.fid),
      new Promise<null>((r) => setTimeout(() => r(null), 1500)),
    ]);
    if (p?.username) return `@${p.username}`;
    if (p?.display) return p.display;
  } catch {
    /* fall through */
  }
  return `fid:${ev.cast.fid}`;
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
  // If the user already came back to the active board before the coalesce timer fired, skip active-board pings
  const relevant = isWindowAway() ? batch : batch.filter((ev) => ev.background || ev.boardId !== activeBoardId);
  if (!relevant.length) return;

  lastFiredAt = Date.now();
  const latest = relevant[relevant.length - 1];
  const who = await resolveAuthor(latest);
  const title = relevant.length === 1 ? alertTitle(latest.kind, who) : BASE_TITLE;
  const body =
    relevant.length === 1
      ? trimBody(latest.body ?? latest.cast?.text) || t('Open TabbyCats to view')
      : t('{n} new notifications (latest from {who})', { n: relevant.length, who });

  try {
    const n = new Notification(title, {
      body,
      icon: '/icon-192.png',
      badge: '/favicon.png',
      tag: relevant.length > 1 ? 'tabbycats-alerts' : `tabbycats-${latest.key}`,
    });
    n.onclick = () => {
      window.focus();
      n.close();
      if (relevant.length === 1 && latest.cast) openThread(latest.cast);
    };
  } catch {
    /* some environments block Notification constructor */
  }
}

/** Report a genuinely new high-signal notification arriving live. */
export function reportAlert(ev: AlertEvent) {
  if (reportedKeys.has(ev.key)) return;
  reportedKeys.add(ev.key);
  if (reportedKeys.size > MAX_REPORTED) {
    const first = reportedKeys.values().next().value;
    if (first) reportedKeys.delete(first);
  }

  const away = isWindowAway();
  const otherBoard = !!ev.background || ev.boardId !== activeBoardId;
  if (!away && !otherBoard) return;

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
  const onReturn = () => {
    if (!isWindowAway()) clearBoardUnread(activeBoardId);
    refreshPrefState();
  };
  window.addEventListener('focus', onReturn);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) onReturn();
  });
  window.addEventListener('storage', (e) => {
    if (e.key === PREF_KEY) refreshPrefState();
  });
}
