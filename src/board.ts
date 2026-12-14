// Move your whole board (feeds, their order, mutes) to another device with a one-time link.
// Sign-ins stay behind: each device makes its own posting key. The link only says which accounts
// you were signed in with (public: network, account number, username), so the new device can offer
// to sign in to the same ones. No key ever goes in it.
import type { Network } from './api';
import { loadAccounts } from './account';
import { cleanWords } from './keywords';
import { upgradeLangs } from './lang';
import { type MutedApp, clean as cleanApps, currentMutedApps as mutedApps } from './mutedApps';
import type { AppState, Column, ColumnKind, Credit, Member, MutedAccount } from './store';
import { MAX_BOARDS, hasBoards, openBoard } from './boards';
import type { Source } from './sources';
import { packUrls } from './stickers';
import { type Theme, chosenTheme } from './theme';
import { type Locale, chosenLocale } from './i18n';

export interface SignedIn {
  network: Network;
  fid: number;
  username?: string;
}
export interface Board {
  columns: Column[];
  muted: MutedAccount[];
  signedIn: SignedIn[];
  packs: string[]; // sticker pack links
  apps: MutedApp[]; // muted mini apps
  theme: Theme; // Settings › Appearance
  lang: Locale | 'auto'; // Settings › Language
  boards?: { name: string; emoji: string; columns: Column[] }[]; // every board, when there's more than one (columns: the open one's)
  open?: number; // which of them was open
}

export async function makeBoardLink(state: AppState): Promise<string> {
  const res = await fetch('/api/boards', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      columns: state.columns,
      ...(hasBoards(state)
        ? {
            boards: state.boards!.map((b) => ({ name: b.name, emoji: b.emoji, columns: b.id === openBoard(state)?.id ? state.columns : b.columns ?? [] })),
            open: Math.max(0, state.boards!.findIndex((b) => b.id === openBoard(state)?.id)),
          }
        : {}),
      muted: state.muted,
      signedIn: Object.entries(loadAccounts()).map(([network, a]) => ({ network, fid: a!.fid, username: a!.username })),
      packs: packUrls(),
      apps: mutedApps(),
      theme: chosenTheme() === 'light' ? undefined : chosenTheme(),
      lang: chosenLocale() === 'auto' ? undefined : chosenLocale(),
    }),
  }).catch(() => null);
  if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error ?? "Couldn't make a link right now");
  return (await res.json()).url;
}

export const boardIdFromUrl = () => location.pathname.match(/^\/b\/([A-Za-z0-9]{12})$/)?.[1];
/** A board link's id, from pasted text (the home-screen app on iPhone can't be opened by a link, so people paste it) */
export const boardIdFromText = (text: string) => text.match(/\/b\/([A-Za-z0-9]{12})(?![A-Za-z0-9])/)?.[1];

/** Fetch a board link's contents. Opening it uses it up. */
export async function takeBoard(id: string): Promise<Board> {
  const res = await fetch(`/api/boards/${id}`, { method: 'POST' }).catch(() => null);
  if (!res?.ok) throw new Error((await res?.json().catch(() => null))?.error ?? "Couldn't open this link");
  const board = cleanBoard(await res.json());
  if (!board) throw new Error("This link doesn't hold a board");
  return board;
}

