import { ProfileView } from './ProfileView';
import { chosenLocale, setLocale, t } from './i18n';
import { ThreadView, openThread } from './ThreadView';
import { linkFid, lookupCast } from './CastCard';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReceiveModal, TipHost } from './treat';
import { LINKCAST_ICON } from './store';
import { StickerPackModal, addPacks, packFromShareLink } from './stickers';
import { type Cast, NETWORKS, type Network, castAuthor, farcasterNodeReady, farcasterReachable, getCast, getProfile, keyActive, peekProfile } from './api';
import { copyToHypersnap, getSignAs, react, setSignAs, targetsFor, writerFor } from './write';
const AboutModal = lazy(() => import('./About').then((m) => ({ default: m.AboutModal })));
const MoveBoardLink = lazy(() => import('./About').then((m) => ({ default: m.MoveBoardLink })));
const PasteBoardLink = lazy(() => import('./About').then((m) => ({ default: m.PasteBoardLink })));
const NewFeed = lazy(() => import('./NewFeed').then((m) => ({ default: m.NewFeed })));
const SearchView = lazy(() => import('./SearchView').then((m) => ({ default: m.SearchView })));
const openSearch = () => window.dispatchEvent(new CustomEvent('tabbycats:search'));
import { type Board, type SignedIn, boardIdFromUrl, takeBoard } from './board';
import { type SharedFeed, SharedFeedModal, clearSharedFeedFromUrl, fetchListByLink, fetchSharedFeed, fetchSharedFeedById, isOtherAppListLink, readSharedFeed, sharedFeedId } from './share';
import { useProfile } from './CastCard';
import { type Account, type Accounts, AlsoFarcaster, Composer, FarcasterSignIn, HypersnapSignIn, SignInChooser, WriteContext, forgetKey, loadAccounts, migrateKeys, saveAccount, savePendingFarcaster, usePendingFarcaster } from './account';
import { ColumnView } from './Column';
import { addBoard, allColumns, deleteBoard, hasBoards, moveTab, openBoard, renameBoard, switchBoard, unmoveTab } from './boards';
import { BackgroundNotifications, BoardSwitcher, BoardsWindow, NewBoardLine } from './BoardSwitcher';
import { type AppState, type Channel, type Column, type ColumnKind, STARTERS, type StarterKey, newId, presetColumn, starterColumns, useAppState } from './store';
import { ALL_SOURCES, FIRST_NATIVE_FID, SOURCES, type Source } from './sources';
import { addMutedApps, unmuteApp, useMutedApps } from './mutedApps';
import { Stripes, stripeMessage, useNewStripe } from './stripes';
import { ChannelPicker, openChannel } from './channels';
import { ChannelView } from './ChannelView';
import { setTheme } from './theme';
import { type Why, track } from './funnel';
import { Logo } from './logo';
import { useColumnDrag } from './drag';
// NINE LIVES: only downloaded when unlocked (cast iddqd or idkfa)
const NineLives = lazy(() => import('./NineLives'));
import { Window } from './Window';
import { appAccount } from './via';
import { setActiveBoard } from './alerts';
import { LiveAccountAlerts } from './LiveAlerts';
import { forgetSeen } from './seen';

// After moving a board in: who to sign in as here (survives the reload a new language needs)
const SIGN_IN_HERE = 'tabbycats:sign-in-here';

const ALL_NETWORKS = Object.keys(NETWORKS) as Network[];

function SourcePicker({ value, onChange }: { value: Source; onChange: (s: Source) => void }) {
  return (
    <div className="switch small source-switch" role="radiogroup" aria-label={t('Which casts')}>
      {ALL_SOURCES.map((s) => (
        <button key={s} role="radio" aria-checked={s === value} className={s === value ? 'on' : ''} title={t(SOURCES[s].about)} onClick={() => onChange(s)}>
          {t(SOURCES[s].label)}
        </button>
      ))}
    </div>
  );
}

// Paste any list link (a TabbyCats share, or another app's portable list) to preview and add it
function ListLink({ onLink }: { onLink: (href: string) => Promise<void> }) {
  const [href, setHref] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <form
      className="list-link"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!href.trim()) return;
        setBusy(true);
        setError('');
        try {
          await onLink(href);
          setHref('');
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="inline-form">
        <input autoFocus value={href} onChange={(e) => setHref(e.target.value)} placeholder={t('Paste a list link')} aria-label={t('List link')} autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" />
        <button className="btn" disabled={busy}>
          {busy ? t('Opening…') : t('Open')}
        </button>
      </div>
      {error && <p className="error">{error}</p>}
    </form>
  );
}

