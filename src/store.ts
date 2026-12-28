import { useEffect, useState } from 'react';
import type { Network } from './api';
import type { Source } from './sources';

export type ColumnKind = 'all' | 'following' | 'favorites' | 'notifications' | 'list' | 'channel' | 'cats' | 'keywords' | 'links' | 'strays';

export interface Channel {
  id: string;
  name: string;
  url: string; // casts in the channel carry this as their parent URL
  image?: string;
}

export interface Member {
  fid: number;
  username?: string;
}

export interface Credit {
  network: Network;
  fid: number;
  username?: string;
}

export interface Column {
  id: string;
  source: Source; // combined, or only what's exclusive to one network
  kind: ColumnKind;
  name: string;
  emoji: string;
  icon?: string; // an image instead of the emoji (a person's tab shows their picture)
  handle?: string; // following: whose follows to show
  members?: Member[]; // list
  description?: string; // custom feeds: shown in share-link previews
  channel?: Channel; // channel feeds
  words?: string[]; // keyword feeds: words, phrases or #hashtags to watch for
  only?: string[]; // lists: optionally, only casts with these words
  by?: Credit; // who first made this feed, when it came from someone else's share link (kept through edits and re-shares)
  from?: string; // added from a share link with this id (synced or a copy)
  forked?: boolean; // forked on purpose: its own list now (sharing it makes a new one, never touches the original)
  rev?: number; // a synced list's revision last accepted (an older one is never taken over it)
  listed?: boolean; // your synced list is shown on your profile, for any app (on unless set to false)
  remote?: string; // a list from another app's link (portable list): kept in step with it
  live?: { id: string; token?: string }; // a synced shared feed: with token you curate it, without you follow it
  hideReplies?: boolean;
  threadReplies?: boolean;
  stickerUses?: boolean; // notifications: the daily count of your stickers used (on unless turned off)
  stickerPin?: boolean; // notifications: today's sticker count stays on top (pinned unless unpinned)
  packOwner?: boolean;
  addedAt?: number; // shared tabs: when it joined this board (for the one-time "treat the curator" ask)
  curatorAsked?: boolean; // shared tabs: that ask has been shown and answered // notifications: this account made a sticker pack (shows that setting) // Notifications: also replies deeper in threads you started
  hideVia?: { fid: number; name: string }[]; // apps whose casts this tab hides ("via Terminus")
  langs?: string[]; // only casts in these languages (by writing system, see lang.ts); none: every language
  forkedFrom?: { by: Credit; id?: string; url?: string; rev?: number }; // a fork or copy of someone else's list: yours now; whose it was (kept in its data, not shown)
  pending?: true; // your synced list, edited while you weren't signed in here: published (signed) once you sign in
  signedBy?: number; // a list followed from another app's link: the curator whose signature the version we have carries (later versions must carry it too)
  own?: { hideReplies?: true; hideVia?: true; langs?: true }; // a synced list's view settings you changed yourself: the curator's later changes to these don't replace yours
  onlyVia?: { fid: number; name: string }; // only casts posted from this app (a client's tab: tap an app's name on a cast)
  shareMode?: 'copy' | 'live'; // how this tab is shared: their own copy, or synced with yours (remembered once picked)
  strays?: { day: string; fids: number[] }; // strays: today's picks (reshuffled daily or on demand)
}

export interface MutedAccount {
  network: Network;
  fid: number;
  username?: string;
}

/** One of your boards. The open board's tabs live in AppState.columns (so everything that adds or changes
 *  a tab works on the board you're looking at); the others keep theirs here, resting. */
export interface BoardMeta {
  id: string;
  name: string;
  emoji: string;
  columns?: Column[]; // only for boards that aren't open
  seen?: number; // when you last left it (its Notifications tab shows a dot for anything newer)
}

export interface AppState {
  columns: Column[];
  muted: MutedAccount[];
  onboarded: boolean;
  lastSource: Source; // default for the next "Create a new feed"
  boards?: BoardMeta[]; // only once you've made a second board: before that, there's just the board
  board?: string; // the open board's id
}

const KEY = 'tabbycats:v3';
const PREVIOUS = 'tabbycats:v2'; // feeds tied to one network (before combined feeds)

export const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2);

// Linkcast's own icon (linkcast.xyz), shown for the Linkcast feed
export const LINKCAST_ICON = 'https://linkcast.xyz/icon.svg';

export function presetColumn(source: Source, kind: ColumnKind): Column {
  if (kind === 'all') {
    if (source === 'farcaster') return { id: newId(), source, kind, name: 'Farcaster', emoji: '⛩️' };
    if (source === 'hypersnap') return { id: newId(), source, kind, name: 'Hypersnap', emoji: '🫰' };
    return { id: newId(), source, kind, name: 'Straight from Tap', emoji: '🌊' };
  }
  if (kind === 'following') return { id: newId(), source, kind, name: 'Following', emoji: '👥' };
  if (kind === 'notifications') return { id: newId(), source, kind, name: 'Notifications', emoji: '🔔' };
  if (kind === 'favorites') return { id: newId(), source, kind, name: 'Favorites', emoji: '💛' };
  if (kind === 'cats') return { id: newId(), source, kind, name: 'Cats', emoji: '🐈' };
  if (kind === 'links') return { id: newId(), source, kind, name: 'Linkcast', emoji: '🔗' };
  if (kind === 'strays') return { id: newId(), source, kind, name: 'Strays', emoji: '🐈‍⬛', hideReplies: true }; // their own casts, not reply streams
  if (kind === 'keywords') return { id: newId(), source, kind, name: 'Keywords', emoji: '🔎', words: [] };
  if (kind === 'channel') return { id: newId(), source, kind, name: 'Channel', emoji: '📺' };
  return { id: newId(), source, kind, name: 'Custom feed', emoji: '📋', members: [] };
}