// Anyone can make a board link, so treat its contents as untrusted: keep only well-formed fields.
const SOURCES: Source[] = ['combined', 'farcaster', 'hypersnap'];
const KINDS: ColumnKind[] = ['all', 'following', 'favorites', 'notifications', 'list', 'channel', 'cats', 'keywords', 'links', 'strays'];
const NETS: Network[] = ['farcaster', 'hypersnap'];
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, '').slice(0, max) : undefined);
const isFid = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const username = (v: unknown) => (typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(v) ? v : undefined);
const https = (v: unknown) => {
  const s = str(v, 500);
  return s && /^https:\/\//i.test(s) ? s : undefined;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function cleanColumn(c: any): Column | null {
  if (!c || !SOURCES.includes(c.source) || !KINDS.includes(c.kind)) return null;
  const col: Column = {
    id: str(c.id, 64) || Math.random().toString(36).slice(2),
    source: c.source,
    kind: c.kind,
    name: str(c.name, 60) ?? '',
    emoji: str(c.emoji, 8) || '📋',
  };
  if (c.hideReplies === true) col.hideReplies = true;
  if (Array.isArray(c.hideVia))
    col.hideVia = c.hideVia
      .filter((a: { fid: unknown; name: unknown }) => isFid(a?.fid) && typeof a?.name === 'string')
      .slice(0, 30)
      .map((a: { fid: number; name: string }) => ({ fid: a.fid, name: a.name.slice(0, 40) }));
  if (c.shareMode === 'copy' || c.shareMode === 'live') col.shareMode = c.shareMode;
  // A tab's view settings travel with it (a move that drops one shows a different feed)
  if (c.onlyVia && isFid(c.onlyVia.fid) && typeof c.onlyVia.name === 'string') col.onlyVia = { fid: c.onlyVia.fid, name: c.onlyVia.name.slice(0, 40) };
  if (Array.isArray(c.langs)) {
    const langs = upgradeLangs(c.langs.filter((l: unknown) => typeof l === 'string'));
    if (langs.length) col.langs = langs;
  }
  if (c.threadReplies === true) col.threadReplies = true;
  if (c.stickerUses === false) col.stickerUses = false;
  if (c.stickerPin === false) col.stickerPin = false;
  const icon = https(c.icon); // a person's tab: their picture
  if (icon) col.icon = icon;
  if (c.kind === 'following' || c.kind === 'favorites' || c.kind === 'notifications') {
    const h = str(c.handle, 64);
    if (h) col.handle = h;
  }
  if (c.kind === 'list') {
    col.members = (Array.isArray(c.members) ? c.members : [])
      .filter((m: Member) => isFid(m?.fid))
      .slice(0, 1000)
      .map((m: Member) => ({ fid: m.fid, username: username(m.username) }));
    if (Array.isArray(c.only)) {
      const only = cleanWords(c.only.filter((w: unknown) => typeof w === 'string'));
      if (only.length) col.only = only;
    }
  }
  if (c.kind === 'keywords') col.words = cleanWords(Array.isArray(c.words) ? c.words.filter((w: unknown) => typeof w === 'string') : []);
  if (c.kind === 'channel') {
    const url = https(c.channel?.url) ?? str(c.channel?.url, 500);
    if (!url) return null;
    col.channel = { id: str(c.channel.id, 64) ?? '', name: str(c.channel.name, 60) ?? '', url, image: https(c.channel.image) };
  }
  // Where a shared tab came from, so it keeps syncing (or stays a fork) on the new device
  const d = str(c.description, 200);
  if (d) col.description = d;
  const by = credit(c.by);
  if (by) col.by = by;
  if (c.live && SHARE_ID.test(c.live.id)) {
    col.live = { id: c.live.id };
    if (typeof c.live.token === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(c.live.token)) col.live.token = c.live.token;
  }
  if (typeof c.from === 'string' && SHARE_ID.test(c.from)) col.from = c.from;
  if (c.forked === true) col.forked = true;
  if (Number.isSafeInteger(c.rev) && c.rev > 0) col.rev = c.rev;
  if (c.listed === false || c.listed === true) col.listed = c.listed;
  const remote = https(c.remote);
  if (remote) col.remote = remote;
  if (isFid(c.signedBy)) col.signedBy = c.signedBy;
  const fb = credit(c.forkedFrom?.by);
  if (fb) {
    col.forkedFrom = { by: fb };
    if (typeof c.forkedFrom.id === 'string' && SHARE_ID.test(c.forkedFrom.id)) col.forkedFrom.id = c.forkedFrom.id;
    const u = https(c.forkedFrom.url);
    if (u) col.forkedFrom.url = u;
    if (Number.isSafeInteger(c.forkedFrom.rev) && c.forkedFrom.rev > 0) col.forkedFrom.rev = c.forkedFrom.rev;
  }
  if (c.own && typeof c.own === 'object') {
    const own = Object.fromEntries((['hideReplies', 'hideVia', 'langs'] as const).filter((k) => c.own[k] === true).map((k) => [k, true]));
    if (Object.keys(own).length) col.own = own;
  }
  if (c.pending === true) col.pending = true;
  if (Number.isSafeInteger(c.addedAt) && c.addedAt > 0) col.addedAt = c.addedAt;
  if (c.curatorAsked === true) col.curatorAsked = true;
  if (c.packOwner === true) col.packOwner = true;
  if (c.kind === 'strays' && typeof c.strays?.day === 'string' && Array.isArray(c.strays.fids))
    col.strays = { day: c.strays.day.slice(0, 10), fids: c.strays.fids.filter(isFid).slice(0, 100) };
  return col;
}

