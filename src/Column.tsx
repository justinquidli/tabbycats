import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { locale, span, t } from './i18n';
import { TipButton } from './treat';
import { type Cast, type Network, getCast, getCastsByChannel, searchCasts, getCastsByFid, getFollowing, getMostLiked, getProfile, resolveHandle, searchAccounts } from './api';
import { CastBoundary, CastCard, findCast, useProfile } from './CastCard';
import { type Column, LINKCAST_ICON } from './store';
import { useWrite } from './account';
import { useMentionSuggestions } from './mentions';
import { pickStrays, today } from './strays';
import { ProfileHover } from './ProfileCard';
import { FIRST_NATIVE_FID, SOURCES, type Source, mergeByHash, useCombinedFirehose, useSourceFilter } from './sources';
import { CAT_CHANNELS, isCatCast, talksAboutCats, useCatPhotos, useCatTargets } from './cats';
import { useKnownStickers } from './stickers';
import { InChannel, channelLink } from './channels';
import { appAccount, appLabel, useViaFor, viaOf } from './via';
import { LANGS, type Lang, everyTabLangs, langOf, setEveryTabLangs, upgradeLangs, useEveryTabLangs } from './lang';
import { hasMutedApp, useMutedApps } from './mutedApps';
import { MAX_WORDS, cleanWords, describeWords, keywordMatcher, minusWords, plusWords } from './keywords';
import { notePosts, pickAccounts } from './activity';
import { Notifications } from './Notifications';
import { ConvoCard, type Item, convosOn, gather, isConvo } from './convos';
import { MAX_BOARDS } from './boards';
import { claimEdit, claimShared, fetchListByLink, fetchLiveFeed, liveShareLink, shareLink, syncLiveFeed } from './share';
import { readSeen, sinceLabel, tracksSeen, writeSeen } from './seen';
import { clearBoardUnread } from './alerts';
import { DesktopAlertsSetting } from './LiveAlerts';

const MAX_HISTORY_FIDS = 300;
const PAGE = 50;

const EMOJI = ['🌊', '👥', '📋', '🐈', '🔥', '😂', '🪙', '🛠️', '🎨', '🎵', '⚽', '📰', '🧠', '💼', '🌱', '⭐', '🚀', '🍿', '👀', '💬', '🎩', '⛩️', '🫰', '🐸', '🏗️'];

interface FidState {
  fids?: number[];
  loading: boolean;
  error?: string;
}

const followCache = new Map<string, number[]>();

// Handles and follow lists come from Farcaster's node (shared history), except for
// Hypersnap-only feeds and native Hypersnap accounts, which only Hypersnap knows.
// Only jump into a text box on computers. On phones that pops the keyboard up over the screen
// before you've had a look at it.
const canAutoFocus = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;

export const graphNetwork = (source: Source, fid?: number): Network =>
  source === 'hypersnap' || (fid !== undefined && fid >= FIRST_NATIVE_FID) ? 'hypersnap' : 'farcaster';

// Follows for a Combined tab: both networks' lists merged (they're the same up to the Nov 12, 2026 split,
// then each network keeps its own). Both nodes are asked at once; one that's slow (6s) or down is left out.
async function followsFromBoth(fid: number): Promise<number[]> {
  const within = (p: Promise<number[]>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error(t('The node took too long to answer. Try again in a moment.'))), 6000))]);
  const got = await Promise.allSettled([within(getFollowing('farcaster', fid)), within(getFollowing('hypersnap', fid))]);
  const lists = got.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  if (!lists.length) throw (got[0] as PromiseRejectedResult).reason;
  return [...new Set(lists.flat())];
}

function useColumnFids(source: Source, col: Column): FidState {
  const listKey = (col.kind === 'strays' ? col.strays?.fids ?? [] : (col.members ?? []).map((m) => m.fid)).join(',');
  const [state, setState] = useState<FidState>({ loading: false });
  useEffect(() => {
    if (col.kind === 'list') {
      setState({ fids: col.members?.map((m) => m.fid) ?? [], loading: false });
      return;
    }
    if (col.kind === 'strays') {
      setState({ fids: col.strays?.fids ?? [], loading: !col.strays?.fids.length });
      return;
    }
    if ((col.kind !== 'following' && col.kind !== 'favorites') || !col.handle) {
      setState({ loading: false });
      return;
    }
    const cacheKey = `${col.kind}:${source}:${col.handle.toLowerCase()}`;
    const cached = followCache.get(cacheKey);
    if (cached) {
      setState({ fids: cached, loading: false });
      return;
    }
    let live = true;
    setState({ loading: true });
    (async () => {
      try {
        // Combined: the handle may only exist on Hypersnap (accounts made there, or switched from a Hypersnap tab)
        const fid = await resolveHandle(graphNetwork(source), col.handle!).catch((e) =>
          source === 'combined' ? resolveHandle('hypersnap', col.handle!) : Promise.reject(e),
        );
        const net = graphNetwork(source, fid);
        let fids: number[];
        if (col.kind === 'favorites') {
          // Rebuilt from scratch on every visit, so it follows where your attention goes
          fids = (await getMostLiked(net, fid)).map((x) => x.fid);
          if (!fids.length) throw new Error(t('No likes in the past 4 weeks yet. Like a few casts and this fills up.'));
        } else
          // Combined: follows on either network (a native Hypersnap account only has Hypersnap's)
          fids = source === 'combined' && net === 'farcaster' ? await followsFromBoth(fid) : await getFollowing(net, fid);
        followCache.set(cacheKey, fids);
        if (live) setState({ fids, loading: false });
      } catch (e) {
        if (live) setState({ loading: false, error: (e as Error).message });
      }
    })();
    return () => {
      live = false;
    };
  }, [source, col.kind, col.handle, listKey]);
  return state;
}

// Recent casts for a set of accounts: native Hypersnap accounts from Hypersnap's node,
// everyone else from Farcaster's (which has nearly every cast).
function useHistory(source: Source, fids?: number[]) {
  const key = fids?.join(',') ?? '';
  const [casts, setCasts] = useState<Cast[]>([]);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    setCasts([]);
    if (!fids?.length) return;
    let live = true;
    const target = pickAccounts(fids, MAX_HISTORY_FIDS); // recent posters first, then a random mix
    const pageSize = target.length === 1 ? 100 : target.length <= 20 ? 25 : target.length <= 100 ? 10 : 5; // one person (a profile): enough to fill it with their own casts
    // Older accounts can have casts on Hypersnap that never reached Farcaster (a Hypersnap-only app, or a
    // Farcaster outage), so they're asked of both: Farcaster first (the shared queue keeps that order, so
    // tabs fill as fast as before), then Hypersnap fills in what only it has.
    const older = target.filter((fid) => fid < FIRST_NATIVE_FID);
    const jobs: { network: Network; fid: number }[] = [
      ...(source === 'hypersnap' ? [] : older.map((fid) => ({ network: 'farcaster' as Network, fid }))),
      ...(source === 'farcaster' ? [] : target.map((fid) => ({ network: 'hypersnap' as Network, fid }))),
    ];
    const found: Record<Network, Cast[]> = { farcaster: [], hypersnap: [] };
    const publish = () =>
      setCasts(mergeByHash([
        { network: 'farcaster', casts: found.farcaster },
        { network: 'hypersnap', casts: found.hypersnap },
      ]));
    let done = 0;
    setLoading(true);
    Promise.all(
      jobs.map((j) =>
        getCastsByFid(j.network, j.fid, pageSize)
          .then((cs) => found[j.network].push(...cs))
          .catch(() => {})
          .finally(() => {
            done++;
            if (live && done % 15 === 0) publish();
          }),
      ),
    ).then(() => {
      if (!live) return;
      publish();
      setLoading(false);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, key]);
  return { casts, loading };
}

