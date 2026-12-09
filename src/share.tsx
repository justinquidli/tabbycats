// Share a custom feed as a link: the whole list lives in the URL fragment, so there's no
// server involved and the list never leaves the people who pass the link around.
import { type ReactNode, useEffect, useState } from 'react';
import { type Network, type Profile, getProfile } from './api';
import { SOURCES, type Source } from './sources';
import type { Column, Credit } from './store';
import { cleanWords, describeWords, minusWords, plusWords } from './keywords';
import { Window } from './Window';
import { t } from './i18n';
import { langFromTag, langTag, type Lang } from './lang';

export interface SharedFeed {
  name: string;
  emoji: string;
  source: Source;
  fids: number[];
  words?: string[]; // keyword feeds: what it watches for (no accounts)
  only?: string[]; // lists: only casts with these words
  description?: string;
  by?: Credit; // who first made it
  live?: string; // id of a synced feed: the curator's later edits come through
  remote?: string; // a list from another app's link: TabbyCats keeps it in step with that link
  revision?: number; // the list's revision (goes up with every change)
  from?: string; // the share link's id (so opening the same link again finds the tab you already have)
  view?: View; // the curator's view settings: a starting point, yours to change
  signedBy?: number; // another app's list: its curator signed this version (checked by our server)
  forkedFrom?: Column['forkedFrom']; // the list this one was forked from
}