// Lists you curate, wherever you made them (TabbyCats, Quilcast, Vibeshift…): one tap to preview and add.
// Only lists signed with your own key are found (TabbyCats checks), and a list already open as a tab says so.
interface MyList { name: string; emoji: string; network: Source; size: number; words: boolean; url: string; app: string; id: string | null }
const APP_NAMES: Record<string, string> = { 'tabbycats.party': 'TabbyCats', 'quilcast.com': 'Quilcast', 'vibeshift.onchain.cooking': 'Vibeshift' };
// Asked only once the Lists section is opened (other apps may not publish lists yet: no lookups for nothing)
function useMyLists(fids: number[], wanted: boolean): MyList[] {
  const [lists, setLists] = useState<MyList[]>([]);
  const key = wanted ? fids.join(',') : '';
  useEffect(() => {
    if (!key) return;
    let live = true;
    const t = setTimeout(() => {
      fetch(`/api/lists/mine?fid=${key}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => live && Array.isArray(d?.lists) && setLists(d.lists))
        .catch(() => {});
    }, 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key]);
  return lists;
}
function YourLists({ lists, open, onLink }: { lists: MyList[]; open: Set<string>; onLink: (href: string) => Promise<void> }) {
  const [opening, setOpening] = useState<string | null>(null);
  return (
    <>
      {lists.map((l) => {
        const already = open.has(l.url) || (!!l.id && open.has(l.id));
        const what = t(`{n} ${l.words ? (l.size === 1 ? 'word' : 'words') : l.size === 1 ? 'account' : 'accounts'}`, { n: l.size });
        return (
          <button
            key={l.url}
            disabled={already || opening === l.url}
            onClick={async () => {
              setOpening(l.url);
              await onLink(l.url).catch(() => {});
              setOpening(null);
            }}
          >
            <span>{l.emoji || '📋'}</span>
            <b>{l.name}</b>
            <small>
              {already ? t('Already a tab') : opening === l.url ? t('Opening…') : what} · {APP_NAMES[l.app] ?? l.app}
            </small>
          </button>
        );
      })}
    </>
  );
}

// Tapped an app's name on a cast: offer a tab of everything posted from it (its profile a tap away)
function ClientModal({ client, onAdd, onClose }: { client: { fid: number; name: string }; onAdd: (icon?: string) => void; onClose: () => void }) {
  const account = appAccount(client.fid);
  const network: Network = account >= 2 ** 32 ? 'hypersnap' : 'farcaster';
  const [profile, setProfile] = useState<{ pfp?: string; username?: string } | null>(null);
  useEffect(() => {
    getProfile(network, account).then(setProfile, () => {});
  }, [network, account]);
  const icon = profile?.pfp && /^https:\/\//.test(profile.pfp) ? profile.pfp : undefined;
  return (
    <Window label={t('A tab for {name}', { name: client.name })} className="shared-feed" onClose={onClose}>
      <div className="shared-emoji">{icon ? <img className="client-icon" src={icon} alt="" referrerPolicy="no-referrer" /> : '📱'}</div>
      <h2>{client.name}</h2>
      {profile?.username && (
        <p className="shared-by">
          <button className="link" onClick={() => window.dispatchEvent(new CustomEvent('tabbycats:profile', { detail: { network, fid: account } }))}>
            @{profile.username}
          </button>
        </p>
      )}
      <p className="shared-description">{t('Every cast posted from {name}, live as it lands.', { name: client.name })}</p>
      <div className="shared-actions">
        <button className="btn-quiet" onClick={onClose}>
          {t('No thanks')}
        </button>
        <button className="btn" onClick={() => onAdd(icon)}>
          {t('Add feed')}
        </button>
      </div>
      <p className="hint">{t("It starts with what's been posted from {name} since you opened this page, plus the 30 minutes before.", { name: client.name })}</p>
    </Window>
  );
}

// A section of "Create a new tab", folded until tapped: its name, and (folded) what's inside on one line
type AddSection = 'discover' | 'accounts' | 'lists' | 'topics';
function AddGroup({ name, peek, unfolded, onFold }: { name: string; peek: string[]; unfolded: boolean; onFold: () => void }) {
  return (
    <button className={`add-group${unfolded ? ' open' : ''}`} onClick={onFold} aria-expanded={unfolded}>
      <span className="add-group-name">{name}</span>
      <span className="add-group-chev" aria-hidden="true">
        ▸
      </span>
      {!unfolded && <span className="add-group-peek">{peek.join(' · ')}</span>}
    </button>
  );
}
const ADD_OPEN = 'tabbycats:add-open';

function AddColumn({
  source,
  onSource,
  onAdd,
  onLink,
  myFids = [],
  openLists = new Set(),
  board,
  onNewBoard,
}: {
  board: AppState;
  onNewBoard: (name: string) => void;
  source: Source;
  onSource: (s: Source) => void;
  onAdd: (kind: ColumnKind, channel?: Channel) => void;
  onLink: (href: string) => Promise<void>;
  myFids?: number[];
  openLists?: Set<string>;
}) {
  const [pickingChannel, setPickingChannel] = useState(false);
  const [pastingList, setPastingList] = useState(false);
  const [moving, setMoving] = useState(false);
  // Each section opens and closes on its own (remembered); opening one never closes another
  const [opened, setOpened] = useState<AddSection[]>(() => (localStorage.getItem(ADD_OPEN) ?? '').split(',').filter((x): x is AddSection => ['discover', 'accounts', 'lists', 'topics'].includes(x)));
  const isOpen = (s: AddSection) => opened.includes(s);
  const myLists = useMyLists(myFids, isOpen('lists'));
  const fold = (s: AddSection) => () =>
    setOpened((was) => {
      const next = was.includes(s) ? was.filter((x) => x !== s) : [...was, s];
      if (next.length) localStorage.setItem(ADD_OPEN, next.join(','));
      else localStorage.removeItem(ADD_OPEN);
      return next;
    });
  const what = t(source === 'combined' ? 'both networks' : source === 'farcaster' ? 'Farcaster apps' : 'Hypersnap apps');
  return (
    <section className="column add-column">
      <h2>{t('Create a new tab')}</h2>
      <SourcePicker value={source} onChange={onSource} />
      <AddGroup name={t('Discover')} peek={[t('Straight from Tap'), 'Linkcast', t('Strays')]} unfolded={isOpen('discover')} onFold={fold('discover')} />
      {isOpen('discover') && (
        <>
      <button onClick={() => onAdd('all')}>
        <span>🌊</span>
        <b>{t('Straight from Tap')}</b>
        <small>{t('Every new cast from {what}, as it lands', { what })}</small>
      </button>
      <button onClick={() => onAdd('links')}>
        <span>
          <img className="add-icon" src={LINKCAST_ICON} alt="" referrerPolicy="no-referrer" />
        </span>
        <b>Linkcast</b>
        <small>{t("The day's top links, then new ones as they're shared")}</small>
      </button>
      <button onClick={() => onAdd('strays')}>
        <span>🐈‍⬛</span>
        <b>{t('Strays')}</b>
        <small>{t('New faces each day, from accounts your follows like')}</small>
      </button>
        </>
      )}

      <AddGroup name={t('Accounts')} peek={[t('Following'), t('Favorites'), t('Notifications')]} unfolded={isOpen('accounts')} onFold={fold('accounts')} />
      {isOpen('accounts') && (
        <>
      <button onClick={() => onAdd('following')}>
        <span>👥</span>
        <b>{t('Following')}</b>
        <small>{t('Casts from the accounts you follow, newest first')}</small>
      </button>
      <button onClick={() => onAdd('favorites')}>
        <span>💛</span>
        <b>{t('Favorites')}</b>
        <small>{t("The 37 accounts you've liked most lately")}</small>
      </button>
      <button onClick={() => onAdd('notifications')}>
        <span>🔔</span>
        <b>{t('Notifications')}</b>
        <small>{t('Replies, likes, quotes and follows on your casts')}</small>
      </button>
        </>
      )}

      <AddGroup name={t('Lists')} peek={[t('New list'), t('Shared list'), ...myLists.map((l) => l.name)]} unfolded={isOpen('lists')} onFold={fold('lists')} />
      {isOpen('lists') && (
        <>
      <button onClick={() => onAdd('list')}>
        <span>📋</span>
        <b>{t('New list')}</b>
        <small>{t('Casts from accounts you pick, newest first')}</small>
      </button>
      <button onClick={() => setPastingList(!pastingList)} aria-expanded={pastingList}>
        <span>🔗</span>
        <b>{t('Shared list')}</b>
        <small>{t("Paste a list's link, from TabbyCats or any app")}</small>
      </button>
      {pastingList && <ListLink onLink={onLink} />}
      <YourLists lists={myLists} open={openLists} onLink={onLink} />
        </>
      )}

      <AddGroup name={t('Topics')} peek={[t('Keywords'), t('Channel'), t('Cats')]} unfolded={isOpen('topics')} onFold={fold('topics')} />
      {isOpen('topics') && (
        <>
      <button onClick={() => onAdd('keywords')}>
        <span>🔎</span>
        <b>{t('Keywords')}</b>
        <small>{t('Casts with words, #tags or $tickers you pick')}</small>
      </button>
      <button onClick={() => setPickingChannel(!pickingChannel)} aria-expanded={pickingChannel}>
        <span>📺</span>
        <b>{t('Channel')}</b>
        <small>{t('Everything posted in a channel, like /memes')}</small>
      </button>
      {pickingChannel && (
        <ChannelPicker
          onPick={(c) => {
            setPickingChannel(false);
            onAdd('channel', c);
          }}
        />
      )}
      <button onClick={() => onAdd('cats')}>
        <span>🐈</span>
        <b>{t('Cats')}</b>
        <small>{t('Every cast with cats, in words, emoji or photos')}</small>
      </button>
        </>
      )}

      {/* Not tabs either: a separate set of them, for tabs you keep but don't look at all the time */}
      <NewBoardLine count={board.boards?.length ?? 1} onNew={onNewBoard} />
      {/* Not a tab, but this is where people look when setting up: the board lives in one browser only */}
      <button className="add-move" onClick={() => setMoving(!moving)} aria-expanded={moving}>
        <span>📱</span>
        <b>{t('Your tabs on another device')}</b>
        <small>{t('Send them to your phone or laptop with a QR code')}</small>
      </button>
      {moving && (
        <div className="add-move-panel">
          <p className="hint">{t('The link works once, for an hour. Sign-ins stay here; the other device offers to sign in to the same accounts.')}</p>
          <Suspense fallback={null}>
            <MoveBoardLink state={board} />
          </Suspense>
        </div>
      )}
    </section>
  );
}

function Welcome({ onStart }: { onStart: (picks: StarterKey[]) => void }) {
  const [picks, setPicks] = useState<StarterKey[]>(() => STARTERS.filter((s) => s.on).map((s) => s.key));
  const toggle = (k: StarterKey) => setPicks((p) => (p.includes(k) ? p.filter((x) => x !== k) : [...p, k]));
  return (
    <div className="welcome">
      <div className="welcome-card">
        <Logo className="welcome-logo" alt="TabbyCats" />
        <h1>{t('Welcome to TabbyCats')}</h1>
        <p className="welcome-lead">{t('Curate multiple feeds on Farcaster & Hypersnap as tabs in a single client, meow!')}</p>
        <div className="welcome-picks" role="group" aria-label={t('Start with these tabs')}>
          <span className="hint">{t('Start with')}</span>
          {STARTERS.map((s) => (
            <button key={s.key} className={`chip pick${picks.includes(s.key) ? ' on' : ''}`} aria-pressed={picks.includes(s.key)} onClick={() => toggle(s.key)}>
              {s.label.replace(/^(\S+) (.+)$/, (_m, e, w) => `${e} ${t(w)}`)}
            </button>
          ))}
        </div>
        <div className="welcome-actions">
          <button className="btn" disabled={!picks.length} onClick={() => onStart(picks)}>
            {t('Start prowling')}
          </button>
        </div>
        <div className="welcome-move">
          <span className="hint">{t('Have tabs in another browser or device?')}</span>
          <Suspense fallback={null}>
            <PasteBoardLink />
          </Suspense>
        </div>
        <div className="welcome-notes">
        <p className="hint">{t('Add, remove and rearrange tabs any time. No herding required.')}</p>
        <p className="hint">
          {t('News and updates: @tabbycats on')}{' '}
          <a href="https://farcaster.xyz/tabbycats" target="_blank" rel="noreferrer noopener">
            Farcaster
          </a>{' '}
          &amp;{' '}
          <a href="https://quilcast.com/u/4294967372" target="_blank" rel="noreferrer noopener">
            Hypersnap
          </a>
        </p>
        </div>
      </div>
    </div>
  );
}

function AccountPfp({ network, fid }: { network: Network; fid: number }) {
  const p = useProfile(network, fid);
  return p?.pfp ? <img className="account-pfp" src={p.pfp} alt="" referrerPolicy="no-referrer" /> : null;
}

// How many tabs this device has made while signed out, and whether the sign-in nudge was shown
const TABS_MADE = 'tabbycats:tabs-made';
const NUDGED = 'tabbycats:signin-nudged';
const readTabsMade = () => Number(localStorage.getItem(TABS_MADE)) || 0;
const bumpTabsMade = () => {
  const n = readTabsMade() + 1;
  try {
    localStorage.setItem(TABS_MADE, String(n));
  } catch {
    /* fine */
  }
  return n;
};
// Days this device has opened TabbyCats while signed out (a second day is a good moment to ask)
const VISIT_DAYS = 'tabbycats:visit-days';
const countVisitDay = () => {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const prev = JSON.parse(localStorage.getItem(VISIT_DAYS) ?? 'null') as { last: string; days: number } | null;
    if (prev?.last === today) return prev.days;
    const days = (prev?.days ?? 0) + 1;
    localStorage.setItem(VISIT_DAYS, JSON.stringify({ last: today, days }));
    return days;
  } catch {
    return 1;
  }
};
const READ_BEFORE_NUDGE = 3 * 60_000; // three minutes of reading with the tab in view
const nudgeSeen = () => {
  try {
    return !!localStorage.getItem(NUDGED);
  } catch {
    return true; // can't remember it was shown: don't ask on every visit
  }
};
const markNudgeSeen = () => {
  try {
    localStorage.setItem(NUDGED, '1');
  } catch {
    /* fine */
  }
};

export default function App() {
  const [state, setState] = useAppState();
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [showMuted, setShowMuted] = useState(false);
  const mutedApps = useMutedApps();
  const [accounts, setAccounts] = useState<Accounts>(loadAccounts);
  // 'choose' shows the network picker; a network opens that network's sign-in
  const [signingIn, setSigningInRaw] = useState<Network | 'choose' | null>(null);
  // Why the sign-in opened, when it isn't obvious (e.g. you're signed in, but to the other network)
  const [signInNote, setSignInNote] = useState('');
  const pendingHsReply = useRef<{ fid: number; hash: string } | null>(null); // a reply to send to Hypersnap once signed in
  // Why it opened (a like, a reply, the top bar…): titles the chooser, and is counted anonymously (funnel.ts)
  const signInWhy = useRef<Why | ''>('');
  const [chooserWhy, setChooserWhy] = useState<Why | ''>(''); // the same, as state, so the chooser's title redraws
  const setSigningIn = (n: Network | 'choose' | null, note = '', why?: Why) => {
    if (why !== undefined) (signInWhy.current = why), setChooserWhy(why);
    if (n === 'choose') track('chooser', signInWhy.current);
    else if (n) track(n === 'farcaster' ? 'open_farcaster' : 'open_hypersnap', signInWhy.current);
    setSignInNote(note);
    setSigningInRaw(n);
  };
  // Threads and profiles open in one window with a history, like a browser tab: the newest shows,
  // Back (or Escape) returns to the one before, × closes them all. Earlier ones stay loaded but hidden,
  // so going back is instant and keeps your place.
  type Peek =
    | { kind: 'thread'; cast: Cast; id: number }
    | { kind: 'profile'; network: Network; fid: number; id: number }
    | { kind: 'channel'; channel: string; id: number }
    | { kind: 'search'; id: number };
  const [peeks, setPeeks] = useState<Peek[]>([]);
  const peekId = useRef(0);
  useEffect(() => {
    type NewPeek = { kind: 'thread'; cast: Cast } | { kind: 'profile'; network: Network; fid: number } | { kind: 'channel'; channel: string };
    const same = (a: Peek | undefined, b: NewPeek) =>
      !!a &&
      (a.kind === 'thread' && b.kind === 'thread'
        ? a.cast.hash === b.cast.hash
        : a.kind === 'profile' && b.kind === 'profile'
          ? a.fid === b.fid
          : a.kind === 'channel' && b.kind === 'channel' && a.channel === b.channel);
    const push = (p: NewPeek) =>
      // The same thing again (e.g. Thread on the cast that's already showing): nothing to add
      setPeeks((all) => (same(all[all.length - 1], p) ? all : [...all, { ...p, id: ++peekId.current }].slice(-20)));
    const onThread = (e: Event) => push({ kind: 'thread', cast: (e as CustomEvent<Cast>).detail });
    const onProfile = (e: Event) => push({ kind: 'profile', ...(e as CustomEvent<{ network: Network; fid: number }>).detail });
    const onChannel = (e: Event) => push({ kind: 'channel', channel: (e as CustomEvent<string>).detail });
    const onSearch = () => {
      setPeeks((all) => {
        if (all[all.length - 1]?.kind === 'search') return all;
        const existing = all.findIndex((p) => p.kind === 'search');
        if (existing >= 0) return all.slice(0, existing + 1);
        return [...all, { kind: 'search' as const, id: ++peekId.current }].slice(-20);
      });
      setTimeout(() => window.dispatchEvent(new CustomEvent('tabbycats:search-focus')), 0);
    };
    window.addEventListener('tabbycats:thread', onThread);
    window.addEventListener('tabbycats:profile', onProfile);
    window.addEventListener('tabbycats:channel', onChannel);
    window.addEventListener('tabbycats:search', onSearch);
    // tabbycats.party/ch/costco: open that channel's window
    const ch = location.pathname.match(/^\/ch\/([a-z0-9][a-z0-9-]{0,31})$/i)?.[1];
    if (ch) {
      history.replaceState(null, '', '/');
      push({ kind: 'channel', channel: ch.toLowerCase() });
    }
    return () => {
      window.removeEventListener('tabbycats:thread', onThread);
      window.removeEventListener('tabbycats:profile', onProfile);
      window.removeEventListener('tabbycats:channel', onChannel);
      window.removeEventListener('tabbycats:search', onSearch);
    };
  }, []);
  useEffect(() => {
    if (!state.onboarded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openSearch();
        return;
      }
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const el = document.activeElement as HTMLElement | null;
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
        if (document.querySelector('.modal-backdrop')) return;
        e.preventDefault();
        openSearch();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.onboarded]);
  const peekBack = useCallback(() => setPeeks((all) => all.slice(0, -1)), []);
  const closePeeks = useCallback(() => setPeeks([]), []);
  const backLabel = (p?: Peek) => {
    if (!p) return undefined;
    if (p.kind === 'search') return t('Search');
    if (p.kind === 'thread') return t('Thread');
    if (p.kind === 'channel') return `/${p.channel}`;
    const u = peekProfile(p.network, p.fid)?.username;
    return u ? `@${u}` : t('Profile');
  };
  // Casting "iddqd" or "idkfa" from TabbyCats opens NINE LIVES for one session (see NineLives.tsx)
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const on = () => setPlaying(true);
    window.addEventListener('tabbycats:iddqd', on);
    return () => window.removeEventListener('tabbycats:iddqd', on);
  }, []);
  const [composing, setComposing] = useState<{ parent?: Cast; network?: Network; text?: string; quote?: Cast } | null>(null);
  const hasAccount = Object.keys(accounts).length > 0;
  const myFids = useMemo(() => [...new Set((['farcaster', 'hypersnap'] as Network[]).map((n) => accounts[n]?.fid).filter((f): f is number => !!f))], [accounts]);
  // A cast link (tabbycats.party/c/<fid>/<hash>, or the older /c/<hash>): open that cast's thread
  // (and, signed out, invite them in from it: shared links are how most new people arrive)
  const [linkedCast, setLinkedCast] = useState('');
  useEffect(() => {
    const m = location.pathname.match(/^\/c\/(?:(\d{1,20})\/)?(?:0x)?([0-9a-fA-F]{40})$/);
    if (!m) return;
    const hash = `0x${m[2].toLowerCase()}`;
    setLinkedCast(hash);
    const fid = linkFid(m[1]);
    history.replaceState(null, '', '/');
    (async () => {
      try {
        const resolved = fid ?? (await castAuthor(hash));
        if (!resolved) return { status: 'missing' as const };
        return await lookupCast({ fid: resolved, hash }, resolved >= 2 ** 32 ? 'hypersnap' : 'farcaster');
      } catch {
        return { status: 'error' as const };
      }
    })().then((r) => {
      if (r.status === 'ok') openThread(r.cast);
      else if (r.status === 'error') flash(t("Couldn't load that cast right now. Try again in a moment."), undefined, { hold: true });
      // An older link (no fid) can only ask Hypersnap, so a cast that's on Farcaster only is missed too: say so
      else
        flash(
          fid
            ? t("That cast can't be found. It may have been deleted.")
            : t("This older link can't open that cast. The cast may be on Farcaster only, which older links can't reach, or deleted."),
          undefined,
          { hold: true },
        );
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    fetchSharedFeed().then((f) => {
      if (f) setIncoming(f);
      else if (location.pathname.startsWith('/f/')) history.replaceState(null, '', '/'); // expired or unknown link
    });
  }, []);
  useEffect(() => {
    migrateKeys(accounts).then((next) => next && setAccounts(next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Check once per Hypersnap key whether Farcaster recognizes it (pre-Dec 4 self-approved keys do;
  // keys vouched by TabbyCats' native Hypersnap fid don't). Remember the answer so we never submit
  // an unknown key to Farcaster or show a broken "sign as 🫰" toggle.
  const hsAccount = accounts.hypersnap;
  useEffect(() => {
    if (!hsAccount || hsAccount.fid >= FIRST_NATIVE_FID || hsAccount.farcaster !== undefined) return;
    let live = true;
    keyActive('farcaster', hsAccount.fid, hsAccount.signer).then((ok) => {
      if (!live || ok === null) return; // node unreachable: leave unchecked and retry next visit
      if (!ok && getSignAs() === 'hypersnap') setSignAs('farcaster');
      setAccounts((all) => {
        if (all.hypersnap?.signer !== hsAccount.signer) return all;
        const next = { ...all.hypersnap, farcaster: ok };
        saveAccount('hypersnap', next);
        return { ...all, hypersnap: next };
      });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hsAccount?.fid, hsAccount?.signer, hsAccount?.farcaster]);
  const setAccount = (network: Network, a: Account | null) => {
    if (!a) forgetKey(accounts[network], ALL_NETWORKS.filter((n) => n !== network).map((n) => accounts[n])); // signing out deletes the key from this browser
    if (network === 'farcaster' && a) savePendingFarcaster(null);
    if (network === 'hypersnap' && !a?.farcaster && getSignAs() === 'hypersnap') setSignAs('farcaster');
    saveAccount(network, a);
    setAccounts((all) => {
      const next = { ...all };
      if (a) next[network] = a;
      else delete next[network];
      return next;
    });
  };
  // Mobile browsers often reload the TabbyCats tab while the user is in the Farcaster app approving
  // their key. Resume checking any pending request automatically so they land signed in.
  usePendingFarcaster(
    !accounts.farcaster && signingIn !== 'farcaster',
    (a, why) => {
      setAccount('farcaster', a);
      track('farcaster_done', why);
      setSigningInRaw(null);
      flash(t('Welcome in, @{name} 🐾', { name: a.username ?? a.fid }));
    },
    () => flash(t('Approved! Purring along while Farcaster confirms… just a few seconds.')),
  );
  const [toast, setToast] = useState('');
  const [toastUndo, setToastUndo] = useState<(() => void) | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  const [showAbout, setShowAbout] = useState(false);
  const [incoming, setIncoming] = useState<SharedFeed | null>(readSharedFeed);
  // A sticker pack to show ("add this pack"): from ?stickers=<pack link>, a sticker, or a pack link in a cast
  const [stickerPack, setStickerPack] = useState<string | null>(() => packFromShareLink(location.href));
  // tabbycats.party/?treats=receive: set up receiving treats (sent to people who can't receive yet)
  const [receiving, setReceiving] = useState(() => new URLSearchParams(location.search).get('treats') === 'receive' || new URLSearchParams(location.search).get('tips') === 'receive'); // ?tips= is the older link
  useEffect(() => {
    if (receiving) history.replaceState(null, '', location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (stickerPack && location.search.includes('stickers=')) history.replaceState(null, '', location.pathname);
    const onPack = (e: Event) => setStickerPack((e as CustomEvent<string>).detail);
    window.addEventListener('tabbycats:stickerpack', onPack);
    return () => window.removeEventListener('tabbycats:stickerpack', onPack);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Shared-feed links inside TabbyCats (in casts or link previews) open the add-feed pop-up right
  // here instead of a new tab. Cmd/Ctrl-click still opens a new tab as usual.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (a && /^https:\/\/(www\.)?tabbycats?\.party\/\?(treats|tips)=receive$/.test(a.href)) {
        e.preventDefault();
        return setReceiving(true);
      }
      const pack = a && packFromShareLink(a.href);
      if (pack) {
        e.preventDefault();
        return setStickerPack(pack);
      }
      // tabbycats.party/ch/costco links in casts open the channel's window here
      const ch = a?.href.match(/^https:\/\/(www\.)?tabbycats?\.party\/ch\/([a-z0-9][a-z0-9-]{0,31})$/i)?.[2];
      if (ch) {
        e.preventDefault();
        return openChannel(ch);
      }
      // Another app's list (a Quilcast list link): the same preview, kept in step with that link once added.
      // If it can't be read, the link opens as usual.
      if (a && isOtherAppListLink(a.href)) {
        e.preventDefault();
        const href = a.href;
        fetchListByLink(href)
          .then((f) => (f ? setIncoming(f) : Promise.reject()))
          .catch(() => window.open(href, '_blank', 'noopener'));
        return;
      }
      const id = a && sharedFeedId(a.href);
      if (!id) return;
      e.preventDefault();
      fetchSharedFeedById(id).then((f) => (f ? setIncoming(f) : flash(t("That shared feed isn't available anymore"), undefined, { hold: true })));
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Opening a link for a tab you already have: go to that tab instead of adding it twice
  useEffect(() => {
    if (!incoming) return;
    const have = state.columns.find(
      (c) => (incoming.live && (c.live?.id === incoming.live || c.from === incoming.live)) || (incoming.from && c.from === incoming.from) || (incoming.remote && c.remote === incoming.remote),
    );
    if (!have) return;
    clearSharedFeedFromUrl();
    setIncoming(null);
    document.getElementById(`col-${have.id}`)?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
    flash(t('Already on your board: {name}', { name: have.name }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incoming]);
  // hold: a link that couldn't open says so for 8 seconds, and messages that come up meanwhile (the board
  // loading) wait their turn instead of replacing it; otherwise a dead link just looked like the board
  const held = useRef<{ until: number; next?: [string, (() => void) | undefined] }>({ until: 0 });
  const [toastLabel, setToastLabel] = useState('');
  const flash = (msg: string, undo?: () => void, opts: { hold?: boolean; label?: string } = {}) => {
    const { hold, label } = opts;
    if (!hold && Date.now() < held.current.until) {
      held.current.next = [msg, undo];
      return;
    }
    setToast(msg);
    setToastUndo(() => undo ?? null);
    setToastLabel(label ?? '');
    clearTimeout(toastTimer.current);
    // long ones (a reason after a miss) stay long enough to read; one with Undo stays long enough to use it
    const ms = hold ? (undo ? 12000 : 8000) : undo ? 6000 : msg.length > 60 ? 8000 : 2500; // a held one with a button: time to decide
    if (hold) held.current.until = Date.now() + ms;
    toastTimer.current = setTimeout(() => {
      setToast('');
      setToastUndo(null);
      const next = held.current.next;
      held.current.next = undefined;
      if (hold && next) flash(...next);
    }, ms);
  };
  const toastView = toast && (
    <div className="toast">
      {toast}
      {toastUndo && (
        <button
          className="toast-undo"
          onClick={() => {
            held.current.until = 0; // answered: whatever was waiting may show
            toastUndo();
            setToast('');
            setToastUndo(null);
          }}
        >
          {toastLabel || t('Undo')}
        </button>
      )}
    </div>
  );
  useNewStripe((count) => flash(stripeMessage(count)));
  // Drag a tab by its header to move it (desktop); the arrows still work everywhere
  const boardRef = useRef<HTMLElement>(null);
  useColumnDrag(boardRef, (from, to) =>
    setColumns((cols) => {
      const next = [...cols];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    }),
  );
  // Most casts live on both networks; act on the first one you're signed in to (Farcaster first).
  const writableNetwork = (cast: Cast): Network | undefined =>
    (['farcaster', 'hypersnap'] as Network[]).find(
      (n) => !(n === 'farcaster' && cast.fid >= FIRST_NATIVE_FID) && (cast.on ?? [cast.network]).includes(n) && writerFor(accounts, n),
    );
  // Signed in, but only to the other network: say so, instead of a sign-in that looks like a glitch
  const needOtherNetwork = (cast: Cast, action: string, why: Why) => {
    const signedInTo = (Object.keys(accounts) as Network[])[0];
    const label = NETWORKS[cast.network].label;
    if (!signedInTo) return setSigningIn('choose', '', why); // signed out: the chooser says what it's for
    setSigningIn(
      cast.network,
      signedInTo
        ? `This cast is only on ${label}. You're signed in to ${NETWORKS[signedInTo].label}, so to ${action} it you'll need to sign in to ${label} too.`
        : '',
      why,
    );
  };
  // Feeds don't always know every network a cast is on (older casts are loaded from one), so before
  // replying or reacting, ask the other networks you're signed in to whether they have it too
  const withAllNetworks = async (cast: Cast): Promise<Cast> => {
    const on = (cast.on ?? [cast.network]).filter((n) => !(n === 'farcaster' && cast.fid >= FIRST_NATIVE_FID));
    const missing = (['farcaster', 'hypersnap'] as Network[]).filter(
      (n) => !(n === 'farcaster' && cast.fid >= FIRST_NATIVE_FID) && writerFor(accounts, n) && !on.includes(n),
    );
    if (!missing.length) return on.length === (cast.on ?? [cast.network]).length ? cast : { ...cast, on };
    if (missing.includes('farcaster')) await farcasterNodeReady();
    const found = await Promise.all(
      missing.map((n) =>
        // If Farcaster :3381 is unreachable, pre-split accounts' casts almost always live on Farcaster too,
        // and /api/submit runs over port 443, so optimistically include Farcaster instead of dropping it
        n === 'farcaster' && cast.fid < 2 ** 32 && !farcasterReachable()
          ? Promise.resolve(n)
          : getCast(n, { fid: cast.fid, hash: cast.hash }).then(
              (c) => (c ? n : null),
              () => (n === 'farcaster' && cast.fid < 2 ** 32 ? n : null),
            ),
      ),
    );
    const extra = found.filter(Boolean) as Network[];
    return extra.length ? { ...cast, on: [...on, ...extra] } : cast;
  };
  const writeApi = useMemo(
    () => ({
      accounts,
      signIn: (network?: Network, why: Why = 'other') => setSigningIn(network ?? 'choose', '', why),
      compose: async (original?: Cast, text?: string) => {
        if (!original) return hasAccount ? setComposing({ text }) : setSigningIn('choose', '', 'other');
        const parent = await withAllNetworks(original);
        // Reply on whichever network the cast is on that you're signed in to
        const network = writableNetwork(parent);
        if (network) setComposing({ parent, network, text });
        else needOtherNetwork(parent, 'reply to', 'reply');
      },
      quote: (cast: Cast) => (hasAccount ? setComposing({ quote: cast }) : setSigningIn('choose', '', 'quote')),
      react: async (kind: 'like' | 'recast', original: Cast) => {
        const cast = await withAllNetworks(original);
        const network = writableNetwork(cast);
        if (!network) {
          needOtherNetwork(cast, kind === 'like' ? 'like' : 'recast', kind);
          throw new Error('signed out');
        }
        // Same account on both networks: the like lands everywhere the cast lives
        await react(targetsFor(accounts, cast.on ?? [cast.network], network), kind, { fid: cast.fid, hash: cast.hash });
      },
    }),
    [accounts, hasAccount],
  );
  const { columns } = state;
  // Lists already open as tabs (by link), so "Your lists" doesn't offer them twice
  const openLists = useMemo(
    () => new Set(columns.flatMap((c) => [c.remote, c.live?.id && `https://tabbycats.party/f/${c.live.id}`, c.from && `https://tabbycats.party/f/${c.from}`].filter((x): x is string => !!x))),
    [columns],
  );
  const mutedSet = useMemo(() => new Set(state.muted.map((m) => `${m.network}:${m.fid}`)), [state.muted]);
  const mute = (network: Network, fid: number, username?: string) => // muting applies on both networks
    setState((s) =>
      s.muted.some((m) => m.network === network && m.fid === fid) ? s : { ...s, muted: [...s.muted, { network, fid, username }] },
    );

  // Mute from anywhere (e.g. a mention's profile card)
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ network: Network; fid: number; username?: string }>).detail;
      setState((s) => (s.muted.some((m) => m.network === d.network && m.fid === d.fid) ? s : { ...s, muted: [...s.muted, d] }));
    };
    window.addEventListener('tabbycats:mute', on);
    return () => window.removeEventListener('tabbycats:mute', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setColumns = (fn: (cols: Column[]) => Column[]) => setState((s) => ({ ...s, columns: fn(s.columns) }));

  // Several boards (boards.ts): only once you make a second one
  const [boardLatest, setBoardLatest] = useState<Record<string, number>>({});
  const currentBoardId = openBoard(state)?.id ?? 'main';
  useEffect(() => {
    setActiveBoard(currentBoardId);
  }, [currentBoardId]); // newest reply or mention, per board you're not on
  const [managingBoards, setManagingBoards] = useState(false);
  const toBoard = (id: string) => {
    setState((s) => switchBoard(s, id));
    boardRef.current?.scrollTo({ left: 0 });
  };
  const startBoard = (name: string) => {
    setState((s) => {
      const { state: next, id } = addBoard(s, name);
      return switchBoard(next, id);
    });
    boardRef.current?.scrollTo({ left: 0 });
    flash(t('New board: {name}', { name }));
  };
  const moveTabTo = (col: Column, index: number, to: string, toName: string) => {
    const back = openBoard(state)?.id ?? '';
    setState((s) => moveTab(s, col.id, to));
    flash(t('Moved to {name}', { name: toName }), () => setState((s) => unmoveTab(s, col, index, to, back)));
  };
  const moveTabToNew = (col: Column, index: number, name: string) => {
    const made = { id: '', back: '' };
    setState((s) => {
      const { state: next, id } = addBoard(s, name);
      made.id = id;
      made.back = openBoard(next)?.id ?? '';
      return moveTab(next, col.id, id);
    });
    flash(t('Moved to {name}', { name }), () => made.id && setState((s) => unmoveTab(s, col, index, made.id, made.back)));
  };

  // New feeds are set up in the New feed dialog first, then land on the board
  const [draft, setDraft] = useState<Column | null>(null);
  const add = (kind: ColumnKind, channel?: Channel, patch?: Partial<Column>) => {
    const base = { ...presetColumn(state.lastSource, kind), ...patch };
    setDraft(channel ? { ...base, name: channel.name || `/${channel.id}`, channel } : base);
  };
  const create = (col: Column) => {
    setDraft(null);
    setJustAdded(col.id); // scroll to it
    setColumns((cols) => [...cols, col]);
    if (!hasAccount) setTabsMade(bumpTabsMade());
  };

  // A tapped hashtag: show its feed if there is one, otherwise preview a new one
  const latest = useRef({ columns: state.columns, add, create });
  latest.current = { columns: state.columns, add, create };
  // A tapped app name ("🫰 Quilcast"): its tab if you have one, otherwise offer one (added next to the tab you tapped in)
  const [client, setClient] = useState<{ fid: number; name: string; after?: string } | null>(null);
  useEffect(() => {
    const onClient = (e: Event) => {
      const { fid, name, after } = (e as CustomEvent<{ fid: number; name: string; after?: string }>).detail;
      const have = latest.current.columns.find((c) => c.onlyVia?.fid === fid);
      if (have) {
        document.getElementById(`col-${have.id}`)?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
        flash(t('Already on your board: {name}', { name: have.name }));
        return;
      }
      setClient({ fid, name, after });
    };
    window.addEventListener('tabbycats:client', onClient);
    return () => window.removeEventListener('tabbycats:client', onClient);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onTag = (e: Event) => {
      closePeeks();
      const tag = (e as CustomEvent<string>).detail;
      const have = latest.current.columns.find((c) => c.kind === 'keywords' && c.words?.length === 1 && c.words[0] === tag);
      if (have) document.getElementById(`col-${have.id}`)?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
      else latest.current.add('keywords', undefined, { name: tag.startsWith('$') ? tag.toUpperCase() : tag, emoji: tag.startsWith('$') ? '🪙' : '#️⃣', words: [tag], source: 'combined' });
    };
    // "Make a filtered tab" from Straight from Tap: a keyword tab for minus words, same network
    const onFiltered = (e: Event) =>
      latest.current.add('keywords', undefined, { name: t('Filtered'), emoji: '🧹', source: (e as CustomEvent<Source>).detail ?? 'combined' });
    window.addEventListener('tabbycats:hashtag', onTag);
    window.addEventListener('tabbycats:filtered', onFiltered);
    return () => {
      window.removeEventListener('tabbycats:hashtag', onTag);
      window.removeEventListener('tabbycats:filtered', onFiltered);
    };
  }, []);

  // A board sent from another device (/b/<id>)
  const [board, setBoard] = useState<Board | { error: string } | null>(null);
  useEffect(() => {
    const id = boardIdFromUrl();
    if (!id) return;
    takeBoard(id).then(setBoard, (e) => setBoard({ error: (e as Error).message }));
    history.replaceState(null, '', '/');
  }, []);
  // ...or pasted into this app ("Paste a link": how the iPhone's home-screen app gets one)
  useEffect(() => {
    const onBoard = (e: Event) => takeBoard((e as CustomEvent<string>).detail).then(setBoard, (err) => setBoard({ error: (err as Error).message }));
    window.addEventListener('tabbycats:board', onBoard);
    return () => window.removeEventListener('tabbycats:board', onBoard);
  }, []);
  // Signed out: one gentle line about signing in, shown once, after making a couple of tabs of your own,
  // on a second day's visit, or after a few minutes of reading (most readers never make a tab)
  const [tabsMade, setTabsMade] = useState(readTabsMade);
  const [visitDays] = useState(() => (hasAccount ? 0 : countVisitDay()));
  const [readLong, setReadLong] = useState(false);
  const [nudge, setNudge] = useState(false);
  useEffect(() => {
    if (hasAccount || nudgeSeen()) return;
    let seen = 0;
    const tick = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      seen += 15_000;
      if (seen >= READ_BEFORE_NUDGE) (clearInterval(tick), setReadLong(true));
    }, 15_000);
    return () => clearInterval(tick);
  }, [hasAccount]);
  useEffect(() => {
    if (hasAccount || nudgeSeen() || (tabsMade < 2 && visitDays < 2 && !readLong)) return;
    markNudgeSeen();
    setNudge(true);
    track('nudge_shown', 'nudge');
  }, [hasAccount, tabsMade, visitDays, readLong]);

  // After moving a board in: the accounts the other device was signed in with, to sign in here too
  // (kept for this visit, so it survives the reload a new language needs)
  const [signInHere, setSignInHere] = useState<SignedIn[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(SIGN_IN_HERE) ?? '[]');
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try {
      if (signInHere.length) sessionStorage.setItem(SIGN_IN_HERE, JSON.stringify(signInHere));
      else sessionStorage.removeItem(SIGN_IN_HERE);
    } catch {
      /* fine */
    }
  }, [signInHere]);
  const stillToSignIn = signInHere.filter((a) => accounts[a.network]?.fid !== a.fid);
  const boardTabs = board && !('error' in board) ? (board.boards ? board.boards.reduce((n, b) => n + b.columns.length, 0) : board.columns.length) : 0;
  const boardModal = board && (
    <Window label={t('Board from another device')} className="shared-feed" onClose={() => setBoard(null)}>
        <div className="shared-emoji">🐾</div>
        {'error' in board ? (
          <>
            <h2>{t("Link didn't work")}</h2>
            <p className="hint">{t('{error}. Make a new one on your other device.', { error: board.error })}</p>
            <div className="shared-actions">
              <button className="btn" onClick={() => setBoard(null)}>
                {t('OK')}
              </button>
            </div>
          </>
        ) : (
          <>
            <h2>{t(board.boards ? 'Your boards from another device' : 'Your board from another device')}</h2>
            <p className="shared-description">
              {board.boards
                ? board.boards.map((b) => `${b.emoji} ${b.name} (${b.columns.length})`).join(' · ')
                : board.columns.map((c) => `${c.emoji} ${c.name}`).join(' · ')}
            </p>
            <p className="hint">
              {/* one sentence per count, so each language can order it its own way */}
              {t(
                board.muted.length === 0
                  ? boardTabs === 1 ? '{n} tab.' : '{n} tabs.'
                  : boardTabs === 1
                    ? board.muted.length === 1 ? '{n} tab, {m} muted account.' : '{n} tab, {m} muted accounts.'
                    : board.muted.length === 1 ? '{n} tabs, {m} muted account.' : '{n} tabs, {m} muted accounts.',
                { n: boardTabs, m: board.muted.length },
              )}
              {board.packs.length > 0 && t(board.packs.length === 1 ? ' 1 sticker pack.' : ' {n} sticker packs.', { n: board.packs.length })}
              {state.onboarded && allColumns(state).length > 0 && t(' This replaces the tabs on this device.')}
            </p>
            <div className="shared-actions">
              <button className="btn-quiet" onClick={() => setBoard(null)}>
                {t('Keep mine')}
              </button>
              <button
                className="btn"
                onClick={() => {
                  // every board it had (fresh ids), the one that was open there open here
                  const boards = board.boards?.map((b, i) => ({ id: newId(), name: b.name, emoji: b.emoji, ...(i === (board.open ?? 0) ? {} : { columns: b.columns }) }));
                  setState((s) => {
                    const { boards: _was, board: _open, ...rest } = s;
                    void _was;
                    void _open;
                    return { ...rest, onboarded: true, columns: board.columns, muted: board.muted, ...(boards ? { boards, board: boards[board.open ?? 0].id } : {}) };
                  });
                  setSignInHere(board.signedIn);
                  addPacks(board.packs).catch(() => {}); // added to this device's packs (none removed)
                  addMutedApps(board.apps); // and its muted mini apps
                  setTheme(board.theme); // its Appearance
                  setBoard(null);
                  flash(t('Board moved in 🐾'));
                  // and its language (the app redraws in it after a reload; the sign-in prompt survives that)
                  if (board.lang !== chosenLocale()) {
                    try {
                      sessionStorage.setItem(SIGN_IN_HERE, JSON.stringify(board.signedIn));
                    } catch {
                      /* fine */
                    }
                    setTimeout(() => setLocale(board.lang), 600);
                  }
                }}
              >
                {state.onboarded && allColumns(state).length > 0 ? t('Replace my tabs') : t('Use this board')}
              </button>
            </div>
            <p className="hint">
              {t("Sign-ins don't move with the board: Each device gets its own posting key.")}
              {board.signedIn.length > 0 && t(" You'll be asked to sign in here next.")}
            </p>
          </>
        )}
    </Window>
  );

  // Client tabs made before an app's current account was known (the Farcaster app's old W): today's picture
  useEffect(() => {
    const stale = columns.filter((c) => c.onlyVia && appAccount(c.onlyVia.fid) !== c.onlyVia.fid && c.icon?.includes('3d6fFAI'));
    for (const c of stale)
      getProfile('farcaster', appAccount(c.onlyVia!.fid))
        .then((p) => p.pfp && /^https:\/\//.test(p.pfp) && setColumns((cols) => cols.map((x) => (x.id === c.id ? { ...x, icon: p.pfp } : x))))
        .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns.length]);
  const addClient = (c: { fid: number; name: string; after?: string }, icon?: string) => {
    const col: Column = { ...presetColumn('combined', 'all'), name: c.name, emoji: '📱', ...(icon ? { icon } : {}), onlyVia: { fid: c.fid, name: c.name } };
    setClient(null);
    setJustAdded(col.id); // scroll to it
    setColumns((cols) => {
      const i = c.after ? cols.findIndex((x) => x.id === c.after) : -1;
      return i < 0 ? [...cols, col] : [...cols.slice(0, i + 1), col, ...cols.slice(i + 1)];
    });
    flash(t('Added "{name}" 🐾', { name: c.name }));
  };
  // "🍴 Fork this list" on a tab: a new tab right after it, its own list from now on (the original is untouched)
  useEffect(() => {
    const onFork = (e: Event) => {
      const src = (e as CustomEvent<Column>).detail;
      const col: Column = {
        ...presetColumn(src.source, src.kind),
        name: src.name,
        emoji: src.emoji,
        ...(src.icon ? { icon: src.icon } : {}),
        ...(src.description ? { description: src.description } : {}),
        ...(src.kind === 'keywords' ? { words: src.words ?? [] } : { members: src.members ?? [], ...(src.only?.length ? { only: src.only } : {}) }),
        // yours now; whose it was stays in its data
        ...(src.by ? { forkedFrom: { by: src.by, ...(src.live?.id ?? src.from ? { id: src.live?.id ?? src.from } : {}), ...(src.remote ? { url: src.remote } : {}), ...(src.rev ? { rev: src.rev } : {}) } } : {}),
        ...(src.live || src.from ? { from: src.live?.id ?? src.from } : {}),
        forked: true,
        addedAt: Date.now(),
      };
      setJustAdded(col.id);
      setColumns((cols) => {
        const i = cols.findIndex((x) => x.id === src.id);
        return i < 0 ? [...cols, col] : [...cols.slice(0, i + 1), col, ...cols.slice(i + 1)];
      });
      flash(t('Forked "{name}" 🍴', { name: src.name }));
    };
    window.addEventListener('tabbycats:fork', onFork);
    return () => window.removeEventListener('tabbycats:fork', onFork);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const clientModal = client && <ClientModal client={client} onAdd={(icon) => addClient(client, icon)} onClose={() => setClient(null)} />;

  // The shared tab as a preview column (one object per tab, so its casts load once)
  const peekCol = useMemo<Column | null>(
    () =>
      incoming && {
        ...presetColumn(incoming.source, incoming.words ? 'keywords' : 'list'),
        id: 'peek',
        name: incoming.name,
        emoji: incoming.emoji,
        ...(incoming.words ? { words: incoming.words } : { members: incoming.fids.map((fid) => ({ fid })), ...(incoming.only ? { only: incoming.only } : {}) }),
        ...incoming.view, // previewed the way its curator sees it
      },
    [incoming],
  );
  const sharedModal = incoming && (
        <SharedFeedModal
          feed={incoming}
          peek={() => (
            <ColumnView
              preview
              col={peekCol!}
              index={0}
              count={1}
              justAdded={false}
              muted={mutedSet}
              onMute={(fid, username) => mute('farcaster', fid, username)}
              onChange={() => {}}
              onRemove={() => {}}
              onMove={() => {}}
            />
          )}
          onClose={() => {
            clearSharedFeedFromUrl();
            setIncoming(null);
          }}
          onAdd={(members, fork) => {
            const col = {
              ...presetColumn(incoming.source, incoming.words ? 'keywords' : 'list'),
              name: incoming.name,
              emoji: incoming.emoji,
              description: incoming.description,
              ...(incoming.words ? { words: incoming.words } : { members, ...(incoming.only ? { only: incoming.only } : {}) }),
              // the curator's view settings (hide replies, hidden apps, languages): where you start, yours to change
              ...incoming.view,
              // following: credit its curator; a copy is yours, with whose it was kept in its data (unless it was yours).
              // Another app's list (a Quilcast link) is always followed, so its curator is credited too (with its ✓)
              ...(incoming.by && incoming.by.fid !== (accounts[incoming.by.network]?.fid ?? -1)
                ? (incoming.live || incoming.remote) && !fork
                  ? { by: incoming.by, ...(incoming.forkedFrom ? { forkedFrom: incoming.forkedFrom } : {}) }
                  : { forkedFrom: { by: incoming.by, ...(incoming.from ? { id: incoming.from } : {}), ...(incoming.remote ? { url: incoming.remote } : {}), ...(incoming.revision ? { rev: incoming.revision } : {}) } }
                : {}),
              ...(incoming.live && !fork ? { live: { id: incoming.live } } : {}),
              ...(fork ? { forked: true } : {}),
              addedAt: Date.now(),
              ...(incoming.remote ? { remote: incoming.remote, ...(incoming.signedBy ? { signedBy: incoming.signedBy } : {}) } : {}),
              ...(incoming.from ? { from: incoming.from } : {}),
              ...(incoming.revision ? { rev: incoming.revision } : {}),
            };
            setJustAdded(col.id);
            track('share_added', state.onboarded ? '' : 'new', incoming.from);
            // First visit straight from a share link: start them with the basics plus this feed
            setState((s) =>
              s.onboarded
                ? { ...s, columns: [...s.columns, col] }
                : { ...s, onboarded: true, columns: [...starterColumns(), col] },
            );
            clearSharedFeedFromUrl();
            setIncoming(null);
            flash(t('Added "{name}" 🐾', { name: incoming.name }));
          }}
        />
      );

  const peekModals = peeks.map((pk, i) => {
    const top = i === peeks.length - 1;
    const back = i > 0 && top ? peekBack : undefined;
    const label = backLabel(peeks[i - 1]);
    if (pk.kind === 'search')
      return (
        <Suspense key={pk.id} fallback={null}>
          <SearchView
            behind={!top}
            muted={mutedSet}
            onMute={(fid, username) => mute('farcaster', fid, username)}
            onAddTab={(q) => {
              closePeeks();
              add('keywords', undefined, { name: q.slice(0, 60), emoji: '🔎', words: [q], source: 'combined' });
            }}
            onBack={back}
            backLabel={label}
            onClose={closePeeks}
          />
        </Suspense>
      );
    if (pk.kind === 'channel')
      return (
        <ChannelView
          key={pk.id}
          behind={!top}
          id={pk.channel}
          muted={mutedSet}
          onMute={(fid, username) => mute('farcaster', fid, username)}
          hasTab={(url) => state.columns.some((c) => c.kind === 'channel' && c.channel?.url === url)}
          onAddTab={(col) => {
            closePeeks();
            // First visit straight from a /ch/ link: start them with the basics plus this channel
            if (!state.onboarded) {
              setJustAdded(col.id);
              setState((st) => ({ ...st, onboarded: true, columns: [...starterColumns(), col] }));
            } else create(col);
            flash(t('Added {name} as a tab 🐾', { name: col.name }));
          }}
          onBack={back}
          backLabel={label}
          onClose={closePeeks}
        />
      );
    return pk.kind === 'thread' ? (
      <ThreadView
        key={pk.id}
        behind={!top}
        cast={pk.cast}
        muted={mutedSet}
        onMute={(fid, username) => mute('farcaster', fid, username)}
        onBack={back}
        backLabel={label}
        onClose={closePeeks}
        invite={!hasAccount && pk.cast.hash.toLowerCase() === linkedCast ? () => setSigningIn('choose', '', 'link') : undefined}
      />
    ) : (
      <ProfileView
        key={pk.id}
        behind={!top}
        network={pk.network}
        fid={pk.fid}
        muted={mutedSet}
        onMute={(fid, username) => mute(pk.network, fid, username)}
        hasTab={state.columns.some((c) => c.kind === 'list' && c.members?.length === 1 && c.members[0].fid === pk.fid)}
        onAddTab={(col) => {
          closePeeks();
          create(col);
          flash(t('Added {name} as a tab 🐾', { name: col.name }));
        }}
        onBack={back}
        backLabel={label}
        onClose={closePeeks}
      />
    );
  });
  const threadModal = peekModals;

  if (!state.onboarded) {
    return (
      <div className="app">
        <Welcome
          onStart={(picks) => setState((s) => ({ ...s, onboarded: true, columns: starterColumns(picks) }))
          }
        />
        {sharedModal}
        {clientModal}
        {boardModal}
        {stickerPack && <StickerPackModal manifestUrl={stickerPack} onClose={() => setStickerPack(null)} />}
        {receiving && <ReceiveModal onClose={() => setReceiving(false)} />}
        {threadModal}
        {toastView}
      </div>
    );
  }

  return (
    <WriteContext.Provider value={writeApi}>
    <div className="app">
      <header className="topbar">
        <button className="brand" onClick={() => setShowAbout(true)} title={t('Settings')}>
          <span className="logo-wrap">
            <Logo className="logo" />
          </span>
          <span className="wordmark">TabbyCats</span>
        </button>
        {hasBoards(state) && <BoardSwitcher state={state} latest={boardLatest} onSwitch={toBoard} onNew={startBoard} onManage={() => setManagingBoards(true)} />}
        <div className="prefs">
          <button className="btn-quiet small search-btn" title={`${t('Search')} (⌘K)`} aria-label={t('Search')} onClick={openSearch}>
            <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
              <circle cx="8.5" cy="8.5" r="5.5" />
              <path d="M13 13l4 4" />
            </svg>
            <span className="search-word">{t('Search')}</span>
          </button>
          <button
            className="btn-quiet small add-tab-btn"
            title={t('Create a new tab')}
            onClick={() => {
              const add = document.querySelector<HTMLElement>('.add-column');
              if (!add) return;
              add.scrollIntoView({ behavior: 'smooth', inline: 'end', block: 'nearest' });
              add.classList.remove('nudge');
              void add.offsetWidth; // restart the glow if pressed again
              add.classList.add('nudge');
            }}
          >
            {t('＋ Tab')}
          </button>
          {hasAccount && (
            <Stripes accounts={ALL_NETWORKS.flatMap((n) => (accounts[n]?.signer ? [{ network: n, fid: accounts[n]!.fid, signer: accounts[n]!.signer }] : []))} />
          )}
          {hasAccount && (
            <button className="btn small" onClick={() => setComposing({})}>
              {t('＋ Cast')}
            </button>
          )}
          {ALL_NETWORKS.filter((n) => accounts[n]).map((n) => (
            <span key={n} className="chip account-chip" title={t('Signed in to {net}', { net: NETWORKS[n].label })}>
              <AccountPfp network={n} fid={accounts[n]!.fid} />
              @{accounts[n]!.username ?? accounts[n]!.fid}
              <span className={`net net-${n}`}>{NETWORKS[n].label}</span>
              <button
                title={t('Sign out of {net}', { net: NETWORKS[n].label })}
                aria-label={t('Sign out of {net}', { net: NETWORKS[n].label })}
                onClick={() => {
                  if (
                    confirm(
                      n === 'farcaster'
                        ? t('Sign out of Farcaster on this device? Your board stays put.\n\nThis forgets the posting key here. To revoke it everywhere, remove TabbyCats in the Farcaster app under Settings → Connected apps.')
                        : t('Sign out of Hypersnap on this device? Your board stays put.\n\nThis forgets the posting key here. It stops working on its own after 90 days.'),
                    )
                  )
                    setAccount(n, null);
                }}
              >
                ⎋
              </button>
            </span>
          ))}
          {ALL_NETWORKS.some((n) => !accounts[n]) && (
            <button className={hasAccount ? 'btn-quiet small' : 'btn small'} onClick={() => setSigningIn('choose', '', 'topbar')}>
              {hasAccount ? t('+ Sign in') : t('Sign in')}
            </button>
          )}
          {/* only once you've muted someone: an empty "Muted (0)" is just clutter */}
          {state.muted.length + mutedApps.length > 0 && (
            <button className="btn-quiet small" onClick={() => setShowMuted(!showMuted)} aria-expanded={showMuted}>
              {t('Muted ({n})', { n: state.muted.length + mutedApps.length })}
            </button>
          )}
          {/* The word on wider screens, a gear on phones (where the bar is short) */}
          <button className="follow-link settings-link" onClick={() => setShowAbout(true)} aria-label={t('Settings')} title={t('Settings')}>
            <span className="settings-word">{t('Settings')}</span>
            <span className="settings-gear" aria-hidden="true">⚙︎</span>
          </button>
        </div>
      </header>

      {showMuted && state.muted.length + mutedApps.length > 0 && (
        <div className="muted-panel">
          {/* Two labelled rows, same shape: what's muted, then where it's from */}
          {state.muted.length > 0 && (
            <div className="muted-row">
              <span className="muted-label">{t('Accounts')}</span>
              <div className="chips">
              {state.muted.map((m) => (
                <span key={`${m.network}:${m.fid}`} className="chip">
                  {m.username ? `@${m.username}` : `fid ${m.fid}`} <span className="chip-site">· {NETWORKS[m.network].label}</span>
                  <button
                    aria-label={t('Unmute {who}', { who: m.username ?? m.fid })}
                    title={t('Unmute')}
                    onClick={() =>
                      setState((s) => ({ ...s, muted: s.muted.filter((x) => !(x.network === m.network && x.fid === m.fid)) }))
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
              </div>
            </div>
          )}
          {/* Mini apps muted from a cast's ··· menu: their name and site */}
          {mutedApps.length > 0 && (
            <div className="muted-row">
              <span className="muted-label">{t('Mini apps')}</span>
              <div className="chips">
              {mutedApps.map((a) => (
                <span key={a.keys[0]} className="chip">
                  {a.name} <span className="chip-site">· {a.keys[0].replace(/\/miniapps\/.*/, '')}</span>
                  <button aria-label={t('Unmute {who}', { who: a.name })} title={t('Unmute')} onClick={() => unmuteApp(a)}>
                    ×
                  </button>
                </span>
              ))}
              </div>
            </div>
          )}
        </div>
      )}

      <main className="board" ref={boardRef}>
        {columns.map((col, i) => (
          <ColumnView
            key={col.id}
            col={col}
            index={i}
            count={columns.length}
            justAdded={col.id === justAdded}
            muted={mutedSet}
            onMute={(fid, username) => mute(col.source === 'hypersnap' ? 'hypersnap' : 'farcaster', fid, username)}
            onChange={(patch) => setColumns((cols) => cols.map((c) => (c.id === col.id ? { ...c, ...patch } : c)))}
            onRemove={() => {
              forgetSeen(col.id);
              setColumns((cols) => cols.filter((c) => c.id !== col.id));
            }}
            boards={state.boards}
            boardId={openBoard(state)?.id}
            onMoveTo={(to) => moveTabTo(col, i, to, state.boards?.find((b) => b.id === to)?.name ?? '')}
            onMoveToNew={(name) => moveTabToNew(col, i, name)}
            onMove={(dir) =>
              setColumns((cols) => {
                const next = [...cols];
                const j = i + dir;
                [next[i], next[j]] = [next[j], next[i]];
                return next;
              })
            }
          />
        ))}
        <AddColumn board={state} onNewBoard={startBoard} source={state.lastSource} onSource={(src) => setState((s) => ({ ...s, lastSource: src }))} onAdd={add}
          myFids={myFids}
          openLists={openLists}
          onLink={async (href) => {
            const f = await fetchListByLink(href);
            if (!f) throw new Error(t("That list isn't available anymore"));
            setIncoming(f);
          }}
        />
      </main>

      {stickerPack && <StickerPackModal manifestUrl={stickerPack} onClose={() => setStickerPack(null)} />}
      {managingBoards && hasBoards(state) && (
        <BoardsWindow
          state={state}
          onRename={(id, name, emoji) => setState((s) => renameBoard(s, id, name, emoji))}
          onDelete={(id) => setState((s) => deleteBoard(s, id))}
          onClose={() => setManagingBoards(false)}
        />
      )}
      <BackgroundNotifications state={state} accounts={accounts} muted={mutedSet} onLatest={(b, ts) => setBoardLatest((l) => (l[b] === ts ? l : { ...l, [b]: ts }))} />
      <LiveAccountAlerts accounts={accounts} muted={mutedSet} boardId={currentBoardId} />
      {receiving && <ReceiveModal onClose={() => setReceiving(false)} />}
      <TipHost />
      {threadModal}
      {draft && (
        <Suspense fallback={null}>
          <NewFeed key={draft.id} initial={draft} muted={mutedSet} onMute={(fid, username) => mute(draft.source === 'hypersnap' ? 'hypersnap' : 'farcaster', fid, username)} onCreate={(col) => (col.kind === 'list' || col.kind === 'keywords' ? track('tab_made', col.kind) : undefined, create(col))} onCancel={() => setDraft(null)} />
        </Suspense>
      )}

      {signingIn === 'choose' && (
        <SignInChooser accounts={accounts} why={chooserWhy} onPick={(n) => setSigningIn(n)} onClose={() => setSigningIn(null)} />
      )}
      {signingIn === 'farcaster' && (
        <FarcasterSignIn
          note={signInNote}
          why={signInWhy.current}
          onClose={() => setSigningIn(null)}
          onDone={(a) => {
            setAccount('farcaster', a);
            track('farcaster_done', signInWhy.current);
            setSigningIn(null);
            flash(t('Welcome in, @{name} 🐾', { name: a.username ?? a.fid }));
          }}
        />
      )}
      {signingIn === 'hypersnap' && (
        <HypersnapSignIn
          note={signInNote}
          onClose={() => ((pendingHsReply.current = null), setSigningIn(null))}
          onDone={(a) => {
            setAccount('hypersnap', a);
            track('hypersnap_done', signInWhy.current);
            setSigningIn(null);
            // Signed in to send a reply there ("Send it there too"): the same reply, same ID, now on Hypersnap
            const reply = pendingHsReply.current;
            pendingHsReply.current = null;
            if (reply && reply.fid === a.fid)
              copyToHypersnap(a, reply).then(
                () => flash(t('Your reply is on Hypersnap too 🐾')),
                () => flash(t("Couldn't send your reply to Hypersnap. Try ··· → Send to Hypersnap on it.")),
              );
            else flash(t('Hypersnap unlocked, @{name} 🐾', { name: a.username ?? a.fid }));
          }}
        />
      )}
      {composing && hasAccount && (
        <Composer
          accounts={accounts}
          parent={composing.parent}
          replyNetwork={composing.network}
          initialText={composing.text}
          quote={composing.quote}
          onClose={() => setComposing(null)}
          onSent={(note, unreached) =>
            unreached
              ? flash(
                  t("@{name} is on Hypersnap and won't see this yet 🐾", { name: unreached.name }),
                  () => {
                    pendingHsReply.current = unreached.reply;
                    setSigningIn('hypersnap', t('Sign in to Hypersnap to send your reply there too.'), 'nudge');
                  },
                  { hold: true, label: t('Send it there too') },
                )
              : flash(note ?? (composing.parent ? t('Reply sent 🐾') : composing.quote ? t('Quote sent 🐾') : t('Cast sent 🐾')))
          }
        />
      )}
      {showAbout && (
        <Suspense fallback={null}>
          <AboutModal state={state} onClose={() => setShowAbout(false)} />
        </Suspense>
      )}
      {sharedModal}
      {clientModal}
      {boardModal}
      {nudge && !hasAccount && !signingIn && !stillToSignIn.length && (
        <div className="also-farcaster" role="dialog" aria-label={t('Sign in')}>
          <span>{t('Sign in to reply, like and treat on Farcaster and Hypersnap, right from your tabs.')}</span>
          <button className="btn small" onClick={() => (setNudge(false), setSigningIn('choose', '', 'nudge'))}>
            {t('Sign in')}
          </button>
          <button className="btn small" onClick={() => (setNudge(false), track('nudge_dismissed', 'nudge'))}>
            {t('Not now')}
          </button>
        </div>
      )}
      {stillToSignIn.length > 0 && !signingIn && (
        <div className="also-farcaster" role="dialog" aria-label={t('Sign in on this device')}>
          <span>
            {t(stillToSignIn[0].username ? 'On your other device you cast to {nets} as @{name}. Sign in here too?' : 'On your other device you cast to {nets}. Sign in here too?', {
              nets: stillToSignIn.map((a) => NETWORKS[a.network].label).join(t(' and ')),
              name: stillToSignIn[0].username ?? '',
            })}
          </span>
          {stillToSignIn.map((a) => (
            <button key={a.network} className="btn small" onClick={() => setSigningIn(a.network)}>
              {NETWORKS[a.network].label}
            </button>
          ))}
          <button className="btn small" onClick={() => setSignInHere([])}>
            {t('Later')}
          </button>
        </div>
      )}
      {!stillToSignIn.length && (
        <AlsoFarcaster
          accounts={accounts}
          onAdd={(a) => {
            setAccount('farcaster', a);
            flash(t('Casting to Farcaster and Hypersnap'));
          }}
        />
      )}
      {playing && (
        <Suspense fallback={null}>
          <NineLives
            onClose={() => setPlaying(false)}
            onShare={(text) => {
              setPlaying(false);
              setComposing({ text: `${text} on tabbycats.party 🐾` });
            }}
          />
        </Suspense>
      )}
      {toastView}
    </div>
    </WriteContext.Provider>
  );
}