// Recent casts in a channel, from both networks (some only reach one of them)
function useChannelHistory(urls: string[] = [], perChannel = 60) {
  const [casts, setCasts] = useState<Cast[]>([]);
  const [loading, setLoading] = useState(false);
  const key = urls.join(' ');
  useEffect(() => {
    setCasts([]);
    if (!urls.length) return;
    let live = true;
    setLoading(true);
    Promise.all(
      urls.flatMap((url) =>
        (['farcaster', 'hypersnap'] as Network[]).map((n) =>
          getCastsByChannel(n, url, perChannel)
            .then((casts) => ({ network: n, casts }))
            .catch(() => ({ network: n, casts: [] as Cast[] })),
        ),
      ),
    ).then((lists) => {
      if (!live) return;
      setCasts(mergeByHash(lists));
      setLoading(false);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { casts, loading };
}

// The Linkcast feed (from Linkcast's public pages, via the Worker): the last 24 hours' top links in Linkcast's order, then links
// posted after the feed opened, newest first above them. Linkcast sends cast ids (it reads both
// Farcaster and Hypersnap); each cast loads from Farcaster, or from Hypersnap if it's only there.
function useLinks(on: boolean) {
  const [top, setTop] = useState<Cast[]>([]);
  const [period, setPeriod] = useState<'24h' | 'yesterday' | 'latest'>('24h'); // which Linkcast list the top came from
  const [newer, setNewer] = useState<Cast[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!on) return;
    let live = true;
    const opened = Date.now();
    const seen = new Set<string>();
    const load = async (ids: { fid: number; hash: string }[]) =>
      (
        await Promise.all(
          ids.map(async (id) => (await getCast('farcaster', id).catch(() => null)) ?? (await getCast('hypersnap', id).catch(() => null))),
        )
      ).filter((c): c is Cast => !!c);
    setLoading(true);
    fetch('/api/links/top?v=24h', { cache: 'no-cache' }) // always check back (our server caches it); ?v skips copies kept from the daily-digest version
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(async (d: { period?: string; casts: { fid: number; hash: string }[] }) => {
        d.casts.forEach((c) => seen.add(c.hash));
        const casts = await load(d.casts);
        if (!live) return;
        setTop(casts);
        setPeriod(d.period === 'yesterday' || d.period === 'latest' ? d.period : '24h');
      })
      .catch(() => live && setFailed(true))
      .finally(() => live && setLoading(false));
    // New links since the feed opened
    const poll = async () => {
      try {
        const d: { casts: { fid: number; hash: string; ts: number }[] } = await (await fetch('/api/links/latest', { cache: 'no-cache' })).json();
        const fresh = d.casts.filter((c) => c.ts > opened - 60000 && !seen.has(c.hash));
        if (!fresh.length) return;
        fresh.forEach((c) => seen.add(c.hash));
        const casts = await load(fresh);
        if (live) setNewer((n) => [...casts, ...n].sort((a, b) => b.ts - a.ts));
      } catch {
        /* try again next time */
      }
    };
    // Linkcast's trusted sharers post about one link an hour: check every 5 minutes, and not while the tab is hidden
    const timer = setInterval(() => document.visibilityState === 'visible' && poll(), 5 * 60000);
    const back = () => document.visibilityState === 'visible' && poll(); // catch up on returning to the tab
    document.addEventListener('visibilitychange', back);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [on]);
  // A link can land in both if a new-links check ran before the day's top had loaded: show it once, as new
  const list = useMemo(() => {
    const isNew = new Set(newer.map((c) => c.hash));
    return [...newer, ...top.filter((c) => !isNew.has(c.hash))];
  }, [newer, top]);
  const topHashes = useMemo(() => {
    const isNew = new Set(newer.map((c) => c.hash));
    return new Set(top.map((c) => c.hash).filter((h) => !isNew.has(h)));
  }, [newer, top]);
  return { list, topHashes, period, loading, failed };
}

// What the Cats feed searches for older casts (each result is still checked by isCatCast)
// The Cats feed's history: cat photos from the last day and cat words in many languages, gathered by
// our server for everyone (worker/cats.js), so opening the tab is one request, not a search per word
function useCatHistory(on: boolean) {
  const [casts, setCasts] = useState<Cast[]>([]);
  const [photos, setPhotos] = useState<Set<string>>(new Set()); // casts our server saw a cat in
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    if (!on) return;
    let live = true;
    setLoading(true);
    fetch('/api/cats')
      .then((r) => (r.ok ? r.json() : { casts: [] }))
      .then(async (d: { casts?: { fid: number; hash: string; photo?: boolean }[] }) => {
        const ids = (d.casts ?? []).slice(0, 80);
        if (live) setPhotos(new Set(ids.filter((c) => c.photo).map((c) => c.hash)));
        const got = await Promise.all(ids.map(async (id) => (await getCast('farcaster', id).catch(() => null)) ?? (await getCast('hypersnap', id).catch(() => null))));
        if (live) setCasts(got.filter((c): c is Cast => !!c));
      })
      .catch(() => {})
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [on]);
  return { casts, photos, loading };
}

// Past casts for a keyword feed, from Hypersnap's search (emoji can't be searched). Each word is
// searched on its own (hashtags without the #), then everything is re-checked with the feed's own
// exact matching, since search also matches loosely ("yerba mate" finds any "mate").
function useKeywordHistory(words: string[] | undefined) {
  const [casts, setCasts] = useState<Cast[]>([]);
  const [loading, setLoading] = useState(false);
  const key = (words ?? []).join('\n');
  useEffect(() => {
    setCasts([]);
    const queries = [...new Set(plusWords(words).map((w) => w.replace(/^#/, '').trim()).filter((w) => /[\p{L}\p{N}]/u.test(w)))];
    if (!queries.length) return setLoading(false);
    let live = true;
    setLoading(true);
    const match = keywordMatcher(words ?? []);
    Promise.all(queries.map((q) => searchCasts(q, 25).catch(() => [] as Cast[]))).then((lists) => {
      if (!live) return;
      setCasts(mergeByHash([{ network: 'hypersnap', casts: lists.flat().filter(match) }]));
      setLoading(false);
    });
    return () => {
      live = false;
      setLoading(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { casts, loading };
}

// Words, phrases, hashtags or emoji to watch for, shown as removable chips (like accounts)
export function WordsEditor({ words, onChange, autoFocus, label = t('Words or hashtags'), hint, placeholder = t('e.g. #gm, $ETH, base, 🔥') }: { words: string[]; onChange: (words: string[]) => void; autoFocus?: boolean; label?: string; hint?: string; placeholder?: string }) {
  const [v, setV] = useState('');
  const add = () => {
    if (!v.trim()) return;
    const next = cleanWords([...words, ...v.split(',')]);
    if (next.length !== words.length) onChange(next);
    setV('');
  };
  return (
    <div className="field">
      <label>{label}</label>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          value={v}
          onChange={(e) => setV(e.target.value)}
          onBlur={add}
          placeholder={placeholder}
          aria-label={t('Words or hashtags')}
          autoFocus={autoFocus && canAutoFocus}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <button className="btn">{t('Add')}</button>
      </form>
      <div className="chips">
        {words.map((w) => (
          <span key={w} className="chip">
            {w}
            <button aria-label={t('Remove {name}', { name: w })} onClick={() => onChange(words.filter((x) => x !== w))}>
              ×
            </button>
          </span>
        ))}
      </div>
      <p className="hint">{hint ?? t('"gm" also catches #gm, while "#gm" catches only the hashtag. Same for $tickers: "eth" catches $ETH too. Emoji work too. Up to {n}.', { n: MAX_WORDS })}{locale === 'ja' ? '' : ' '}{t('Put a minus in front to hide casts with a word, like -airdrop.')}</p>
    </div>
  );
}

// Lists: optionally only the casts that mention certain words (folded away until asked for)
export function OnlyWords({ col, onChange }: { col: Column; onChange: (patch: Partial<Column>) => void }) {
  const only = col.only ?? [];
  const [open, setOpen] = useState(only.length > 0);
  if (!open)
    return (
      <button className="link only-words-open" onClick={() => setOpen(true)}>
        {t('+ Only casts with certain words')}
      </button>
    );
  return (
    <WordsEditor
      words={only}
      onChange={(w) => onChange({ only: w.length ? w : undefined })}
      autoFocus={!only.length}
      label={t('Only casts with')}
      hint={only.length ? t('Casts from these accounts that mention any of these.') : t('Leave empty for everything they cast.')}
    />
  );
}

// Tabs keep the name they were given; ours (unrenamed) show in your language
const DEFAULT_NAMES: Partial<Record<Column['kind'], string>> = { all: 'Straight from Tap', cats: 'Cats', following: 'Following', favorites: 'Favorites', notifications: 'Notifications', strays: 'Strays' };
const shownName = (col: Column) => (col.name && col.name === DEFAULT_NAMES[col.kind] ? t(col.name) : col.name);

export function EmojiField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="field">
      <label>{t('Icon')}</label>
      <div className="emoji-row">
        <input className="emoji-input" value={value} maxLength={8} onChange={(e) => onChange(e.target.value)} aria-label={t('Tab icon')} />
        <span className="hint">{t('Type any emoji, or pick one:')}</span>
      </div>
      <div className="emoji-grid">
        {EMOJI.map((e) => (
          <button key={e} className={e === value ? 'on' : ''} onClick={() => onChange(e)}>
            {e}
          </button>
        ))}
      </div>
    </div>
  );
}

export function HandleForm({
  initial,
  label,
  onSubmit,
  autoFocus,
  network = 'farcaster',
}: {
  initial?: string;
  label: string;
  onSubmit: (h: string) => void;
  autoFocus?: boolean;
  network?: Network;
}) {
  const [v, setV] = useState(initial ?? '');
  const [focused, setFocused] = useState(false);
  const [picked, setPicked] = useState(0);
  const { accounts } = useWrite();
  const me = accounts[network] ?? accounts.farcaster;
  const query = v.trim().replace(/^@/, '');
  // A typed fid (also "!123" or "fid:123", as Quilcast writes them) is used as is, never swapped for a suggestion
  const fidQuery = /^(?:!|fid:)?\d+$/i.test(query) ? query.replace(/^(?:!|fid:)/i, '') : null;
  // Same suggestions as the composer: people you follow, people in your feeds, exact names
  const named = useMentionSuggestions(focused && query && !fidQuery ? query : null, network, me?.fid);
  // Plus a search across both networks (by @username prefix, and display name for accounts made on Hypersnap)
  const [found, setFound] = useState<{ fid: number; username?: string; display?: string; pfp?: string }[]>([]);
  useEffect(() => {
    setFound([]);
    if (!focused || fidQuery || query.length < 2) return;
    let live = true;
    const t = setTimeout(() => searchAccounts(query).then((n) => live && setFound(n), () => {}), 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [focused, query, fidQuery]);
  // Your follows and the accounts in your tabs first, then search results, 8 at most
  const suggestions: { username: string; fid: number; display?: string; pfp?: string; native?: boolean }[] = [
    ...named,
    ...found.filter((n) => !named.some((s) => s.fid === n.fid)).map((n) => (n.username ? { ...n, username: n.username } : { ...n, username: String(n.fid), native: true })),
  ].slice(0, 8);
  const showList = focused && suggestions.length > 0; // an exact match just shows up first
  useEffect(() => setPicked(0), [query]);
  const submit = (h: string) => {
    onSubmit(h.trim().replace(/^@/, ''));
  };
  return (
    <form
      className="inline-form handle-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (fidQuery) submit(fidQuery);
        else if (showList) submit(suggestions[picked].username);
        else if (query) submit(query);
      }}
    >
      <input
        value={v}
        onChange={(e) => setV(e.target.value)}
        onFocus={(e) => {
          setFocused(true);
          // Give the suggestions room below the box, above any on-screen keyboard (wait for it to open)
          const el = e.currentTarget;
          setTimeout(() => {
            const box = el.closest('.nf-what'); // in the New feed dialog: only scroll if it's out of view
            if (box) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            else (el.closest('.field') ?? el).scrollIntoView({ behavior: 'smooth', block: 'start' }); // keep the label in view
          }, 300);
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (!showList) return;
          if (e.key === 'ArrowDown') return e.preventDefault(), setPicked((picked + 1) % suggestions.length);
          if (e.key === 'ArrowUp') return e.preventDefault(), setPicked((picked - 1 + suggestions.length) % suggestions.length);
          if (e.key === 'Escape') return e.preventDefault(), setFocused(false); // just close the list, not the dialog around it
        }}
        placeholder={t('@handle or fid')}
        aria-label={t('Handle')}
        autoFocus={autoFocus && canAutoFocus}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
      <button className="btn">{label}</button>
      {showList && (
        <ul className="mention-list handle-suggestions" role="listbox" aria-label={t('Suggestions')}>
          {suggestions.map((s, i) => (
            <li key={s.username}>
              <button
                type="button"
                role="option"
                aria-selected={i === picked}
                className={i === picked ? 'on' : ''}
                // Picked on press, like the composer's mention list: iPhone Safari takes focus off the box
                // before a click lands, which closed this list and dropped the tap (pointerdown didn't stop it)
                onMouseDown={(e) => {
                  e.preventDefault(); // keep focus (and the phone keyboard) on the box
                  setV('');
                  submit(s.username);
                }}
              >
                {s.pfp ? <img src={s.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="mention-dot">🐈</span>}
                {s.native ? (
                  <>
                    <b>{s.display || `fid ${s.fid}`}</b>
                    <span>{t('Hypersnap account · fid {fid}', { fid: s.fid })}</span>
                  </>
                ) : (
                  <>
                    <b>@{s.username}</b>
                    {s.display && <span>{s.display}</span>}
                  </>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

// A tab's ⚙: move it to another of your boards, or start a new board with it
function MoveToBoard({ boards, current, onMove, onNew }: { boards: { id: string; name: string; emoji: string }[]; current?: string; onMove: (to: string) => void; onNew: (name: string) => void }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const list = boards.length ? boards : [{ id: '', name: t('Main'), emoji: '🏠' }];
  return (
    <div className="field move-board">
      <label>{t('🗂️ Move to board')}</label>
      <div className="chips">
        {list.map((b) =>
          b.id === (current ?? '') || (!boards.length && !b.id) ? (
            <span key={b.id || 'main'} className="chip on" aria-current="true">
              {b.emoji} {b.name}
            </span>
          ) : (
            <button key={b.id} className="chip" onClick={() => onMove(b.id)}>
              {b.emoji} {b.name}
            </button>
          ),
        )}
        {boards.length < MAX_BOARDS && !naming && (
          <button className="chip chip-add" onClick={() => setNaming(true)}>
            {t('＋ New board')}
          </button>
        )}
      </div>
      {naming && (
        <form
          className="board-name-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) onNew(name.trim());
          }}
        >
          <input autoFocus value={name} maxLength={40} placeholder={t('Board name, like Art')} onChange={(e) => setName(e.target.value)} aria-label={t('Board name')} />
          <button className="btn small" disabled={!name.trim()}>
            {t('Move')}
          </button>
        </form>
      )}
    </div>
  );
}

// Accounts made on Hypersnap have no @username: show their display name (or fid) without the @
const memberLabel = (m: { fid: number; username?: string }) => (m.fid >= 2 ** 32 ? m.username ?? `fid ${m.fid}` : `@${m.username ?? m.fid}`);

export function MemberEditor({ source, col, onChange }: { source: Source; col: Column; onChange: (p: Partial<Column>) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const members = col.members ?? [];
  const add = async (handle: string) => {
    setError('');
    setBusy(true);
    try {
      const fid = await resolveHandle(graphNetwork(source), handle).catch((e) => (source === 'combined' ? resolveHandle('hypersnap', handle) : Promise.reject(e)));
      if (!members.some((m) => m.fid === fid)) {
        const p = await getProfile(graphNetwork(source, fid), fid);
        onChange({ members: [...members, { fid, username: p.username ?? p.display ?? handle }] });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if ((col.live && !col.live.token) || col.remote) {
    return (
      <div className="field">
        <label>{t('Accounts in this feed')}</label>
        <p className="hint">{t("Kept in sync with the curator's list, so new accounts show up on their own.")}</p>
        <div className="chips member-chips">
          {members.map((m) => (
            <span key={m.fid} className="chip" title={memberLabel(m)}>
              <span className="chip-name">{memberLabel(m)}</span>
            </span>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="field">
      <label>{t('Accounts in this feed')}</label>
      <HandleForm label={busy ? t('Adding…') : t('Add')} onSubmit={add} key={members.length} autoFocus={!members.length} network={graphNetwork(source)} />
      {error && <div className="error">{error}</div>}
      <div className="chips member-chips">
        {members.map((m) => (
          <span key={m.fid} className="chip" title={memberLabel(m)}>
            <span className="chip-name">{memberLabel(m)}</span>
            <button aria-label={t('Remove {name}', { name: String(m.username) })} onClick={() => onChange({ members: members.filter((x) => x.fid !== m.fid) })}>
              ×
            </button>
          </span>
        ))}
        {!members.length && <span className="hint">{t('No accounts yet.')}</span>}
      </div>
    </div>
  );
}

interface Props {
  col: Column;
  index: number;
  count: number;
  justAdded: boolean; // newly created: bring it into view
  onChange: (patch: Partial<Column>) => void;
  onRemove: () => void;
  onMove: (dir: -1 | 1) => void;
  muted: Set<string>;
  onMute: (fid: number, username?: string) => void;
  preview?: boolean; // inside the New feed dialog: just the casts, nothing to edit
  boards?: { id: string; name: string; emoji: string }[]; // your boards (none yet: just this one)
  boardId?: string; // the board this tab is on
  onMoveTo?: (board: string) => void; // move it to another board
  onMoveToNew?: (name: string) => void; // start a new board with it
}

// What each kind of feed shows (the New feed dialog explains it with this)
export function about(col: Column): string {
  switch (col.kind) {
    case 'all':
      return t('Every new cast, live, as it lands. Starts with the last 30 minutes.');
    case 'following':
      return t('Casts from accounts you follow. Pick another account to see its follows instead.');
    case 'notifications':
      return t('Replies, likes, recasts, quotes, mentions and new followers on your casts.');
    case 'favorites':
      return t("Casts from the 37 accounts you've liked most in the past 4 weeks. It keeps up as your likes change.");
    case 'cats':
      return t('Casts that mention cats in words or emoji, or have a cat in a photo, plus everything in /cats and /catwalk. New ones show up live.');
    case 'list':
      if (col.only?.length && !plusWords(col.only).length)
        return t("Casts from accounts you pick, except ones that mention {words}. You can share it as a link once it's on your board.", { words: minusWords(col.only).join(', ') });
      return col.only?.length ? t("Casts from accounts you pick, only when they mention {words}. You can share it as a link once it's on your board.", { words: describeWords(col.only) }) : t("Casts from accounts you pick. You can share it as a link once it's on your board.");
    case 'channel':
      return t('Everything posted in /{id}.', { id: col.channel?.id ?? '…' });
    case 'strays':
      return t("Accounts you don't follow yet, mostly ones the accounts you follow have liked lately. Never one already in your tabs, or the handful of accounts that fill every feed. New faces each day, or tap 🧶 to shuffle.");
    case 'links':
      return t("Links being shared, from Linkcast: The last 24 hours' top links first, then new ones from Linkcast's trusted sharers as they come in.");
    case 'keywords':
      if (col.words?.length && !plusWords(col.words).length) return t("Everything as it's posted, except casts that mention {words}.", { words: minusWords(col.words).join(', ') });
      return col.words?.length
        ? t("Casts that mention {words}. New ones show up as they're posted.", { words: describeWords(col.words ?? []) })
        : t("Casts with words or hashtags you pick. New ones show up as they're posted.");
  }
}

// "Paw-picked by" for feeds from someone else's share link. The name shown is the one the network
// has for that fid (a link's own name could be made up, and the Tip button pays that fid).
// The curator's name, tappable like every other name (hover card, then their profile)
// "@username", or for an account made on Hypersnap (no username) its display name
export const curatorLabel = (p: { username?: string; display?: string } | undefined, by: { fid: number; username?: string }) =>
  p?.username ? `@${p.username}` : by.username ? `@${by.username}` : p?.display || `fid ${by.fid}`;

const CuratorName = ({ by }: { by: NonNullable<Column['by']> }) => {
  const p = useProfile(by.network, by.fid);
  return (
    <ProfileHover network={by.network} fid={by.fid}>
      <span className="credit-name">{curatorLabel(p, by)}</span>
    </ProfileHover>
  );
};

// A fork: the list it came from, one level (like a forked repo's "forked from"); tap opens that list
function ForkedFrom({ col, first }: { col: Column; first?: boolean }) {
  return col.forkedFrom ? <ForkedFromLine f={col.forkedFrom} first={first} /> : null;
}
function ForkedFromLine({ f, first }: { f: NonNullable<Column['forkedFrom']>; first?: boolean }) {
  const p = useProfile(f.by.network, f.by.fid);
  const href = f.id ? `https://tabbycats.party/f/${f.id}` : f.url;
  const name = <b>{curatorLabel(p, f.by)}</b>;
  return (
    <span className="credit-kind">
      {first ? '' : '· '}
      {href ? (
        <a className="forked-from" href={href} target="_blank" rel="noreferrer noopener" title={t('The list this one was forked from')}>
          {withName(t('🍴 from {name}'), name)}
        </a>
      ) : (
        withName(t('🍴 from {name}'), name)
      )}
    </span>
  );
}

// After a few days with someone's list, once: "Enjoying @x's picks?" with a Treat. Then the usual credit line.
const ASK_AFTER = 3 * 86400_000;
function Credit({ by, col, onChange }: { by: NonNullable<Column['by']>; col: Column; onChange: (patch: Partial<Column>) => void }) {
  const p = useProfile(by.network, by.fid);
  const name = p?.username; // never the name saved from the link
  const label = curatorLabel(p, { fid: by.fid }); // (the network's name for that fid)
  const { accounts } = useWrite();
  const mine = Object.values(accounts).some((a) => a?.fid === by.fid);
  useEffect(() => {
    if (!col.addedAt) onChange({ addedAt: Date.now() }); // tabs added before this was kept: start counting now
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [col.addedAt]);
  // Your own synced list: the same line, so you can see at a glance that it's signed and that your edits reach everyone
  if (mine && col.live?.token)
    return (
      <div className="col-credit">
        <span>{t('🐾 Yours')}</span>
        <Signed id={col.live.id} by={by} label={label} />
        <span className="credit-kind" title={t('Synced: Your changes reach everyone who added it')}>
          {t('· 🔄 Synced')}
        </span>
        <Reach id={col.live.id} />
        <ForkedFrom col={col} />
      </div>
    );
  const ask = !mine && !col.curatorAsked && !!col.addedAt && Date.now() - col.addedAt > ASK_AFTER;
  const done = () => onChange({ curatorAsked: true });
  if (ask)
    return (
      <div className="col-credit curator-ask">
        <span className="curator-ask-text">
          {withName(
            t("🐾 Enjoying {name}'s picks? A treat says thanks."),
            <ProfileHover network={by.network} fid={by.fid}>
              <span className="credit-name">{label}</span>
            </ProfileHover>,
          )}
        </span>
        <span className="curator-ask-actions">
          <TipButton className="btn small" fid={by.fid} label={t('🐟 Treat them')} onOpen={done} />
          <button className="link" onClick={done}>
            {t('Not now')}
          </button>
        </span>
      </div>
    );
  return (
    <div className="col-credit">
      <span>{t('🐾 Paw-picked by')}</span>
      <ProfileHover network={by.network} fid={by.fid}>
        <span className="credit-name">{label}</span>
      </ProfileHover>
      <Signed id={col.live?.id} remote={col.remote} by={by} label={label} />
      {/* Synced or a copy, at a glance */}
      {(col.live && !col.live.token) || col.remote ? (
        <span className="credit-kind" title={t("Synced: The curator's changes show up here on their own")}>
          {t('· 🔄 Synced')}
        </span>
      ) : col.from ? (
        <span className="credit-kind" title={t("Your own copy: The curator's later changes don't reach it")}>
          {t('· Your copy')}
        </span>
      ) : null}
      <ForkedFrom col={col} />
      <TipButton className="credit-tip" fid={by.fid} />
    </div>
  );
}

// ✓ next to the curator when the list carries their signature (its proof, checked on our side and
// checkable by anyone: see "Portable lists" in the README), with the network whose key signed it
// (a list from another app's link is checked by TabbyCats' server the same way, against the list as that app publishes it)
// Your synced list's reach: how many times it was added from its link, and which other apps load it
function Reach({ id }: { id: string }) {
  const [r, setR] = useState<{ adds: number; apps: string[] } | null>(null);
  useEffect(() => {
    let live = true;
    fetch(`/api/lists/reach?id=${id}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((d) => live && d && setR(d))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id]);
  if (!r || (!r.adds && !r.apps.length)) return null;
  const apps = r.apps.slice(0, 3).join(', ');
  return (
    <span className="credit-kind" title={r.apps.length ? t('Also loaded by {apps}', { apps: r.apps.join(', ') }) : undefined}>
      {r.adds ? (r.adds === 1 ? t('· ➕ Added once') : t('· ➕ Added {n} times', { n: r.adds })) : null}
      {r.apps.length ? ` ${t('· 📡 in {apps}', { apps })}` : null}
    </span>
  );
}

function Signed({ id, remote, by, label }: { id?: string; remote?: string; by: NonNullable<Column['by']>; label: string }) {
  const [keyOn, setKeyOn] = useState<'farcaster' | 'hypersnap' | 'yes' | null>(null);
  useEffect(() => {
    if (!id && !remote) return setKeyOn(null);
    let live = true;
    const pick = (on: unknown) => (on === 'farcaster' || on === 'hypersnap' ? on : 'yes');
    const look = () =>
      (id ? fetch(`/f/${id}.json`, { cache: 'no-cache' }) : fetch(`/api/lists/import?url=${encodeURIComponent(remote!)}`, { cache: 'no-cache' }))
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!live || !d) return;
          if (id) setKeyOn(d.verified && d.proof?.fid === by.fid ? pick(d.proof.keyOn) : null);
          else setKeyOn(d.verified && d.curator?.fid === by.fid ? pick(d.keyOn) : null);
        })
        .catch(() => {});
    look();
    const t = setInterval(look, 5 * 60_000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [id, remote, by.fid]);
  if (!keyOn) return null;
  const who = label;
  const net = keyOn === 'farcaster' ? 'Farcaster' : keyOn === 'hypersnap' ? 'Hypersnap' : '';
  return (
    <a className="credit-signed" href={`/verify?list=${encodeURIComponent(id ? `https://tabbycats.party/f/${id}` : remote!)}`} target="_blank" rel="noreferrer" title={net ? t("Signed with {who}'s {net} key. Tap to check it yourself.", { who, net }) : t("Signed with {who}'s key. Tap to check it yourself.", { who })}>
      ✓{net && <span aria-hidden="true">{keyOn === 'farcaster' ? ' ⛩️' : ' 🫰'}</span>}
    </a>
  );
}

const NET_ICON = { farcaster: '⛩️', hypersnap: '🫰' } as const;

// A translated sentence with a name (or link) in it: the {name} blank is filled with an element, so each
// language puts the name where its word order wants it
const withName = (sentence: string, name: ReactNode): ReactNode => {
  const [before, after = ''] = sentence.split('{name}');
  return (
    <>
      {before}
      {name}
      {after}
    </>
  );
};

// "🔗 Synced link copied" and friends, each as a whole sentence
const sharedNote = (kind: 'channel' | 'live' | 'copy', how: 'copied' | 'shared') =>
  kind === 'channel'
    ? how === 'copied' ? t('🔗 Channel link copied') : t('🔗 Channel link shared')
    : kind === 'live'
      ? how === 'copied' ? t('🔗 Synced link copied') : t('🔗 Synced link shared')
      : how === 'copied' ? t('🔗 Link copied') : t('🔗 Link shared');

// The Linkcast tab's first bar credits Linkcast's own account (fid 3356783), with a Treat for them
const LINKCAST_FID = 3356783;
function LinkcastCredit() {
  return (
    <>
      {locale === 'en' ? <>{' '}by{' '}</> : ' · '}
      <ProfileHover network="farcaster" fid={LINKCAST_FID}>
        <span className="credit-name">@linkcast</span>
      </ProfileHover>
      <TipButton className="credit-tip" fid={LINKCAST_FID} />
    </>
  );
}

// On a quiet tab, say it's live and when the last new cast came in, so quiet never looks broken.
// Only after 3 quiet minutes; refreshes itself every 30 seconds.
function QuietLine({ newest }: { newest: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const m = Math.floor((now - newest) / 60_000);
  if (m < 3) return null;
  const ago = m < 60 ? span(m, 'm') : m < 48 * 60 ? span(Math.floor(m / 60), 'h') : span(Math.floor(m / 1440), 'd');
  return (
    <div className="quiet-line" role="status">
      <span className="live-dot" /> {t('Live · last new cast {ago} ago', { ago })}
    </div>
  );
}

export function ColumnView({ col, index, count, justAdded, onChange, onRemove, onMove, muted, onMute, preview, boards, boardId, onMoveTo, onMoveToNew }: Props) {
  const source = col.source;
  const onMuteRef = useRef(onMute);
  onMuteRef.current = onMute;
  const stableOnMute = useCallback((fid: number, username?: string) => onMuteRef.current(fid, username), []);
  // Notifications subscribes to the firehose itself; skip a second subscription here
  const fh = useCombinedFirehose(col.kind !== 'notifications');
  const fhCastsRef = useRef(fh.casts);
  fhCastsRef.current = fh.casts;
  const { accounts, signIn } = useWrite();
  const account = source === 'hypersnap' ? accounts.hypersnap ?? accounts.farcaster : accounts.farcaster ?? accounts.hypersnap;
  // A Following feed with no handle shows the signed-in user's follows.
  const autoFollow = (col.kind === 'following' || col.kind === 'favorites' || col.kind === 'notifications') && !col.handle && account;
  const effective = useMemo(
    () => (autoFollow ? { ...col, handle: String(account.fid) } : col),
    [col, autoFollow, account?.fid],
  );
  // Strays: why today's pick failed or came back empty, if it did
  const [strayError, setStrayError] = useState<string>();
  const colFids = useColumnFids(source, effective);
  const fids = col.kind === 'strays' && strayError && !col.strays?.fids.length ? { loading: false, error: strayError } : colFids;
  const history = useHistory(source, col.kind === 'all' || col.kind === 'channel' || col.kind === 'notifications' || col.kind === 'cats' || col.kind === 'keywords' || col.kind === 'links' ? undefined : fids.fids);
  const channelHistory = useChannelHistory(col.kind === 'channel' && col.channel?.url ? [col.channel.url] : col.kind === 'cats' ? CAT_CHANNELS : undefined, col.kind === 'cats' ? 40 : 60);
  const [editing, setEditing] = useState(false);
  // Strays: pick today's accounts (once the live feed has a moment to show who dominates it)
  const [shuffling, setShuffling] = useState(false);
  const shuffleStrays = async () => {
    if (shuffling) return;
    setShuffling(true);
    setStrayError(undefined);
    try {
      const net = graphNetwork(source, account?.fid);
      const fallback: Network | undefined = source === 'combined' && net === 'farcaster' ? 'hypersnap' : undefined;
      const fids = await pickStrays({
        network: net,
        fallback,
        me: account?.fid,
        activeAuthors: fhCastsRef.current.map((c) => c.fid),
      });
      if (!fids.length) {
        setStrayError(t("Couldn't round up any strays right now. Tap 🧶 to try again."));
        return;
      }
      onChange({ strays: { day: today(), fids } });
    } catch (e) {
      setStrayError(`${(e as Error)?.message || e} ${t('Tap 🧶 to try again.')}`);
    } finally {
      setShuffling(false);
    }
  };
  useEffect(() => {
    if (col.kind !== 'strays' || (col.strays?.day === today() && col.strays.fids.length > 0)) return;
    const t = setTimeout(shuffleStrays, 2500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [col.kind, col.strays?.day, col.strays?.fids.length, account?.fid]);
  // Custom and keyword tabs with something in them can be shared (from settings, or the header button)
  // Channel tabs share as tabbycats.party/ch/<id>: the channel itself, no saved copy needed
  const channelShare = col.kind === 'channel' && !!col.channel?.id && /^[a-z0-9][a-z0-9-]{0,31}$/.test(col.channel.id);
  const shareable = (col.kind === 'list' && (col.members ?? []).length > 0) || (col.kind === 'keywords' && (col.words ?? []).length > 0) || channelShare;
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    // New feeds land at the end of the board, often off-screen (always on phones)
    if (justAdded) section.current?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // New casts wait behind a "new casts" button instead of pushing the column around.
  const [cutoff, setCutoff] = useState(() => Date.now());
  const body = useRef<HTMLDivElement>(null);
  // Scrolled a couple of screens down: offer a quick way back up (the tab's name does it too)
  const [far, setFar] = useState(false);
  const toTop = () => body.current?.scrollTo({ top: 0, behavior: 'smooth' });
  const [limit, setLimit] = useState(PAGE);
  const [shared, setShared] = useState<'' | 'making' | 'copied'>('');
  const [shareError, setShareError] = useState('');
  // How this tab is shared, remembered on the tab as soon as it's picked (not only once a link is made)
  // Synced by default: a curated list keeps growing, and everyone who added it should get the new picks
  const [sharedAs, setSharedAs] = useState<{ mode: 'copy' | 'live'; how: 'copied' | 'shared' }>({ mode: 'live', how: 'copied' });
  // Shares carry who made the feed: the original creator if it came from someone else, otherwise you
  const myNet: Network = account && account === accounts.farcaster ? 'farcaster' : 'hypersnap';
  const shareTimer = useRef<ReturnType<typeof setTimeout>>();
  const following = (!!col.live && !col.live.token) || !!col.remote; // synced with a curator (ours, or a list from another app's link)
  // Only a list you follow is someone else's. A fork or copy is yours: you curate and sign it, and whose it was
  // is kept as forkedFrom (in its data, not shown)
  const signedFidSet = [accounts.farcaster?.fid, accounts.hypersnap?.fid];
  const someoneElses = !following && !!col.by && (!!accounts.farcaster || !!accounts.hypersnap) && !signedFidSet.includes(col.by.fid);
  useEffect(() => {
    if (someoneElses) onChange({ by: undefined, forkedFrom: col.forkedFrom ?? { by: col.by!, ...(col.from ? { id: col.from } : {}), ...(col.rev ? { rev: col.rev } : {}) } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [someoneElses]);
  const credited: Column = following || (col.by && !someoneElses) || !account ? col : { ...col, by: { network: myNet, fid: account.fid, username: account.username } };
  const curating = !!col.live?.token;
  // The account that signs your synced list's versions: its curator, signed in here (every version followers get is signed)
  const curatorAccount = credited.by ? [accounts.farcaster, accounts.hypersnap].find((a) => a?.fid === credited.by!.fid) : undefined;

  // An old copy of a synced list you curate (from before your own list showed as yours on every device):
  // ask once whether to share your original (this tab turns back into it, with its latest contents, and
  // nothing of this copy is sent over it) or to make this copy its own new list. Returns the original's
  // link, or null to make a new one.
  const ownOriginal = async (): Promise<string | null> => {
    if (!col.from || col.remote) return null;
    const feed = await fetchLiveFeed(col.from);
    if (!feed?.live || !feed.by) return null;
    const me = [accounts.farcaster, accounts.hypersnap].find((a) => a?.fid === feed.by!.fid);
    if (!me) return null; // someone else's list: sharing this copy makes your own (a fork)
    if (!confirm(t('This tab is an old copy of your list "{name}". OK: Share your original list (this tab becomes it again, with its latest accounts). Cancel: Make this copy its own new list.', { name: feed.name }))) return null;
    const token = await claimEdit(col.from, me);
    if (!token) throw new Error(t("Couldn't confirm it's your list just now. Try again in a moment."));
    const known = new Map((col.members ?? []).map((m) => [m.fid, m]));
    const members = feed.words ? undefined : await Promise.all(feed.fids.map(async (fid) => (known.get(fid)?.username ? known.get(fid)! : await getProfile(graphNetwork(source, fid), fid).then((p) => ({ fid, username: p.username ?? p.display }), () => ({ fid })))));
    onChange({
      live: { id: col.from, token },
      shareMode: 'live',
      name: feed.name,
      emoji: feed.emoji,
      icon: undefined,
      source: feed.source,
      description: feed.description,
      ...(feed.words ? { words: feed.words } : { members, only: feed.only?.length ? feed.only : undefined }),
      ...(feed.revision ? { rev: feed.revision } : {}),
    });
    return `${location.origin}/f/${col.from}`;
  };
  // Make the share link (their own copy, or synced, per the setting) and copy it, or open the share
  // sheet on phones. Used by the header's share button and by Share in settings.
  // Sharing always shares the list itself (synced): whoever adds it chooses to follow it or fork it
  const share = async (mode: 'copy' | 'live' = 'live') => {
    // A synced list of your own is signed by you, so it needs you signed in
    if (mode === 'live' && !following && !channelShare && !col.live && !account) return signIn(undefined, 'personal');
    setShared('making');
    setShareError('');
    // The languages you read with travel with what you share: picked for every tab, they become this tab's own here
    // (so the list keeps the view you shared, and changing your every-tab pick later doesn't republish it)
    const everyTab = everyTabLangs();
    if (!channelShare && !col.remote && !following && !col.langs?.length && everyTab.length) onChange({ langs: [...everyTab] });
    const withLangs: Column = !channelShare && !col.remote && !following && !col.langs?.length && everyTab.length ? { ...credited, langs: [...everyTab] } : credited;
    let url: string;
    try {
      if (channelShare) url = channelLink(col.channel!.id);
      else if (col.remote) url = col.remote; // another app's list: share its own link
      else if (following || mode === 'live') {
        const original = !col.live && !col.forked ? await ownOriginal() : null;
        if (original) url = original;
        else {
          const r = await liveShareLink(withLangs);
          // A copy that becomes a list of its own here is a fork from now on (no asking again)
          if (!col.live) onChange({ live: r.live, ...(col.from ? { forked: true } : {}) });
          url = r.url;
        }
      } else url = await shareLink(withLangs);
    } catch (e) {
      setShared('');
      setShareError((e as Error).message);
      setEditing(true); // the error shows in settings
      return;
    }
    // Your own list: prove it's yours, so other apps can find it under your account
    // (a synced list shows on your profile unless you turned that off; a copy never does)
    if (!channelShare && !col.remote && account && credited.by?.fid === account.fid) void claimShared(url, account, (following || mode === 'live') && col.listed !== false);
    try {
      const live = following || mode === 'live';
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        setShared('');
        await navigator.share({ title: col.name, url });
        setSharedAs({ mode: live ? 'live' : 'copy', how: 'shared' });
      } else {
        await navigator.clipboard.writeText(url);
        setSharedAs({ mode: live ? 'live' : 'copy', how: 'copied' });
      }
      // Say what they shared (synced or a copy), with a way to switch right there
      setShared('copied');
      clearTimeout(shareTimer.current);
      shareTimer.current = setTimeout(() => setShared(''), 6000);
    } catch {
      setShared(''); /* share sheet dismissed or clipboard blocked */
    }
  };
  // Your own synced list, followed on this device (made on another one): signed in as its curator, it's yours to edit here too
  // (a list added while signed in as its maker doesn't store who made it, so ask the server)
  const lockedLive = col.live && !col.live.token && !col.remote ? col.live.id : '';
  const signedFids = [accounts.farcaster?.fid, accounts.hypersnap?.fid].join();
  useEffect(() => {
    if (!lockedLive || !signedFids.replace(',', '')) return;
    let gone = false;
    (async () => {
      const by = col.by ?? (await fetchLiveFeed(lockedLive))?.by;
      const me = by && [accounts.farcaster, accounts.hypersnap].find((a) => a?.fid === by.fid);
      if (!me || gone) return;
      const token = await claimEdit(lockedLive, me);
      if (token && !gone) onChange({ live: { id: lockedLive, token }, shareMode: 'live' });
    })();
    return () => {
      gone = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lockedLive, signedFids]);
  // Synced lists from before "show on my profile" was on by default: list them once (unless turned off)
  useEffect(() => {
    if (curating && col.live && col.listed === undefined && account && credited.by?.fid === account.fid) void claimShared(`https://tabbycats.party/f/${col.live.id}`, account, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curating, account?.fid]);
  // Curator: your edits go to everyone following when you tap Done, signed by you. Not signed in here, they wait
  // on this device (marked pending) and go out, signed, as soon as you sign in.
  const keyOf = (c: Column) => JSON.stringify([c.name, c.emoji, c.description, c.source, (c.members ?? []).map((m) => m.fid), c.words ?? [], c.only ?? [], !!c.hideReplies, (c.hideVia ?? []).map((a) => a.fid), c.langs ?? []]);
  const liveKey = curating ? keyOf(col) : '';
  const publishedKey = useRef(col.pending ? '' : liveKey); // what followers have (as far as this device knows)
  // The accounts (or words) this device last synced: a save sends only what changed here since, applied on top
  // of the latest saved version, so another of your devices' older copy never undoes what you changed elsewhere
  const base = useRef({ fids: (col.members ?? []).map((m) => m.fid), words: col.words ?? [] });
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const [notPublished, setNotPublished] = useState(false); // tapped Done signed out: say so before closing
  const publishing = useRef(false);
  const publish = async () => {
    if (!curating || !col.live || publishing.current || (liveKey === publishedKey.current && !col.pending)) return;
    if (!curatorAccount) return void (col.pending || onChange({ pending: true }));
    publishing.current = true;
    let send = credited;
    const latest = await fetchLiveFeed(col.live.id);
    if (latest) {
      const merge = <T,>(theirs: T[], mine: T[], was: T[]) => {
        const added = mine.filter((x) => !was.includes(x));
        const removed = new Set(was.filter((x) => !mine.includes(x)));
        return [...theirs.filter((x) => !removed.has(x)), ...added.filter((x) => !theirs.includes(x))];
      };
      if (col.kind === 'list' && !latest.words) {
        const fids = merge(latest.fids, (col.members ?? []).map((m) => m.fid), base.current.fids);
        const known = new Map((col.members ?? []).map((m) => [m.fid, m]));
        const members = await Promise.all(fids.map(async (fid) => known.get(fid) ?? (await getProfile(graphNetwork(source, fid), fid).then((p) => ({ fid, username: p.username ?? p.display }), () => ({ fid })))));
        send = { ...credited, members };
      } else if (col.kind === 'keywords' && latest.words) send = { ...credited, words: merge(latest.words, col.words ?? [], base.current.words) };
    }
    const ok = (await syncLiveFeed(send)) || (await new Promise((r) => setTimeout(r, 3000)).then(() => syncLiveFeed(send)));
    publishing.current = false;
    if (!ok) return;
    publishedKey.current = keyOf(send);
    base.current = { fids: (send.members ?? []).map((m) => m.fid), words: send.words ?? [] };
    const merged = keyOf(send) !== keyOf(credited) ? { members: send.members, words: send.words } : {};
    if (col.pending || Object.keys(merged).length) onChange({ pending: undefined, ...merged });
    void claimShared(`https://tabbycats.party/f/${col.live.id}`, curatorAccount, col.listed !== false);
  };
  const publishRef = useRef(publish);
  publishRef.current = publish;
  // Done (settings closed), signing in, or leaving the page: publish what's changed
  useEffect(() => {
    if (!editing) void publishRef.current();
  }, [editing, curatorAccount?.fid]);
  useEffect(() => {
    const onHide = () => document.visibilityState === 'hidden' && void publishRef.current();
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  // Follower: pick up the curator's latest list now and every 10 minutes (compared with the column
  // as it is now, not as it was when this started)
  const current = useRef(col);
  current.current = col;
  const [unsigned, setUnsigned] = useState(false); // the curator's latest version didn't carry their signature
  useEffect(() => {
    if (!following && !curating) return;
    let alive = true;
    const pull = async () => {
      const col = current.current;
      // Your own list: another of your devices may have changed it. Taken in only while nothing here is unsaved
      if (curating && (editingRef.current || publishing.current || col.pending || keyOf(col) !== publishedKey.current)) return;
      // (your own list, signed out here: what comes in is already published, so it isn't yours to publish again)
      const apply = (patch: Partial<Column>) => {
        if (curating) {
          const next = { ...col, ...patch };
          publishedKey.current = keyOf(next);
          base.current = { fids: (next.members ?? []).map((m) => m.fid), words: next.words ?? [] };
        }
        onChange(patch);
      };
      const feed = col.remote ? await fetchListByLink(col.remote).catch(() => null) : await fetchLiveFeed(col.live!.id);
      if (!alive || !feed) return;
      // Never step back: an older revision (a stale copy somewhere) doesn't replace a newer one we already have
      if (feed.revision && col.rev && feed.revision < col.rev) return;
      // Another app's list we follow as its curator signed it: a new version only counts if that curator signed it too
      // (otherwise anyone serving the list could change what you see); keep the last signed one until then
      if (col.remote && col.signedBy) {
        const signed = feed.signedBy === col.signedBy;
        setUnsigned(!signed);
        if (!signed) return;
      }
      const signedNow = col.remote && !col.signedBy && feed.signedBy ? { signedBy: feed.signedBy } : {};
      const rev = feed.revision ? { rev: feed.revision } : {};
      // The curator's view settings, except any you've changed yourself (those stay yours)
      const view: Partial<Column> = {
        ...(col.own?.hideReplies ? {} : { hideReplies: feed.view?.hideReplies || undefined }),
        ...(col.own?.hideVia ? {} : { hideVia: feed.view?.hideVia }),
        ...(col.own?.langs ? {} : { langs: feed.view?.langs }),
      };
      const sameView =
        (col.own?.hideReplies || !!col.hideReplies === !!feed.view?.hideReplies) &&
        (col.own?.hideVia || (col.hideVia ?? []).map((a) => a.fid).join() === (feed.view?.hideVia ?? []).map((a) => a.fid).join()) &&
        (col.own?.langs || (col.langs ?? []).join() === (feed.view?.langs ?? []).join());
      // A synced copy mirrors the curator's list exactly: name, icon and network too
      // …and another app's list credits its curator as that list names them (tabs that lost it get it back here)
      const curator = col.remote && feed.by && feed.by.fid !== (accounts[feed.by.network]?.fid ?? -1) ? { by: feed.by } : {};
      const looks = { name: feed.name, emoji: feed.emoji, icon: undefined, source: feed.source, forkedFrom: feed.forkedFrom, ...curator, ...rev };
      const sameLooks = feed.name === col.name && feed.emoji === col.emoji && !col.icon && feed.source === col.source && (!feed.revision || feed.revision === col.rev) && JSON.stringify(feed.forkedFrom ?? null) === JSON.stringify(col.forkedFrom ?? null) && (!curator.by || (col.by?.fid === curator.by.fid && col.by?.network === curator.by.network));
      if (feed.words) {
        if (feed.words.join('\n') !== (col.words ?? []).join('\n') || feed.description !== col.description || !sameLooks || !sameView || 'signedBy' in signedNow) apply({ words: feed.words, description: feed.description, ...looks, ...view, ...signedNow });
        return;
      }
      const known = new Map((col.members ?? []).map((m) => [m.fid, m]));
      const same = feed.fids.length === known.size && feed.fids.every((f) => known.has(f));
      const only = feed.only?.length ? feed.only : undefined;
      const sameOnly = (only ?? []).join('\n') === (col.only ?? []).join('\n');
      const unnamed = (col.members ?? []).some((m) => !m.username);
      if (same && sameOnly && !unnamed && sameLooks && sameView && feed.description === col.description && !('signedBy' in signedNow)) return;
      if (same && !unnamed) return void apply({ only, description: feed.description, ...looks, ...view, ...signedNow });
      const members = await Promise.all(
        // (a native Hypersnap account has no username: its display name stands in)
        feed.fids.map(async (fid) => (known.get(fid)?.username ? known.get(fid)! : await getProfile(graphNetwork(source, fid), fid).then((p) => ({ fid, username: p.username ?? p.display }), () => ({ fid })))),
      );
      if (alive) apply({ members, only, description: feed.description, ...looks, ...view, ...signedNow });
    };
    pull();
    // Every 2 minutes, and whenever you come back to the page (a curator's change shows up quickly)
    const timer = setInterval(pull, 2 * 60 * 1000);
    const onShow = () => document.visibilityState === 'visible' && pull();
    document.addEventListener('visibilitychange', onShow);
    return () => {
      alive = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onShow);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [following, curating, col.live?.id, col.remote]);

  const catPhotos = useCatPhotos(fh.casts, col.kind === 'cats');
  const knownStickers = useKnownStickers();
  const links = useLinks(col.kind === 'links');
  const mutedApps = useMutedApps();
  const keywordHistory = useKeywordHistory(col.kind === 'keywords' ? col.words : undefined);
  const catHistory = useCatHistory(col.kind === 'cats');
  // Pictures that cat talk replies to or quotes (drawings the photo check misses)
  const catTalk = useMemo(
    () => (col.kind === 'cats' ? [...catHistory.casts, ...fh.casts].filter(talksAboutCats) : []),
    [col.kind, catHistory.casts, fh.casts],
  );
  const catTargets = useCatTargets(catTalk, col.kind === 'cats', findCast);
  const wordsKey = (col.words ?? []).join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const matchWords = useMemo(() => keywordMatcher(col.kind === 'keywords' ? col.words ?? [] : [], true), [col.kind, wordsKey]);
  const onlyKey = (col.kind === 'list' ? col.only ?? [] : []).join('\n');
  const matchOnly = useMemo(() => (onlyKey ? keywordMatcher(onlyKey.split('\n'), true) : null), [onlyKey]);
  const prevMergedRef = useRef<Map<string, Cast>>(new Map());
  const merged = useMemo(() => {
    const prev = prevMergedRef.current;
    let list: Cast[];
    if (col.kind === 'all') list = fh.casts;
    else if (col.kind === 'links') list = links.list; // already in order: new links, then the day's top
    else if (col.kind === 'keywords')
      list = mergeByHash(
        [
          { network: 'hypersnap', casts: keywordHistory.casts },
          { network: 'farcaster', casts: fh.casts.filter(matchWords) },
        ],
        prev,
      );
    else if (col.kind === 'cats')
      list = mergeByHash(
        [
          { network: 'farcaster', casts: channelHistory.casts },
          { network: 'farcaster', casts: catHistory.casts.filter((c) => isCatCast(c, knownStickers?.images) || catHistory.photos.has(c.hash)) },
          { network: 'farcaster', casts: fh.casts.filter((c) => isCatCast(c, knownStickers?.images) || catPhotos.has(c.hash)) },
          { network: 'farcaster', casts: catTargets },
        ],
        prev,
      );
    else if (col.kind === 'channel') {
      const url = col.channel?.url;
      list = url
        ? mergeByHash(
            [
              { network: 'farcaster', casts: channelHistory.casts },
              { network: 'farcaster', casts: fh.casts.filter((c) => c.parentUrl === url) },
            ],
            prev,
          )
        : [];
    } else if (!fids.fids) list = [];
    else {
      const set = new Set(fids.fids);
      list = mergeByHash(
        [
          { network: 'farcaster', casts: history.casts },
          { network: 'farcaster', casts: fh.casts.filter((c) => set.has(c.fid)) },
        ],
        prev,
      );
    }
    const shown = list.filter(
      (c) =>
        !fh.removed.has(c.hash) &&
        !muted.has(`farcaster:${c.fid}`) &&
        !muted.has(`hypersnap:${c.fid}`) &&
        !hasMutedApp(c.embeds.map((e) => e.url)) &&
        !(col.hideReplies && c.parent) &&
        !(matchOnly && !matchOnly(c)),
    );
    const out =
      col.kind !== 'strays'
        ? shown
        : (() => {
            // Strays is a sampler: a few casts from each account, so one busy account can't fill it
            const per = new Map<number, number>();
            return shown.filter((c) => {
              const n = (per.get(c.fid) ?? 0) + 1;
              per.set(c.fid, n);
              return n <= 3;
            });
          })();
    prevMergedRef.current = new Map(out.map((c) => [c.hash, c]));
    return out;
  }, [col.kind, col.channel?.url, col.hideReplies, catPhotos, matchWords, keywordHistory.casts, catHistory, links.list, fh.casts, fh.removed, fids.fids, history.casts, channelHistory.casts, muted, mutedApps, matchOnly, knownStickers, catTargets]);
  // Remember who posts in big follow lists and lists, so the next visit loads them first
  const tracksActivity = (col.kind === 'following' || col.kind === 'list') && (fids.fids?.length ?? 0) > MAX_HISTORY_FIDS;
  useEffect(() => {
    if (tracksActivity) notePosts(merged);
  }, [tracksActivity, merged]);
  const { shown: sourced, checking } = useSourceFilter(merged, source);
  // Apps this tab hides ("via …"): a cast waits until its app is known, so hidden ones never flash in
  const hideVia = col.hideVia ?? [];
  // A client's tab keeps only casts posted from that app (same lookup, the other way round)
  const onlyVia = col.onlyVia;
  const viaVersion = useViaFor(sourced, hideVia.length > 0 || !!onlyVia || editing);
  // This tab's own languages, else the every-tab choice; Notifications always shows everything aimed at you
  const everyTab = useEveryTabLangs();
  const tabLangs = col.kind === 'notifications' ? [] : col.langs?.length ? upgradeLangs(col.langs) : everyTab;
  const langs = tabLangs.length ? new Set(tabLangs) : null;
  const live = useMemo(() => {
    const byLang = langs ? sourced.filter((c) => { const l = langOf(c.text); return !!l && langs.has(l); }) : sourced;
    if (!hideVia.length && !onlyVia) return byLang;
    const hidden = new Set(hideVia.map((a) => a.fid));
    return byLang.filter((c) => {
      const app = viaOf(c);
      if (app === undefined) return false;
      if (onlyVia) return app?.fid === onlyVia.fid;
      return !(app && hidden.has(app.fid));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourced, col.hideVia, onlyVia?.fid, viaVersion, tabLangs.join()]);
  // The apps seen in this tab (for settings), plus any already hidden
  const appsSeen = useMemo(() => {
    if (!editing) return [];
    const m = new Map<number, string>(hideVia.map((a) => [a.fid, a.name]));
    for (const c of sourced) {
      const app = viaOf(c);
      if (app?.name && !m.has(app.fid)) m.set(app.fid, app.name);
    }
    return [...m].map(([fid, name]) => ({ fid, name }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, sourced, viaVersion, col.hideVia]);

  // Keep the visible `shown` array identity stable while new casts wait behind the "↑ N new" pill
  const prevShownRef = useRef<Cast[]>([]);
  const shown = useMemo(() => {
    const settled = live.filter((c) => c.ts <= cutoff);
    const next = settled.length ? settled : live;
    const prev = prevShownRef.current;
    if (prev.length === next.length && prev.every((c, i) => c === next[i])) return prev;
    prevShownRef.current = next;
    return next;
  }, [live, cutoff]);
  const waiting = live.length - shown.length;
  // Replies gathered into conversations (trial, ?convos); Linkcast keeps its own order, and
  // Notifications its own way of showing threads
  const items: Item[] = useMemo(() => (convosOn && col.kind !== 'links' && col.kind !== 'notifications' ? gather(shown) : shown), [shown, col.kind]);
  const catchUp = () => {
    setCutoff(Math.max(Date.now(), live[0]?.ts ?? 0));
    body.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const loading = fids.loading || history.loading || channelHistory.loading || keywordHistory.loading || catHistory.loading || links.loading || ((col.kind === 'all' || col.kind === 'cats' || col.kind === 'keywords') && fh.status === 'loading');

  // Per-column "new since last visit" catch-up state: snapshotted on mount so the divider stays
  // steady while reading, while the stored watermark advances for the next visit.
  const trackCatchup = !preview && tracksSeen(col.kind);
  const [since, setSince] = useState<number>(() => (trackCatchup ? readSeen(col.id) : 0));
  const [pillCleared, setPillCleared] = useState(false);
  const catchupRef = useRef<HTMLDivElement>(null);
  const [notifUnread, setNotifUnread] = useState<{ count: number; newestTs: number }>({ count: 0, newestTs: 0 });
  const itemTs = (it: Item) => (isConvo(it) ? Math.max(it.head?.ts ?? 0, ...it.replies.map((r) => r.ts)) : it.ts);
  const feedNewestTs = useMemo(
    () => (col.kind === 'notifications' ? 0 : items.reduce((m, it) => Math.max(m, itemTs(it)), 0)),
    [items, col.kind],
  );
  const newestSeenTs = col.kind === 'notifications' ? notifUnread.newestTs : feedNewestTs;
  const unreadCount = useMemo(() => {
    if (!trackCatchup || !since) return 0;
    if (col.kind === 'notifications') return notifUnread.count;
    return items.filter((it) => itemTs(it) > since).length;
  }, [trackCatchup, since, col.kind, notifUnread.count, items]);
  const catchupIndex = useMemo(() => {
    if (!trackCatchup || !since || col.kind === 'notifications' || unreadCount === 0) return -1;
    const idx = items.findIndex((it) => itemTs(it) <= since);
    return idx > 0 ? idx : -1;
  }, [trackCatchup, since, col.kind, unreadCount, items]);

  const newestRef = useRef(0);
  newestRef.current = newestSeenTs;
  // First visit to a column: save the baseline once items load so the next visit has a catch-up line
  useEffect(() => {
    if (!trackCatchup || since > 0 || newestSeenTs <= 0) return;
    writeSeen(col.id, newestSeenTs);
  }, [trackCatchup, since, newestSeenTs, col.id]);
  // Returning visit: persist the newest seen timestamp when leaving/hiding or unmounting (without
  // clearing the divider during this visit)
  useEffect(() => {
    if (!trackCatchup) return;
    const flush = () => {
      if (newestRef.current > 0) writeSeen(col.id, newestRef.current);
    };
    const onVis = () => {
      if (document.hidden) flush();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [trackCatchup, col.id]);

  const dismissCatchup = () => {
    const next = Math.max(newestRef.current, Date.now());
    writeSeen(col.id, next);
    setSince(next);
    setPillCleared(true);
    if (col.kind === 'notifications') clearBoardUnread(boardId ?? 'main');
  };
  const clearUnreadPill = () => {
    if (waiting > 0 || (body.current?.scrollTop ?? 0) > 0) catchUp();
    dismissCatchup();
  };

  const whose = col.kind === 'following' || col.kind === 'favorites' || col.kind === 'notifications';
  let notice: ReactNode = null;
  if (preview && col.kind === 'list' && !(col.members ?? []).length) {
    notice = <div className="empty">{t('Add a few accounts and their casts will show up here.')}</div>;
  } else if (preview && col.kind === 'keywords' && !(col.words ?? []).length) {
    notice = <div className="empty">{t('Add some words and matching casts will show up here.')}</div>;
  } else if (preview && whose && !effective.handle) {
    notice = <div className="empty">{t('Pick an account, or sign in to use your own.')}</div>;
  } else if (col.kind === 'notifications' && !effective.handle) {
    notice = (
      <div className="empty">
        <p>{t('Sign in to see replies, likes and more on your casts, or pick any account to watch.')}</p>
        <HandleForm label={t('Show')} onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
      </div>
    );
  } else if (col.kind === 'notifications') {
    notice = (
      <Notifications
        source={source}
        handle={effective.handle!}
        muted={muted}
        onMute={stableOnMute}
        threads={!!col.threadReplies}
        stickers={col.stickerUses !== false}
        pinStickers={col.stickerPin !== false}
        onStickers={(on) => onChange({ stickerUses: on })}
        onPinStickers={(on) => onChange({ stickerPin: on })}
        onOwner={() => !col.packOwner && onChange({ packOwner: true })}
        boardId={boardId}
        since={since}
        catchupRef={catchupRef}
        onUnread={(c, ts) => setNotifUnread((prev) => (prev.count === c && prev.newestTs === ts ? prev : { count: c, newestTs: ts }))}
        onDismissCatchup={dismissCatchup}
      />
    );
  } else if (col.kind === 'favorites' && !effective.handle) {
    notice = (
      <div className="empty">
        <p>{t("Whose likes should this feed learn from? It shows the 37 accounts they've liked most in the past 4 weeks.")}</p>
        <HandleForm label={t('Show')} onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
      </div>
    );
  } else if (col.kind === 'following' && !effective.handle) {
    notice = (
      <div className="empty">
        <p>{t('Whose follows should this feed keep an eye on?')}</p>
        <HandleForm label={t('Show')} onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
      </div>
    );
  } else if (col.kind === 'keywords' && !(col.words ?? []).length) {
    notice = (
      <div className="empty">
        <p>{t('Which words or hashtags should this feed watch for?')}</p>
        <button className="btn" onClick={() => setEditing(true)}>
          {t('Add words')}
        </button>
      </div>
    );
  } else if (col.kind === 'list' && !(col.members ?? []).length && !editing) {
    notice = (
      <div className="empty">
        <p>{t('An empty basket. Add accounts to fill this feed.')}</p>
        <button className="btn" onClick={() => setEditing(true)}>
          {t('Add accounts')}
        </button>
      </div>
    );
  } else if (fids.error) {
    notice = <div className="empty error">{fids.error}</div>;
  } else if (col.onlyVia && fh.status === 'live' && !live.length) {
    notice = (
      <div className="empty">
        <p>{t('Live. New casts posted from {name} show up here as they land.', { name: col.onlyVia.name })}</p>
      </div>
    );
  } else if (col.kind === 'all' && fh.status === 'error') {
    notice = <div className="empty error">{t("Couldn't reach the network nodes. Circling back… If Hypersnap is down, switch nodes in About.")}</div>;
  }

  return (
    <section className={preview ? 'column column-preview' : 'column'} data-kind={col.kind} id={preview ? undefined : `col-${col.id}`} ref={section}>
      <header className="col-head">
        {!preview && (
        <button className="col-move" title={t('Move tab left')} aria-label={t('Move tab left')} disabled={index === 0} onClick={() => onMove(-1)}>
          ‹
        </button>
        )}
        {col.kind === 'channel' && col.channel?.image ? (
          <img className="col-channel-img" src={col.channel.image} alt="" referrerPolicy="no-referrer" />
        ) : col.kind === 'links' ? (
          <img className="col-channel-img" src={LINKCAST_ICON} alt="" referrerPolicy="no-referrer" />
        ) : col.icon && /^https:\/\//.test(col.icon) ? (
          <img className="col-channel-img col-person-img" src={col.icon} alt="" referrerPolicy="no-referrer" />
        ) : (
          <span className="col-emoji">{col.emoji || '📋'}</span>
        )}
        <h2 title={col.name} onClick={toTop} className="col-name">
          {shownName(col) || t('Untitled')}
        </h2>
        {/* The tab's networks as small icons (⛩️ Farcaster, 🫰 Hypersnap), so the name keeps the room */}
        <span className="net-icons" title={`${source === 'combined' ? 'Farcaster & Hypersnap' : SOURCES[source].label}: ${t(SOURCES[source].about)}`}>
          {(source === 'combined' ? (['farcaster', 'hypersnap'] as const) : [source]).map((n) => (
            <span key={n} role="img" aria-label={SOURCES[n].label}>
              {NET_ICON[n]}
            </span>
          ))}
        </span>
        {col.kind === 'all' && fh.status === 'live' && <span className="live-dot" title={t('Live')} />}
        {!preview && unreadCount > 0 && !pillCleared && (
          <button
            className="col-unread-pill"
            title={t('Mark caught up')}
            onClick={clearUnreadPill}
          >
            {unreadCount > 20 ? t('20+ new') : t('{n} new', { n: unreadCount })}
          </button>
        )}
        {!preview && (
          <>
            <div className="col-tools">
              {col.kind === 'strays' && (
                <button title={shuffling ? t('Rounding up strays…') : t('Shuffle: New strays')} aria-label={t('Shuffle strays')} disabled={shuffling} className={shuffling ? 'on' : ''} onClick={shuffleStrays}>
                  🧶
                </button>
              )}
              {shareable && (
                <button
                  title={shared === 'copied' ? undefined : t('Share this tab')} // the note below says what was shared
                  aria-label={t('Copy share link')}
                  className={shared === 'copied' ? 'on' : ''}
                  disabled={shared === 'making'}
                  onClick={() => share()}
                >
                  <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
                  </svg>
                </button>
              )}
              {shareable && shared === 'copied' && (
                <div
                  className="share-note"
                  role="status"
                  onMouseEnter={() => clearTimeout(shareTimer.current)}
                  onMouseLeave={() => (shareTimer.current = setTimeout(() => setShared(''), 2500))}
                >
                  <b>{sharedNote(channelShare ? 'channel' : sharedAs.mode, sharedAs.how)}</b>
                  {!channelShare && (
                    <span>
                      {following
                        ? t("They'll follow the curator's list, like you.")
                        : t('Everyone who adds it can follow your changes, or fork their own copy.')}
                    </span>
                  )}
                </div>
              )}
              <button title={t('Edit tab')} aria-label={t('Edit tab')} className={editing ? 'on' : ''} onClick={() => setEditing(!editing)}>
                ⚙
              </button>
            </div>
            <button className="col-move" title={t('Move tab right')} aria-label={t('Move tab right')} disabled={index === count - 1} onClick={() => onMove(1)}>
              ›
            </button>
          </>
        )}
      </header>

      {!preview && ((following ? col.by : curating ? credited.by : undefined) ? <Credit by={(following ? col.by : credited.by)!} col={col} onChange={onChange} /> : col.forkedFrom ? <div className="col-credit"><ForkedFrom col={col} first /></div> : null)}
      {col.onlyVia && !preview && (
        <div className="col-credit">
          <span>{t('📱 Casts posted from')}</span>
          <ProfileHover network={appAccount(col.onlyVia.fid) >= 2 ** 32 ? 'hypersnap' : 'farcaster'} fid={appAccount(col.onlyVia.fid)}>
            <span className="credit-name">{col.onlyVia.name}</span>
          </ProfileHover>
        </div>
      )}

      {editing && !preview && (
        <div className="col-settings">
          {col.kind === 'list' && <MemberEditor source={source} col={col} onChange={onChange} />}
          {col.kind === 'list' && !following && <OnlyWords col={col} onChange={onChange} />}
          {following ? (
            // A synced copy mirrors the curator's list: nothing to edit here until you make it your own
            <div className="field synced-lock">
              <p>
                {withName(t("🔒 Synced with {name}'s list, so it updates whenever they edit it."), col.by ? <CuratorName by={col.by} /> : t('the curator'))}
              </p>
              {unsigned && <p className="hint">{withName(t("Couldn't confirm the latest version is from {name}, so you're seeing the last one that was."), col.by ? <CuratorName by={col.by} /> : t('the curator'))}</p>}
              <button className="btn-quiet" onClick={() => confirm(t(`Fork "{name}"? It becomes your own list to edit, and stops following the curator's changes.`, { name: col.name })) && onChange({ live: undefined, remote: undefined, from: undefined, shareMode: 'live', by: undefined, ...(col.by ? { forkedFrom: { by: col.by, ...(col.live?.id ? { id: col.live.id } : {}), ...(col.remote ? { url: col.remote } : {}), ...(col.rev ? { rev: col.rev } : {}) } } : {}) })}>
                {t('🍴 Fork it to edit')}
              </button>
            </div>
          ) : (
            <>
              <div className="field">
                <label>{t('Name')}</label>
                <input value={col.name} onChange={(e) => onChange({ name: e.target.value })} aria-label={t('Tab name')} />
              </div>
              <EmojiField value={col.emoji} onChange={(emoji) => onChange({ emoji, icon: undefined })} /> {/* picking an emoji replaces a picture icon */}
            </>
          )}
          {col.kind === 'following' && (
            <div className="field">
              <label>{t('Show follows of')}</label>
              <HandleForm initial={col.handle} label={t('Update')} onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
            </div>
          )}
          {col.kind === 'notifications' && (
            <div className="field">
              <label>{t('Notifications for')}</label>
              <HandleForm initial={col.handle} label={t('Update')} onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
              <p className="hint">{t("Leave empty to use the account you're signed in with.")}</p>
            </div>
          )}
          {col.kind === 'favorites' && (
            <div className="field">
              <label>{t('Most liked by')}</label>
              <HandleForm initial={col.handle} label={t('Update')} onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
              <p className="hint">{t("The 37 accounts they've liked most in the past 4 weeks, refreshed every visit. Leave empty to use your own likes.")}</p>
            </div>
          )}
          {(col.kind === 'list' || col.kind === 'keywords') && !following && (
            <div className="field">
              <label>{t('Description')}</label>
              <textarea
                className="feed-description"
                value={col.description ?? ''}
                maxLength={200}
                rows={2}
                placeholder={t("What's this feed about? Shown when you share it.")}
                onChange={(e) => onChange({ description: e.target.value })}
                aria-label={t('Feed description')}
              />
            </div>
          )}
          {col.kind === 'keywords' &&
            (following ? (
              <div className="field">
                <label>{t('Words or hashtags')}</label>
                <p className="hint">{t("{words}. Kept in sync with the curator's feed.", { words: describeWords(col.words ?? []) })}</p>
              </div>
            ) : (
              <WordsEditor words={col.words ?? []} onChange={(words) => onChange({ words })} />
            ))}
          {col.kind === 'notifications' && (
            <label className="check">
              <input type="checkbox" checked={!!col.threadReplies} onChange={(e) => onChange({ threadReplies: e.target.checked })} />
              {t('Replies anywhere in threads you started')}
            </label>
          )}
          {col.kind === 'notifications' && <DesktopAlertsSetting />}
          {col.kind === 'notifications' && col.packOwner && (
            <label className="check">
              <input type="checkbox" checked={col.stickerUses !== false} onChange={(e) => onChange({ stickerUses: e.target.checked })} />
              {t('Daily count of your stickers used')}
            </label>
          )}
          {col.kind === 'all' && (
            <div className="field">
              <label>{t('Filter')}</label>
              <div className="share-row">
                <button className="btn-quiet" onClick={() => window.dispatchEvent(new CustomEvent('tabbycats:filtered', { detail: source }))}>
                  {t('🧹 Make a filtered tab')}
                </button>
                <span className="hint">{t('Want it without certain words? A filtered tab shows the same casts, minus the ones with words you pick. This one stays as it is.')}</span>
              </div>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={!!col.hideReplies} onChange={(e) => onChange({ hideReplies: e.target.checked, ...(following ? { own: { ...col.own, hideReplies: true } } : {}) })} />
            {t('Hide replies')}
          </label>
          {col.kind !== 'notifications' && <LanguagesField col={col} onChange={(patch) => onChange({ ...patch, ...(following && 'langs' in patch ? { own: { ...col.own, langs: true } } : {}) })} />}
          {appsSeen.length > 0 && (
            <div className="field via-field">
              <label>{t('Show casts from')}</label>
              <div className="via-chips">
                {appsSeen.map((a) => {
                  const off = hideVia.some((h) => h.fid === a.fid);
                  return (
                    <button
                      key={a.fid}
                      className={`chip via-chip${off ? ' off' : ''}`}
                      aria-pressed={!off}
                      title={off ? t('Show casts from {name} again', { name: a.name }) : t('Hide casts from {name} in this tab', { name: a.name })}
                      onClick={() => onChange({ hideVia: off ? hideVia.filter((h) => h.fid !== a.fid) : [...hideVia, a], ...(following ? { own: { ...col.own, hideVia: true } } : {}) })}
                    >
                      {off ? appLabel(a) : `✓ ${appLabel(a)}`}
                    </button>
                  );
                })}
              </div>
              <p className="hint">{hideVia.length ? t('Tap an app to hide or bring back its casts in this tab.') : t('Tap an app to hide its casts in this tab.')}</p>
            </div>
          )}
          {!following && <div className="field">
            <label>{t('Show')}</label>
            <div className="switch small source-switch" role="radiogroup" aria-label={t('Which casts')}>
              {(['combined', 'farcaster', 'hypersnap'] as Source[]).map((s) => (
                <button key={s} role="radio" aria-checked={s === source} className={s === source ? 'on' : ''} title={t(SOURCES[s].about)} onClick={() => onChange({ source: s })}>
                  {t(SOURCES[s].label)}
                </button>
              ))}
            </div>
          </div>}
          {shareable && (
            <div className="field">
              <label>{t('Share this feed')}</label>
              <div className="share-row">
                <button
                  className="btn-quiet"
                  onClick={() => share()}
                >
                  {shared === 'copied' ? t('Link copied ✓') : shared === 'making' ? t('Making link…') : t('🔗 Copy share link')}
                </button>
                {/* Your own list: fork it into a new, separate one (this one stays as it is) */}
                {!following && !channelShare && (col.kind === 'list' || col.kind === 'keywords') && (
                  <button className="btn-quiet" onClick={() => window.dispatchEvent(new CustomEvent('tabbycats:fork', { detail: col }))}>
                    {t('🍴 Fork this list')}
                  </button>
                )}
                {shareError && <span className="error">{shareError}</span>}
                <span className="hint">
                  {following
                    ? t('Any account with the link gets this feed, synced with the curator.')
                    : channelShare
                      ? t('Accounts that add it get your changes as you make them.')
                      : t('Accounts that add it can follow your changes, or fork their own copy.')}
                </span>
              </div>
              {/* Your synced list, signed by you: shown on your profile for any app only if you say so */}
              {curating && account && credited.by?.fid === account.fid && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={col.listed !== false}
                    onChange={(e) => {
                      const listed = e.target.checked;
                      onChange({ listed });
                      void claimShared(`https://tabbycats.party/f/${col.live!.id}`, account, listed);
                    }}
                  />
                  <span>
                    {t('Show on my profile')} <span className="hint">{t('· any app can find it')}</span>
                  </span>
                </label>
              )}
            </div>
          )}
          {onMoveTo && onMoveToNew && (
            <MoveToBoard
              boards={boards ?? []}
              current={boardId}
              // a synced list you curate: what you changed goes out before the tab rests on another board
              onMove={async (to) => {
                await publishRef.current();
                onMoveTo(to);
              }}
              onNew={async (name) => {
                await publishRef.current();
                onMoveToNew(name);
              }}
            />
          )}
          <div className="settings-actions">
            <button
              className="btn-danger"
              onClick={() => {
                if (confirm(t('Remove the "{name}" tab?', { name: col.name }))) onRemove();
              }}
            >
              {t('Remove')}
            </button>
            <button
              className="btn"
              onClick={() => {
                // Your synced list, changed while you're not signed in here: say it isn't published yet (Done again closes)
                if (curating && !curatorAccount && liveKey !== publishedKey.current && !notPublished) return setNotPublished(true);
                setNotPublished(false);
                setEditing(false);
              }}
            >
              {t('Done')}
            </button>
          </div>
          {notPublished && (
            <p className="hint">
              {withName(t("You're not signed in as {name}, so these changes aren't published yet. They will be once you sign in."), credited.by ? <CuratorName by={credited.by} /> : t('the curator'))}{' '}
              <button className="link" onClick={() => signIn(credited.by?.network)}>
                {t('Sign in')}
              </button>
            </p>
          )}
        </div>
      )}

      {col.kind === 'following' && fids.fids && fids.fids.length > MAX_HISTORY_FIDS && (
        <div className="note">
          {t("Older casts are from {n} of your {total} follows, favoring accounts that have posted lately. New casts from all of them show up as they're posted.", { n: MAX_HISTORY_FIDS, total: fids.fids.length.toLocaleString() })}
        </div>
      )}

      {waiting > 0 ? (
        <button className="new-pill" onClick={catchUp}>
          {waiting === 1 ? t('↑ 1 new cast') : t('↑ {n} new casts', { n: waiting })}
        </button>
      ) : (
        far && (
          <button className="new-pill top-pill" onClick={toTop}>
            {t('↑ Top')}
          </button>
        )
      )}

      <div
        className="col-body"
        ref={body}
        onScroll={(e) => {
          const el = e.currentTarget;
          const next = el.scrollTop > el.clientHeight * 2;
          if (next !== far) setFar(next);
          if (trackCatchup && newestRef.current > 0 && el.scrollTop > 40) writeSeen(col.id, newestRef.current);
          if (!pillCleared && catchupRef.current) {
            const dividerTop = catchupRef.current.getBoundingClientRect().top;
            const bodyBottom = el.getBoundingClientRect().bottom;
            if (dividerTop <= bodyBottom - 40) setPillCleared(true);
          }
        }}
      >
        {notice}
        {!notice && col.kind !== 'links' && col.kind !== 'notifications' && fh.status === 'live' && live.length > 0 && <QuietLine newest={live[0].ts} />}
        {!notice && shown.length === 0 && (
          <div className="empty">{col.kind === 'keywords' && !loading ? (plusWords(col.words).length ? t("Watching for {words}. Matching casts show up here as they're posted.", { words: describeWords(col.words ?? []) }) : t("Everything as it's posted, except casts that mention {words}.", { words: minusWords(col.words).join(', ') })) : loading || checking ? t('Pouncing on the latest casts…') : source === 'hypersnap' ? t('Quiet as a cat nap. Nobody has posted from a Hypersnap app in this window yet.') : t('Quiet as a cat nap. No casts yet.')}</div>
        )}
        <InChannel.Provider value={col.kind === 'channel' ? col.channel?.url : undefined}>
        {items.slice(0, limit).map((item, i, all) => {
          const catchupBar = i === catchupIndex && since > 0 && (
            <div className="feed-section catchup-line" ref={catchupRef}>
              <span>{sinceLabel(since)}</span>
              <button className="catchup-dismiss" title={t('Mark caught up')} aria-label={t('Mark caught up')} onClick={dismissCatchup}>
                ✓
              </button>
            </div>
          );
          if (isConvo(item))
            return (
              <Fragment key={`convo:${item.key}`}>
                {catchupBar}
                <CastBoundary>
                  <ConvoCard g={item} onMute={stableOnMute} />
                </CastBoundary>
              </Fragment>
            );
          const c = item;
          // Linkcast: label where new links end and the day's ranking begins
          const isTop = col.kind === 'links' && links.topHashes.has(c.hash);
          const label =
            col.kind !== 'links'
              ? null
              : isTop && (i === 0 || !links.topHashes.has((all[i - 1] as Cast).hash))
                ? links.period === 'latest'
                  ? t('🔗 Latest')
                  : links.period === 'yesterday'
                    ? t("🔥 Yesterday's top")
                    : t('🔥 Top of the last 24h')
                : !isTop && i === 0
                  ? t('New since you opened')
                  : null;
          return (
            <Fragment key={c.hash}>
              {catchupBar}
              {label && (
                <div className="feed-section">
                  {label}
                  {i === 0 && <LinkcastCredit />}
                </div>
              )}
              <CastBoundary>
                <CastCard cast={c} onMute={stableOnMute} linkcast={col.kind === 'links'} />
              </CastBoundary>
            </Fragment>
          );
        })}
        </InChannel.Provider>
        {items.length > limit && (
          <button className="btn-quiet more" onClick={() => setLimit(limit + PAGE)}>
            {t('Show more')}
          </button>
        )}
        {shown.length > 0 && items.length <= limit && col.kind === 'links' && (
          <div className="note">
            {withName(
              t("Links from {name}: The day's most liked and recast first, then new ones as they're shared."),
              <a href="https://linkcast.xyz" target="_blank" rel="noreferrer noopener">
                Linkcast
              </a>,
            )}
          </div>
        )}
        {col.kind === 'links' && links.failed && !shown.length && <div className="empty error">{t("😿 Linkcast is napping right now. We'll keep checking; try again in a bit.")}</div>}
        {shown.length > 0 && items.length <= limit && col.kind === 'keywords' && (
          <div className="note">{t("Older casts come from Hypersnap's search, which can't look up emoji or see casts made only on Farcaster. Those show up here as they're posted.")}</div>
        )}
        {shown.length > 0 && items.length <= limit && col.kind === 'cats' && (
          <div className="note">{t("Older casts are from /cats, /catwalk and Hypersnap's search. Casts anywhere that mention cats (cat, kitten, meow, 🐈 and friends) or have a cat in a photo show up here as they're posted.")}</div>
        )}
        {shown.length > 0 && items.length <= limit && col.kind === 'all' && (
          <div className="note">{t("That's everything since you curled up here, plus the 30 minutes before.")}</div>
        )}
      </div>
    </section>
  );
}

// Languages: for every tab (kept on this device) or just this one. A tab with its own choice keeps it;
// "Every tab" clears it so the tab follows the shared choice again.
function LanguagesField({ col, onChange }: { col: Column; onChange: (patch: Partial<Column>) => void }) {
  const everyTab = useEveryTabLangs();
  const [scope, setScope] = useState<'every' | 'this'>(col.langs?.length ? 'this' : 'every');
  const picked: Lang[] = scope === 'this' ? upgradeLangs(col.langs ?? []) : everyTab;
  const set = (next: Lang[]) => (scope === 'every' ? setEveryTabLangs(next) : onChange({ langs: next.length ? next : undefined }));
  return (
    <div className="field via-field">
      <label>{t('Languages')}</label>
      <div className="switch small lang-scope" role="radiogroup" aria-label={t('Languages')}>
        {(['every', 'this'] as const).map((s) => (
          <button
            key={s}
            role="radio"
            aria-checked={scope === s}
            className={scope === s ? 'on' : ''}
            onClick={() => {
              if (s === scope) return;
              setScope(s);
              // Just this tab starts from the every-tab choice; back to every tab drops this tab's own
              onChange({ langs: s === 'this' && everyTab.length ? [...everyTab] : undefined });
            }}
          >
            {s === 'every' ? t('Every tab') : t('Just this tab')}
          </button>
        ))}
      </div>
      <div className="via-chips">
        {LANGS.map((l) => {
          const on = picked.includes(l.id);
          return (
            <button key={l.id} className={`chip via-chip${picked.length && !on ? ' off' : ''}`} aria-pressed={on} onClick={() => set(on ? picked.filter((x) => x !== l.id) : [...picked, l.id])}>
              {on ? `✓ ${t(l.label)}` : t(l.label)}
            </button>
          );
        })}
      </div>
      <p className="hint">
        {scope === 'every'
          ? picked.length
            ? t('Every tab shows only casts in these languages (Notifications shows everything). Tap again to remove one.')
            : t('Every language. Pick one or more to show only those, in every tab.')
          : picked.length
            ? t('Only casts in the languages you picked. Tap again to remove one.')
            : t('Every language in this tab. Pick one or more to show only those.')}
      </p>
    </div>
  );
}