/** A list's view settings, as a tab keeps them */
export interface View {
  hideReplies?: boolean;
  hideVia?: { fid: number; name: string }[];
  langs?: string[];
}
const cleanApps = (xs: unknown) => {
  const seen = new Set<number>();
  return (Array.isArray(xs) ? xs : [])
    .map((a) => ({ fid: Number(a?.fid), name: typeof a?.name === 'string' ? a.name.slice(0, 40) : '' }))
    .filter((a) => Number.isSafeInteger(a.fid) && a.fid > 0 && !seen.has(a.fid) && (seen.add(a.fid), true))
    .map((a) => ({ fid: a.fid, name: a.name || `fid ${a.fid}` }))
    .slice(0, 20);
};
// Standard language tags from the list, as the languages TabbyCats can tell apart (others are skipped)
const cleanLangs = (xs: unknown) => [...new Set((Array.isArray(xs) ? xs : []).map((l) => (typeof l === 'string' ? langFromTag(l) : undefined)).filter((l): l is Lang => !!l))].slice(0, 12);
/** Published (hideReplies, hideApps, languages) or stored (hr, hv, lg) view settings, or undefined when there are none */
export function viewOf(hideReplies: unknown, apps: unknown, langs: unknown): View | undefined {
  const hideVia = cleanApps(apps);
  const l = cleanLangs(langs);
  const v: View = { ...(hideReplies === true ? { hideReplies: true } : {}), ...(hideVia.length ? { hideVia } : {}), ...(l.length ? { langs: l } : {}) };
  return Object.keys(v).length ? v : undefined;
}
// A stored list's forkedFrom (ff: { by: [network, fid, username?], id?, url?, rev? })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const forkOf = (f: any): Column['forkedFrom'] =>
  Array.isArray(f?.by) && Number.isSafeInteger(f.by[1]) && f.by[1] > 0
    ? {
        by: { network: f.by[0] === 'h' ? 'hypersnap' : 'farcaster', fid: f.by[1], ...(typeof f.by[2] === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(f.by[2]) ? { username: f.by[2] } : {}) },
        ...(typeof f.id === 'string' && /^[A-Za-z0-9]{8}$/.test(f.id) ? { id: f.id } : {}),
        ...(typeof f.url === 'string' && /^https:\/\//.test(f.url) ? { url: f.url.slice(0, 300) } : {}),
        ...(Number.isSafeInteger(f.rev) && f.rev > 0 ? { rev: f.rev } : {}),
      }
    : undefined;
/** Whose list a fork or copy came from (not part of what's signed) */
const forkData = (col: Column) => {
  const f = col.forkedFrom;
  return f ? { ff: { by: [f.by.network === 'hypersnap' ? 'h' : 'f', f.by.fid, ...(f.by.username ? [f.by.username] : [])], ...(f.id ? { id: f.id } : {}), ...(f.url ? { url: f.url } : {}), ...(f.rev ? { rev: f.rev } : {}) } } : {};
};
/** A tab's view settings, as a list carries them */
// Languages: the tab's own (sharing makes the every-tab pick the tab's own first: see Column's share)
const viewData = (col: Column) => {
  const langs = (col.langs ?? []).map((l) => langTag(l as Lang));
  return { ...(col.hideReplies ? { hr: true } : {}), ...(col.hideVia?.length ? { hv: col.hideVia.map((a) => ({ fid: a.fid, name: a.name })) } : {}), ...(langs.length ? { lg: langs } : {}) };
};

const MAX_MEMBERS = 1000;

const toBase64Url = (s: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const fromBase64Url = (s: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

const feedData = (col: Column) => {
  if (col.kind === 'keywords') {
    const by = col.by ? [col.by.network === 'hypersnap' ? 'h' : 'f', col.by.fid, ...(col.by.username ? [col.by.username] : [])] : undefined;
    return { v: 1, n: col.name, e: col.emoji, d: col.description?.trim() || undefined, src: col.source, k: 'keywords', w: col.words ?? [], ...viewData(col), by, ...forkData(col) };
  }
  const members = (col.members ?? []).slice(0, MAX_MEMBERS);
  const by = col.by ? [col.by.network === 'hypersnap' ? 'h' : 'f', col.by.fid, ...(col.by.username ? [col.by.username] : [])] : undefined;
  return { v: 1, n: col.name, e: col.emoji, d: col.description?.trim() || undefined, src: col.source, m: members.map((m) => m.fid), ...(col.only?.length ? { o: col.only } : {}), ...viewData(col), by, ...forkData(col) };
};
const withNames = (col: Column) => ({ ...feedData(col), names: (col.members ?? []).map((m) => m.username).filter(Boolean).slice(0, 3) });

// Short link (tabbycats.party/f/<id>) with its own link preview; falls back to a long link
// that carries the whole list in the URL if the short-link service is unavailable.
// The fingerprint of what the server just saved for each list, to sign straight away (see claimShared)
const savedHash = new Map<string, string>();
const noteSaved = (id: string | undefined, d: { contentHash?: unknown }) => id && typeof d?.contentHash === 'string' && savedHash.set(id, d.contentHash);

export async function shareLink(col: Column): Promise<string> {
  try {
    const res = await fetch('/api/feeds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(withNames(col)) });
    if (res.ok) {
      const d = await res.json();
      noteSaved(d.id, d);
      return d.url;
    }
  } catch {
    /* fall back below */
  }
  return `${location.origin}/#feed=${toBase64Url(JSON.stringify(feedData(col)))}`;
}

/** A synced share link: people who add it get your later edits. Returns the link and, for a new one, its edit token. */
export async function liveShareLink(col: Column): Promise<{ url: string; live: { id: string; token?: string } }> {
  if (col.live) {
    if (col.live.token) await syncLiveFeed(col);
    return { url: `${location.origin}/f/${col.live.id}`, live: col.live };
  }
  const res = await fetch('/api/feeds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...withNames(col), live: true }) });
  if (!res.ok) throw new Error(t("Couldn't make a synced link right now"));
  const d = await res.json();
  noteSaved(d.id, d);
  return { url: d.url, live: { id: d.id, token: d.token } };
}

/** You're signed in as the curator of a synced list you only follow on this device: prove it's you
 * (a signature from your posting key) and get edit rights here too. Returns the new edit token, or null. */
export async function claimEdit(id: string, account: { fid: number; signer: string }): Promise<string | null> {
  try {
    const { getSigner } = await import('./vault');
    const signer = await getSigner(account.signer);
    if (!signer) return null;
    const at = new Date().toISOString();
    const sig = await signer.sign(new TextEncoder().encode(`tabbycats edit list ${id}\ncurator fid: ${account.fid}\nat: ${at}`));
    const hex = (b: Uint8Array) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    const res = await fetch(`/api/feeds/${id}/edit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fid: account.fid, signer: hex(signer.pub), at, signature: hex(sig) }) });
    return res.ok ? ((await res.json()).token as string) ?? null : null;
  } catch {
    return null;
  }
}

/** Push the curator's current list to everyone following it. */
export async function syncLiveFeed(col: Column): Promise<boolean> {
  if (!col.live?.token || !((col.members ?? []).length || (col.kind === 'keywords' && (col.words ?? []).length))) return false;
  const res = await fetch(`/api/feeds/${col.live.id}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${col.live.token}` },
    body: JSON.stringify(withNames(col)),
  }).catch(() => null);
  if (res?.ok) noteSaved(col.live.id, await res.json().catch(() => ({})));
  return !!res?.ok;
}

/** The latest version of a synced feed someone follows (null if it's gone or unreachable). */
export async function fetchLiveFeed(id: string): Promise<SharedFeed | null> {
  try {
    const res = await fetch(`/api/feeds/${id}`);
    return res.ok ? parseFeed(await res.json(), id) : null;
  } catch {
    return null;
  }
}

// Short links: /f/<id>
export async function fetchSharedFeed(): Promise<SharedFeed | null> {
  const m = location.pathname.match(/^\/f\/([A-Za-z0-9]{8})$/);
  return m ? fetchSharedFeedById(m[1]) : null;
}

export async function fetchSharedFeedById(id: string): Promise<SharedFeed | null> {
  try {
    const res = await fetch(`/api/feeds/${id}`);
    if (!res.ok) return null;
    return parseFeed(await res.json(), id);
  } catch {
    return null;
  }
}

// Sign your shared list's contents with your posting key, so the list carries a proof anyone can check
// (and is listed under your account for any app: tabbycats.party/api/lists?curator=<fid>). Done again
// whenever the contents change; quietly, and nothing breaks if it fails.
const CLAIMED = 'tabbycats:claimed2'; // "<id> <contentHash>" already signed (2: proofs used to be dropped when a list was saved, so sign again)
// After an edit, storage takes up to about a minute to show the new version everywhere: wait that long
// before signing (`afterEdit`), and if the server still had the old version, try once more a minute later.
export async function claimShared(url: string, account: { fid: number; signer: string } | undefined, listed = false): Promise<void> {
  const id = sharedFeedId(url);
  if (!id || !account) return;
  try {
    // What the server just saved (right away), or else ask it
    const contentHash = savedHash.get(id) ?? (await (await fetch(`/api/lists/tosign?id=${id}`, { cache: 'no-store' })).json()).contentHash;
    if (typeof contentHash !== 'string' || !contentHash.startsWith('sha256:')) return;
    let done: string[] = [];
    try {
      done = JSON.parse(localStorage.getItem(CLAIMED) ?? '[]');
    } catch {
      /* start over */
    }
    if (done.includes(`${id} ${contentHash} ${listed}`)) return;
    const { getSigner } = await import('./vault');
    const signer = await getSigner(account.signer);
    if (!signer) return;
    const at = new Date().toISOString();
    // The same text any app can rebuild from the list and check (see "Portable lists" in the README)
    const message = `caster-list v1\ncurator fid: ${account.fid}\ncontent: ${contentHash}\nsigned at: ${at}`;
    const sig = await signer.sign(new TextEncoder().encode(message));
    const hex = (b: Uint8Array) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    const r = await fetch('/api/lists/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, fid: account.fid, signer: hex(signer.pub), at, contentHash, signature: hex(sig), listed }) });
    if (r.ok) localStorage.setItem(CLAIMED, JSON.stringify([`${id} ${contentHash} ${listed}`, ...done].slice(0, 300)));
  } catch {
    /* try again next time */
  }
}

/** Any list link: a TabbyCats share link, or another app's portable list (its .json, or a page naming it) */
export async function fetchListByLink(href: string): Promise<SharedFeed | null> {
  const id = sharedFeedId(href.trim());
  if (id) return fetchSharedFeedById(id);
  const r = await fetch(`/api/lists/import?url=${encodeURIComponent(href.trim())}`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || t("Couldn't read that list"));
  return {
    name: d.name,
    emoji: d.emoji,
    source: d.network,
    fids: d.words?.length && !d.accounts?.length ? [] : d.accounts,
    ...(d.words?.length && !d.accounts?.length ? { words: d.words } : {}),
    ...(d.only?.length ? { only: d.only } : {}),
    description: d.description || undefined,
    ...(d.curator ? { by: d.curator } : {}),
    ...(Number.isSafeInteger(d.revision) ? { revision: d.revision } : {}),
    view: viewOf(d.hideReplies, d.hideApps, d.languages),
    ...(d.verified === true && Number.isSafeInteger(d.curator?.fid) ? { signedBy: d.curator.fid } : {}),
    ...(Number.isSafeInteger(d.forkedFrom?.curator?.fid) ? { forkedFrom: { by: { network: d.forkedFrom.curator.network === 'hypersnap' ? 'hypersnap' : 'farcaster', fid: d.forkedFrom.curator.fid }, ...(typeof d.forkedFrom.url === 'string' && /^https:\/\//.test(d.forkedFrom.url) ? { url: d.forkedFrom.url.slice(0, 300) } : {}), ...(Number.isSafeInteger(d.forkedFrom.revision) ? { rev: d.forkedFrom.revision } : {}) } } : {}),
    remote: href.trim(),
  };
}

// Another app's list page we know the shape of (Quilcast's quilcast.com/l/<id>): clicked in a cast, it
// previews here like a TabbyCats tab link. Add an app's pattern here once it shares lists by link.
export const isOtherAppListLink = (href: string): boolean => /^https:\/\/(?:www\.)?quilcast\.com\/l\/[A-Za-z0-9-]{6,64}\/?(?:[?#].*)?$/i.test(href);

// A TabbyCats share link (tabbycats.party/f/<id>, any of our domains): its feed id
export const sharedFeedId = (href: string): string | null =>
  href.match(/^https?:\/\/(?:www\.)?tabbycats?\.party\/f\/([A-Za-z0-9]{8})\/?(?:[?#].*)?$/i)?.[1] ?? null;

export function readSharedFeed(): SharedFeed | null {
  const m = location.hash.match(/^#feed=([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try {
    return parseFeed(JSON.parse(fromBase64Url(m[1])));
  } catch {
    return null;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseFeed(d: any, id?: string): SharedFeed | null {
  try {
    const source: Source = d.src === 'farcaster' || d.src === 'hypersnap' ? d.src : 'combined'; // older links had no source
    const words = d.k === 'keywords' && Array.isArray(d.w) ? cleanWords(d.w.filter((w: unknown) => typeof w === 'string')) : undefined;
    const fids = Array.isArray(d.m)
      ? [...new Set<number>(d.m.filter((x: unknown) => Number.isInteger(x) && (x as number) > 0))].slice(0, MAX_MEMBERS)
      : [];
    if (words ? !words.length : !fids.length) return null;
    const by =
      Array.isArray(d.by) && Number.isInteger(d.by[1])
        ? {
            network: (d.by[0] === 'h' ? 'hypersnap' : 'farcaster') as Network,
            fid: d.by[1] as number,
            username: typeof d.by[2] === 'string' && /^[a-z0-9][a-z0-9._-]{0,40}$/i.test(d.by[2]) ? d.by[2] : undefined,
          }
        : undefined;
    const description = typeof d.d === 'string' ? d.d.trim().slice(0, 200) : '';
    const only = !words && Array.isArray(d.o) ? cleanWords(d.o.filter((w: unknown) => typeof w === 'string')) : [];
    const revision = Number.isSafeInteger(d.rev) && d.rev > 0 ? (d.rev as number) : undefined;
    return { name: String(d.n || 'Shared feed').slice(0, 60), emoji: String(d.e || '📋').slice(0, 8), description: description || undefined, source, fids: words ? [] : fids, ...(words ? { words } : {}), ...(only.length ? { only } : {}), by, live: d.live === true && id ? id : undefined, ...(id ? { from: id } : {}), ...(revision ? { revision } : {}), view: viewOf(d.hr, d.hv, d.lg), forkedFrom: forkOf(d.ff) };
  } catch {
    return null;
  }
}

export function clearSharedFeedFromUrl() {
  history.replaceState(null, '', location.pathname.startsWith('/f/') ? '/' : location.pathname + location.search);
}

const profileNet = (feed: SharedFeed, fid: number): Network =>
  feed.source === 'hypersnap' || fid >= 4294967296 ? 'hypersnap' : 'farcaster';

export function SharedFeedModal({
  feed,
  onAdd,
  onClose,
  peek,
}: {
  feed: SharedFeed;
  onAdd: (members: { fid: number; username?: string }[], fork?: boolean) => void; // fork: their own list, no longer synced
  onClose: () => void;
  peek?: () => ReactNode; // the tab's casts, live, before adding it
}) {
  const [preview, setPreview] = useState<Profile[]>([]);
  const canPeek = !!peek && (feed.fids.length > 0 || !!feed.words?.length);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all(feed.fids.slice(0, 5).map((fid) => getProfile(profileNet(feed, fid), fid))).then(setPreview);
  }, [feed]);

  const add = async (fork = false) => {
    setBusy(true);
    const profiles = await Promise.all(feed.fids.map((fid) => getProfile(profileNet(feed, fid), fid)));
    onAdd(profiles.map((p) => ({ fid: p.fid, username: p.username })), fork);
  };
  // A synced list: the one adding it chooses to follow it or fork their own (the sharer doesn't decide)
  const choose = !!feed.live && !feed.remote;

  const names = preview.map((p) => `@${p.username ?? p.fid}`);
  // The creator's name as the network has it (a link's own name could be made up)
  const [byProfile, setByProfile] = useState<Profile | null>(null);
  useEffect(() => {
    if (feed.by) getProfile(feed.by.network, feed.by.fid).then(setByProfile, () => {});
  }, [feed.by]);
  // Only a name the network gives for that fid (never the link's own); until then, no credit line
  // "@username", or a Hypersnap-made account's display name (it has no username)
  const byName = byProfile?.username ? `@${byProfile.username}` : byProfile?.display;
  const more = feed.fids.length - names.length;

  return (
    <Window label={t('Add shared feed')} className={canPeek ? 'shared-feed with-peek' : 'shared-feed'} onClose={onClose}>
      <div className="shared-info">
        <div className="shared-emoji">{feed.emoji}</div>
        <h2>{feed.name}</h2>
        {feed.by && byName && <p className="shared-by">{t('🐾 Paw-picked by')} {byName}</p>}
        {feed.description && <p className="shared-description">{feed.description}</p>}
        <p className="shared-meta">
          <span className={`net net-${feed.source}`}>{t(SOURCES[feed.source].tag)}</span>
          {feed.words && !plusWords(feed.words).length
            ? t('Everything except casts with {words}', { words: minusWords(feed.words).join(', ') })
            : feed.words
            ? t('Watching for {words}', { words: describeWords(feed.words) })
            : feed.only && !plusWords(feed.only).length
              ? t(feed.fids.length === 1 ? '{n} account, except casts with {words}' : '{n} accounts, except casts with {words}', { n: feed.fids.length, words: minusWords(feed.only).join(', ') })
            : feed.only
              ? t(feed.fids.length === 1 ? '{n} account, only casts with {words}' : '{n} accounts, only casts with {words}', { n: feed.fids.length, words: describeWords(feed.only) })
              : t(feed.fids.length === 1 ? '{n} account' : '{n} accounts', { n: feed.fids.length })}
        </p>
        {names.length > 0 && (
          <p className="hint">
            {names.join(', ')}
            {more > 0 && t(' and {n} more', { n: more })}
          </p>
        )}
        <div className="shared-actions">
          <button className="btn-quiet" onClick={onClose}>
            {t('No thanks')}
          </button>
          {choose && (
            <button className="btn-quiet" disabled={busy} onClick={() => add(true)} title={t('Your own copy to edit; their updates stop')}>
              {t('🍴 Fork')}
            </button>
          )}
          <button className="btn" disabled={busy} onClick={() => add()}>
            {busy ? t('Adding…') : choose ? t('Follow') : t('Add feed')}
          </button>
        </div>
        <p className="hint">
          {choose
            ? byName
              ? t('Follow: stays in sync with {name}. Fork: your own copy to edit; their updates stop.', { name: byName })
              : t("Follow: stays in sync with the curator. Fork: your own copy to edit; their updates stop.")
            : feed.remote
            ? t('It stays in step with the list at {host}, so changes there show up here.', { host: (() => { try { return new URL(feed.remote).hostname.replace(/^www\./, ''); } catch { return t('its link'); } })() })
            : feed.live
            ? feed.words
              ? t("It stays in sync with the curator's words, so new ones show up on their own.")
              : t("It stays in sync with the curator's list, so new accounts show up on their own.")
            : feed.by && byName
              ? t('It becomes your own copy. Edit it however you like, and {name} stays credited.', { name: byName })
              : t('It becomes your own copy. Edit it however you like.')}
        </p>
      </div>
      {/* The tab's casts, live, beside its details: scroll through before adding it */}
      {canPeek && (
        <div className="shared-peek" aria-label={t('Preview')}>
          {peek()}
        </div>
      )}
    </Window>
  );
}