// What a new board can start with (picked on the welcome screen). Three different tabs by default:
// everything as it lands, the cats, and the day's links. The rest are one tap away.
export const STARTERS = [
  { key: 'tap', label: '🌊 Straight from Tap', col: () => presetColumn('combined', 'all'), on: true },
  { key: 'cats', label: '🐈 Cats', col: () => presetColumn('combined', 'cats'), on: true },
  { key: 'links', label: '🔗 Linkcast', col: () => presetColumn('combined', 'links'), on: true },
  { key: 'farcaster', label: '⛩️ Farcaster', col: () => presetColumn('farcaster', 'all'), on: false },
  { key: 'hypersnap', label: '🫰 Hypersnap', col: () => presetColumn('hypersnap', 'all'), on: false },
  { key: 'strays', label: '🐈‍⬛ Strays', col: () => presetColumn('combined', 'strays'), on: false },
] as const;
export type StarterKey = (typeof STARTERS)[number]['key'];
export const starterColumns = (picks: StarterKey[] = STARTERS.filter((s) => s.on).map((s) => s.key)): Column[] =>
  STARTERS.filter((s) => picks.includes(s.key)).map((s) => s.col());

function initial(): AppState {
  const fallback: AppState = { columns: [], muted: [], onboarded: false, lastSource: 'combined' };
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(saved?.columns)) {
      // Swap the first default icons for the network ones, unless someone picked their own
      const icons: Record<string, [string, string]> = { farcaster: ['🟣', '⛩️'], hypersnap: ['🟠', '🫰'] };
      const renamed: Record<string, [string, string]> = { farcaster: ['Farcaster only', 'Farcaster'], hypersnap: ['Hypersnap only', 'Hypersnap'] };
      const upgrade = (raw: Column) => {
        // Other apps' lists added before Dec 15 filed their curator as "forked from" (no credit line, no ✓):
        // a followed list's curator is its credit
        const c: Column =
          raw.remote && !raw.by && raw.forkedFrom?.by && raw.forkedFrom.url === raw.remote ? (({ forkedFrom: _, ...rest }) => ({ ...rest, by: raw.forkedFrom!.by }))(raw) : raw;
        if (c.kind === 'all' && c.source === 'combined' && (c.name === 'All' || c.name === 'Straight from the Tap')) return { ...c, name: 'Straight from Tap' };
        if (c.kind === 'links' && c.name === 'Links') return { ...c, name: 'Linkcast' };
        if (c.kind !== 'all' || !icons[c.source]) return c;
        const emoji = c.emoji === icons[c.source][0] ? icons[c.source][1] : c.emoji;
        const name = c.name === renamed[c.source][0] ? renamed[c.source][1] : c.name; // feeds now show where posts were written
        return { ...c, emoji, name };
      };
      const columns = (saved.columns as Column[]).map(upgrade);
      const boards = Array.isArray(saved.boards) ? (saved.boards as BoardMeta[]).map((b) => (b.columns ? { ...b, columns: b.columns.map(upgrade) } : b)) : undefined;
      return { ...fallback, ...saved, columns, ...(boards ? { boards } : {}) };
    }

    // Upgrade from per-network feeds: start with the new defaults, keep one Following feed
    // and every custom feed (now combined), and drop the near-duplicate per-network "All" feeds.
    const old = JSON.parse(localStorage.getItem(PREVIOUS) ?? 'null');
    if (Array.isArray(old?.columns)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const oldCols = old.columns as any[];
      const following = oldCols.find((c) => c.kind === 'following');
      const keep: Column[] = [
        ...(following
          ? [{ ...presetColumn('combined', 'following'), name: following.name, emoji: following.emoji, handle: following.handle, hideReplies: following.hideReplies }]
          : []),
        ...oldCols
          .filter((c) => c.kind === 'list')
          .map((c) => ({ id: c.id, source: 'combined' as Source, kind: 'list' as ColumnKind, name: c.name, emoji: c.emoji, members: c.members ?? [], hideReplies: c.hideReplies })),
      ];
      return { ...fallback, onboarded: true, muted: old.muted ?? [], columns: [...starterColumns(), ...keep] };
    }
  } catch {
    /* storage unavailable or corrupt: start fresh */
  }
  return fallback;
}

export function loadMutedFids(): number[] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!Array.isArray(saved?.muted)) return [];
    return saved.muted.map((m: MutedAccount) => Number(m?.fid)).filter((f: number) => Number.isSafeInteger(f) && f > 0);
  } catch {
    return null;
  }
}

export function useAppState() {
  const [state, setState] = useState<AppState>(initial);
  useEffect(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* private mode etc. — board just won't persist */
    }
  }, [state]);
  return [state, setState] as const;
}