// Every Column field must be handled above: adding one to Column without listing it here fails the build,
// so a moved board never quietly drops a setting again
const MOVED: Record<keyof Column, true> = {
  id: true, source: true, kind: true, name: true, emoji: true, icon: true, handle: true, members: true, description: true,
  channel: true, words: true, only: true, by: true, from: true, forked: true, rev: true, listed: true, remote: true, live: true,
  hideReplies: true, threadReplies: true, stickerUses: true, stickerPin: true, packOwner: true, addedAt: true, curatorAsked: true,
  hideVia: true, langs: true, forkedFrom: true, pending: true, signedBy: true, own: true, onlyVia: true, shareMode: true, strays: true,
};
void MOVED;
const SHARE_ID = /^[A-Za-z0-9]{8}$/;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const credit = (b: any): Credit | undefined =>
  b && NETS.includes(b.network) && isFid(b.fid) ? { network: b.network, fid: b.fid, ...(username(b.username) ? { username: username(b.username) } : {}) } : undefined;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function cleanBoard(d: any): Board | null {
  if (!Array.isArray(d?.columns)) return null;
  const cleanCols = (list: unknown) => (Array.isArray(list) ? (list.map(cleanColumn).filter(Boolean).slice(0, 100) as Column[]) : []);
  const boards = Array.isArray(d.boards) && d.boards.length > 1
    ? (d.boards as unknown[]).slice(0, MAX_BOARDS).map((b) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const x = b as any;
        return { name: str(x?.name, 40) || 'Board', emoji: str(x?.emoji, 8) || '🗂️', columns: cleanCols(x?.columns) };
      })
    : undefined;
  const open = boards ? Math.min(Math.max(0, Number.isSafeInteger(d.open) ? d.open : 0), boards.length - 1) : 0;
  const columns = boards ? boards[open].columns : cleanCols(d.columns);
  // Fresh ids keep React keys unique even if the link repeated one (across every board)
  const seen = new Set<string>();
  for (const c of boards ? boards.flatMap((b) => b.columns) : columns) {
    if (seen.has(c.id)) c.id = Math.random().toString(36).slice(2);
    seen.add(c.id);
  }
  const muted = (Array.isArray(d.muted) ? d.muted : [])
    .filter((m: MutedAccount) => NETS.includes(m?.network) && isFid(m?.fid))
    .slice(0, 5000)
    .map((m: MutedAccount) => ({ network: m.network, fid: m.fid, username: username(m.username) }));
  const signedIn = (Array.isArray(d.signedIn) ? d.signedIn : [])
    .filter((a: SignedIn) => NETS.includes(a?.network) && isFid(a?.fid))
    .slice(0, 2)
    .map((a: SignedIn) => ({ network: a.network, fid: a.fid, username: username(a.username) }));
  const packs = [...new Set((Array.isArray(d.packs) ? d.packs : []).map(https).filter((u: string | undefined): u is string => !!u))].slice(0, 50) as string[];
  const theme: Theme = (['light', 'dark', 'device'] as const).find((v) => v === d.theme) ?? 'light';
  const lang: Locale | 'auto' = (['en', 'ja', 'ko'] as const).find((v) => v === d.lang) ?? 'auto';
  const any = boards ? boards.some((b) => b.columns.length) : columns.length > 0;
  return any ? { columns, muted, signedIn, packs, apps: cleanApps(d.apps), theme, lang, ...(boards ? { boards, open } : {}) } : null;
}
