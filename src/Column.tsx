import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { type Cast, type Network, getCastsByChannel, getCastsByFid, getFollowing, getMostLiked, getProfile, resolveHandle } from './api';
import { CastBoundary, CastCard } from './CastCard';
import type { Column } from './store';
import { useWrite } from './account';
import { useMentionSuggestions } from './mentions';
import { FIRST_NATIVE_FID, SOURCES, type Source, mergeByHash, useCombinedFirehose, useSourceFilter } from './sources';
import { CAT_CHANNELS, isCatCast, useCatPhotos } from './cats';
import { cleanWords, describeWords, keywordMatcher } from './keywords';
import { notePosts, pickAccounts } from './activity';
import { Notifications } from './Notifications';
import { fetchLiveFeed, liveShareLink, shareLink, syncLiveFeed } from './share';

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
const graphNetwork = (source: Source, fid?: number): Network =>
  source === 'hypersnap' || (fid !== undefined && fid >= FIRST_NATIVE_FID) ? 'hypersnap' : 'farcaster';

function useColumnFids(source: Source, col: Column): FidState {
  const listKey = (col.members ?? []).map((m) => m.fid).join(',');
  const [state, setState] = useState<FidState>({ loading: false });
  useEffect(() => {
    if (col.kind === 'list') {
      setState({ fids: col.members?.map((m) => m.fid) ?? [], loading: false });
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
        const fid = await resolveHandle(graphNetwork(source), col.handle!);
        const net = graphNetwork(source, fid);
        let fids: number[];
        if (col.kind === 'favorites') {
          // Rebuilt from scratch on every visit, so it follows where your attention goes
          fids = (await getMostLiked(net, fid)).map((x) => x.fid);
          if (!fids.length) throw new Error('No likes in the past 4 weeks yet. Like a few casts and this fills up.');
        } else fids = await getFollowing(net, fid);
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
    const pageSize = target.length <= 20 ? 25 : target.length <= 100 ? 10 : 5;
    const jobs = target.map((fid) => ({ network: (fid >= FIRST_NATIVE_FID ? 'hypersnap' : 'farcaster') as Network, fid }));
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

function WordsForm({ words, label, onSubmit }: { words: string[]; label: string; onSubmit: (words: string[]) => void }) {
  const [value, setValue] = useState(words.join(', '));
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const w = cleanWords(value);
    if (w.length) onSubmit(w);
  };
  return (
    <form className="inline-form handle-form" onSubmit={submit}>
      <input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="e.g. #gm, base, onchain summer"
        aria-label="Words or hashtags"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
      <button className="btn" disabled={!cleanWords(value).length}>
        {label}
      </button>
    </form>
  );
}

function EmojiField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="field">
      <label>Icon</label>
      <div className="emoji-row">
        <input className="emoji-input" value={value} maxLength={8} onChange={(e) => onChange(e.target.value)} aria-label="Feed icon" />
        <span className="hint">Type any emoji, or pick one:</span>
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

function HandleForm({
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
  // Same suggestions as the composer: people you follow, people in your feeds, exact names
  const suggestions = useMentionSuggestions(focused && query ? query : null, network, me?.fid);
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
        if (showList) submit(suggestions[picked].username);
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
          setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (!showList) return;
          if (e.key === 'ArrowDown') return e.preventDefault(), setPicked((picked + 1) % suggestions.length);
          if (e.key === 'ArrowUp') return e.preventDefault(), setPicked((picked - 1 + suggestions.length) % suggestions.length);
          if (e.key === 'Escape') return setFocused(false);
        }}
        placeholder="@handle"
        aria-label="Handle"
        autoFocus={autoFocus}
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
      />
      <button className="btn">{label}</button>
      {showList && (
        <ul className="mention-list handle-suggestions" role="listbox" aria-label="Suggestions">
          {suggestions.map((s, i) => (
            <li key={s.username}>
              <button
                type="button"
                role="option"
                aria-selected={i === picked}
                className={i === picked ? 'on' : ''}
                onPointerDown={(e) => e.preventDefault()} // keep focus (and the phone keyboard) on the box
                onClick={() => {
                  setV('');
                  submit(s.username);
                }}
              >
                {s.pfp ? <img src={s.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="mention-dot">🐈</span>}
                <b>@{s.username}</b>
                {s.display && <span>{s.display}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

function MemberEditor({ source, col, onChange }: { source: Source; col: Column; onChange: (p: Partial<Column>) => void }) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const members = col.members ?? [];
  const add = async (handle: string) => {
    setError('');
    setBusy(true);
    try {
      const fid = await resolveHandle(graphNetwork(source), handle);
      if (!members.some((m) => m.fid === fid)) {
        const p = await getProfile(graphNetwork(source, fid), fid);
        onChange({ members: [...members, { fid, username: p.username ?? handle }] });
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (col.live && !col.live.token) {
    return (
      <div className="field">
        <label>Accounts in this feed</label>
        <p className="hint">Kept in sync with the curator's list, so new accounts show up on their own.</p>
        <div className="chips">
          {members.map((m) => (
            <span key={m.fid} className="chip">
              @{m.username ?? m.fid}
            </span>
          ))}
        </div>
      </div>
    );
  }
  return (
    <div className="field">
      <label>Accounts in this feed</label>
      <HandleForm label={busy ? 'Adding…' : 'Add'} onSubmit={add} key={members.length} autoFocus={!members.length} network={graphNetwork(source)} />
      {error && <div className="error">{error}</div>}
      <div className="chips">
        {members.map((m) => (
          <span key={m.fid} className="chip">
            @{m.username ?? m.fid}
            <button aria-label={`Remove ${m.username}`} onClick={() => onChange({ members: members.filter((x) => x.fid !== m.fid) })}>
              ×
            </button>
          </span>
        ))}
        {!members.length && <span className="hint">No accounts yet.</span>}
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
}

// What each kind of feed shows, for the settings a new feed opens with
function about(col: Column): string {
  switch (col.kind) {
    case 'all':
      return 'Every new cast, live, as it lands. Starts with the last 30 minutes.';
    case 'following':
      return "Casts from the people you follow. Enter someone else's handle below to see their follows instead.";
    case 'notifications':
      return 'Replies, likes, recasts, quotes, mentions and new followers on your casts.';
    case 'favorites':
      return "Casts from the 42 accounts you've liked most in the past 4 weeks. It keeps up as your likes change.";
    case 'cats':
      return 'Casts that mention cats in words or emoji, or have a cat in a photo, plus everything in /cats and /catwalk. New ones show up live.';
    case 'list':
      return 'Hand-pick the accounts yourself. You can share the feed as a link.';
    case 'channel':
      return `Everything posted in /${col.channel?.id ?? 'this channel'}.`;
    case 'keywords':
      return col.words?.length
        ? `Casts that mention ${describeWords(col.words)}. New ones show up as they're posted.`
        : "Casts with words or hashtags you pick. New ones show up as they're posted.";
  }
}

export function ColumnView({ col, index, count, justAdded, onChange, onRemove, onMove, muted, onMute }: Props) {
  const source = col.source;
  const fh = useCombinedFirehose();
  const { accounts } = useWrite();
  const account = source === 'hypersnap' ? accounts.hypersnap ?? accounts.farcaster : accounts.farcaster ?? accounts.hypersnap;
  // A Following feed with no handle shows the signed-in user's follows.
  const autoFollow = (col.kind === 'following' || col.kind === 'favorites' || col.kind === 'notifications') && !col.handle && account;
  const effective = useMemo(
    () => (autoFollow ? { ...col, handle: String(account.fid) } : col),
    [col, autoFollow, account?.fid],
  );
  const fids = useColumnFids(source, effective);
  const history = useHistory(source, col.kind === 'all' || col.kind === 'channel' || col.kind === 'notifications' || col.kind === 'cats' || col.kind === 'keywords' ? undefined : fids.fids);
  const channelHistory = useChannelHistory(col.kind === 'channel' && col.channel?.url ? [col.channel.url] : col.kind === 'cats' ? CAT_CHANNELS : undefined, col.kind === 'cats' ? 40 : 60);
  // Custom feeds open their settings right away so you can add accounts
  // New feeds open as a preview: what they show, with Customize, Cancel and Add feed on top
  const [editing, setEditing] = useState(false);
  const [fresh, setFresh] = useState(justAdded);
  // Some feeds need something before they're worth adding
  // Some feeds need something from you before there's anything to preview. While new, they ask
  // for it right in the top card; "Add feed" only appears once the feed has something to show.
  const whose = col.kind === 'following' || col.kind === 'favorites' || col.kind === 'notifications';
  const ready =
    col.kind === 'list' ? !!(col.members ?? []).length : col.kind === 'keywords' ? !!(col.words ?? []).length : whose ? !!effective.handle : true;
  const asksFor = col.kind === 'list' || col.kind === 'keywords' || (whose && !effective.handle);
  const waitingFor =
    col.kind === 'list'
      ? 'Add a few accounts above and their casts will show up here.'
      : col.kind === 'keywords'
        ? 'Pick some words above and matching casts will show up here.'
        : 'Pick an account above, or sign in to use your own.';
  const cancelNew = () => {
    section.current?.previousElementSibling?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
    onRemove();
  };
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    // New feeds land at the end of the board, often off-screen (always on phones)
    if (justAdded) section.current?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // New casts wait behind a "new casts" button instead of pushing the column around.
  const [cutoff, setCutoff] = useState(() => Date.now());
  const body = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(PAGE);
  const [shared, setShared] = useState<'' | 'making' | 'copied'>('');
  const [shareError, setShareError] = useState('');
  const [shareMode, setShareMode] = useState<'copy' | 'live'>(col.live?.token ? 'live' : 'copy');
  const curating = !!col.live?.token;
  const following = !!col.live && !col.live.token;

  // Curator: push edits to everyone following this feed (batched, a few seconds after the last change)
  const liveKey = curating ? JSON.stringify([col.name, col.emoji, col.description, col.source, (col.members ?? []).map((m) => m.fid)]) : '';
  const firstSync = useRef(true);
  useEffect(() => {
    if (!curating) return;
    if (firstSync.current) return void (firstSync.current = false); // nothing changed yet
    const timer = setTimeout(async () => {
      if (!(await syncLiveFeed(col))) setTimeout(() => syncLiveFeed(col), 20000); // one retry
    }, 4000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey]);

  // Follower: pick up the curator's latest list now and every 10 minutes
  useEffect(() => {
    if (!following) return;
    let alive = true;
    const pull = async () => {
      const feed = await fetchLiveFeed(col.live!.id);
      if (!alive || !feed) return;
      const known = new Map((col.members ?? []).map((m) => [m.fid, m]));
      const same = feed.fids.length === known.size && feed.fids.every((f) => known.has(f));
      if (same && feed.description === col.description) return;
      const members = await Promise.all(
        feed.fids.map(async (fid) => known.get(fid) ?? { fid, username: (await getProfile(graphNetwork(source, fid), fid)).username }),
      );
      if (alive) onChange({ members, description: feed.description });
    };
    pull();
    const timer = setInterval(pull, 10 * 60 * 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [following, col.live?.id]);

  const catPhotos = useCatPhotos(fh.casts, col.kind === 'cats');
  const wordsKey = (col.words ?? []).join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const matchWords = useMemo(() => keywordMatcher(col.kind === 'keywords' ? col.words ?? [] : []), [col.kind, wordsKey]);
  const merged = useMemo(() => {
    let list: Cast[];
    if (col.kind === 'all') list = fh.casts;
    else if (col.kind === 'keywords') list = fh.casts.filter(matchWords);
    else if (col.kind === 'cats')
      list = mergeByHash([
        { network: 'farcaster', casts: channelHistory.casts },
        { network: 'farcaster', casts: fh.casts.filter((c) => isCatCast(c) || catPhotos.has(c.hash)) },
      ]);
    else if (col.kind === 'channel') {
      const url = col.channel?.url;
      list = url ? mergeByHash([
        { network: 'farcaster', casts: channelHistory.casts },
        { network: 'farcaster', casts: fh.casts.filter((c) => c.parentUrl === url) },
      ]) : [];
    } else if (!fids.fids) list = [];
    else {
      const set = new Set(fids.fids);
      list = mergeByHash([
        { network: 'farcaster', casts: history.casts },
        { network: 'farcaster', casts: fh.casts.filter((c) => set.has(c.fid)) },
      ]);
    }
    return list.filter(
      (c) =>
        !fh.removed.has(c.hash) &&
        !muted.has(`farcaster:${c.fid}`) &&
        !muted.has(`hypersnap:${c.fid}`) &&
        !(col.hideReplies && c.parent),
    );
  }, [col.kind, col.channel?.url, col.hideReplies, catPhotos, matchWords, fh.casts, fh.removed, fids.fids, history.casts, channelHistory.casts, muted]);
  // Remember who posts in big follow lists and lists, so the next visit loads them first
  const tracksActivity = (col.kind === 'following' || col.kind === 'list') && (fids.fids?.length ?? 0) > MAX_HISTORY_FIDS;
  useEffect(() => {
    if (tracksActivity) notePosts(merged);
  }, [tracksActivity, merged]);
  const { shown: live, checking } = useSourceFilter(merged, source);

  const settled = live.filter((c) => c.ts <= cutoff);
  const shown = settled.length ? settled : live; // nothing to hold back yet: just show what's there
  const waiting = live.length - shown.length;
  const catchUp = () => {
    setCutoff(Math.max(Date.now(), live[0]?.ts ?? 0));
    body.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const loading = fids.loading || history.loading || channelHistory.loading || ((col.kind === 'all' || col.kind === 'cats' || col.kind === 'keywords') && fh.status === 'loading');

  let notice: ReactNode = null;
  if (fresh && !editing && !ready) {
    notice = <div className="empty fresh-waiting">{waitingFor}</div>;
  } else if (col.kind === 'notifications' && !effective.handle) {
    notice = (
      <div className="empty">
        <p>Sign in to see replies, likes and more on your casts, or pick any account to watch.</p>
        <HandleForm label="Show" onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
      </div>
    );
  } else if (col.kind === 'notifications') {
    notice = <Notifications source={source} handle={effective.handle!} muted={muted} onMute={onMute} />;
  } else if (col.kind === 'favorites' && !effective.handle) {
    notice = (
      <div className="empty">
        <p>Whose likes should this feed learn from? It shows the 42 accounts they've liked most in the past 4 weeks.</p>
        <HandleForm label="Show" onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
      </div>
    );
  } else if (col.kind === 'following' && !effective.handle) {
    notice = (
      <div className="empty">
        <p>Whose follows should this feed keep an eye on?</p>
        <HandleForm label="Show" onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
      </div>
    );
  } else if (col.kind === 'keywords' && !(col.words ?? []).length) {
    notice = (
      <div className="empty">
        <p>Which words or hashtags should this feed watch for?</p>
        <WordsForm
          words={[]}
          label="Watch"
          onSubmit={(words) => onChange({ words, ...(col.name === 'Keywords' ? { name: words.join(', ').slice(0, 60) } : {}) })}
        />
      </div>
    );
  } else if (col.kind === 'list' && !(col.members ?? []).length && !editing) {
    notice = (
      <div className="empty">
        <p>An empty basket. Add accounts to fill this feed.</p>
        <button className="btn" onClick={() => setEditing(true)}>
          Add accounts
        </button>
      </div>
    );
  } else if (fids.error) {
    notice = <div className="empty error">{fids.error}</div>;
  } else if (col.kind === 'all' && fh.status === 'error') {
    notice = <div className="empty error">Couldn't reach the network nodes. Circling back… If Hypersnap is down, switch nodes in About.</div>;
  }

  return (
    <section className={fresh ? 'column previewing' : 'column'} id={`col-${col.id}`} ref={section}>
      <header className="col-head">
        <button className="col-move" title="Move left" aria-label="Move feed left" disabled={index === 0} onClick={() => onMove(-1)}>
          ‹
        </button>
        {col.kind === 'channel' && col.channel?.image ? (
          <img className="col-channel-img" src={col.channel.image} alt="" referrerPolicy="no-referrer" />
        ) : (
          <span className="col-emoji">{col.emoji || '📋'}</span>
        )}
        <h2 title={col.name}>{col.name || 'Untitled'}</h2>
        <span className={`net net-${source}`} title={SOURCES[source].about}>
          {SOURCES[source].tag}
        </span>
        {col.kind === 'all' && fh.status === 'live' && <span className="live-dot" title="Live" />}
        <div className="col-tools">
          <button title="Edit feed" aria-label="Edit feed" className={editing ? 'on' : ''} onClick={() => setEditing(!editing)}>
            ⚙
          </button>
        </div>
        <button className="col-move" title="Move right" aria-label="Move feed right" disabled={index === count - 1} onClick={() => onMove(1)}>
          ›
        </button>
      </header>

      {fresh && !editing && (
        <div className="fresh-bar" role="region" aria-label="New feed preview">
          <p className="fresh-text">
            <span className="fresh-tag">New feed</span>
            {about(col)}
          </p>
          {asksFor && (
            <div className="fresh-setup">
              {col.kind === 'list' && <MemberEditor source={source} col={col} onChange={onChange} />}
              {col.kind === 'keywords' && (
                <div className="field">
                  <label>Words or hashtags</label>
                  <WordsForm
                    words={col.words ?? []}
                    label={(col.words ?? []).length ? 'Update' : 'Watch'}
                    onSubmit={(words) => onChange({ words, ...(col.name === 'Keywords' || col.name === (col.words ?? []).join(', ') ? { name: words.join(', ').slice(0, 60) } : {}) })}
                  />
                  <p className="hint">Separate with commas. Emoji work too.</p>
                </div>
              )}
              {whose && (
                <div className="field">
                  <label>{col.kind === 'following' ? 'Show follows of' : col.kind === 'favorites' ? 'Most liked by' : 'Notifications for'}</label>
                  <HandleForm label="Show" onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
                </div>
              )}
            </div>
          )}
          <div className="fresh-actions">
            <button className="btn-quiet" onClick={cancelNew}>
              Cancel
            </button>
            {ready && (
              <button className="btn" onClick={() => setFresh(false)}>
                Add feed
              </button>
            )}
          </div>
        </div>
      )}

      {editing && (
        <div className="col-settings">
          {fresh && <p className="settings-intro">{about(col)}</p>}
          {col.kind === 'list' && <MemberEditor source={source} col={col} onChange={onChange} />}
          <div className="field">
            <label>Name</label>
            <input value={col.name} onChange={(e) => onChange({ name: e.target.value })} aria-label="Feed name" />
          </div>
          <EmojiField value={col.emoji} onChange={(emoji) => onChange({ emoji })} />
          {col.kind === 'following' && (
            <div className="field">
              <label>Show follows of</label>
              <HandleForm initial={col.handle} label="Update" onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
            </div>
          )}
          {col.kind === 'notifications' && (
            <div className="field">
              <label>Notifications for</label>
              <HandleForm initial={col.handle} label="Update" onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
              <p className="hint">Leave empty to use the account you're signed in with.</p>
            </div>
          )}
          {col.kind === 'favorites' && (
            <div className="field">
              <label>Most liked by</label>
              <HandleForm initial={col.handle} label="Update" onSubmit={(h) => onChange({ handle: h })} network={graphNetwork(source)} />
              <p className="hint">The 42 accounts they've liked most in the past 4 weeks, refreshed every visit. Leave empty to use your own likes.</p>
            </div>
          )}
          {col.kind === 'list' && !following && (
            <div className="field">
              <label>Description</label>
              <textarea
                className="feed-description"
                value={col.description ?? ''}
                maxLength={200}
                rows={2}
                placeholder="What's this feed about? Shown when you share it."
                onChange={(e) => onChange({ description: e.target.value })}
                aria-label="Feed description"
              />
            </div>
          )}
          {col.kind === 'keywords' && (
            <div className="field">
              <label>Words or hashtags</label>
              <WordsForm words={col.words ?? []} label="Update" onSubmit={(words) => onChange({ words })} />
              <p className="hint">Separate with commas. "gm" also matches #gm; "#gm" matches only the hashtag.</p>
            </div>
          )}
          <label className="check">
            <input type="checkbox" checked={!!col.hideReplies} onChange={(e) => onChange({ hideReplies: e.target.checked })} />
            Hide replies
          </label>
          <div className="field">
            <label>Show</label>
            <div className="switch small source-switch" role="radiogroup" aria-label="Which casts">
              {(['combined', 'farcaster', 'hypersnap'] as Source[]).map((s) => (
                <button key={s} role="radio" aria-checked={s === source} className={s === source ? 'on' : ''} title={SOURCES[s].about} onClick={() => onChange({ source: s })}>
                  {SOURCES[s].label}
                </button>
              ))}
            </div>
          </div>
          {col.kind === 'list' && (col.members ?? []).length > 0 && (
            <div className="field">
              <label>Share this feed</label>
              {!following && (
                <div className="switch small share-mode" role="radiogroup" aria-label="What people get">
                  <button role="radio" aria-checked={shareMode === 'copy'} className={shareMode === 'copy' ? 'on' : ''} onClick={() => setShareMode('copy')}>
                    Their own copy
                  </button>
                  <button role="radio" aria-checked={shareMode === 'live'} className={shareMode === 'live' ? 'on' : ''} onClick={() => setShareMode('live')}>
                    Synced with yours
                  </button>
                </div>
              )}
              <div className="share-row">
                <button
                  className="btn-quiet"
                  onClick={async () => {
                    setShared('making');
                    setShareError('');
                    let url: string;
                    try {
                      if (following || shareMode === 'live') {
                        const r = await liveShareLink(col);
                        if (!col.live) onChange({ live: r.live });
                        url = r.url;
                      } else url = await shareLink(col);
                    } catch (e) {
                      setShared('');
                      return setShareError((e as Error).message);
                    }
                    try {
                      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
                        setShared('');
                        await navigator.share({ title: col.name, url });
                      } else {
                        await navigator.clipboard.writeText(url);
                        setShared('copied');
                        setTimeout(() => setShared(''), 2000);
                      }
                    } catch {
                      setShared(''); /* share sheet dismissed or clipboard blocked */
                    }
                  }}
                >
                  {shared === 'copied' ? 'Link copied ✓' : shared === 'making' ? 'Making link…' : '🔗 Copy share link'}
                </button>
                {shareError && <span className="error">{shareError}</span>}
                <span className="hint">
                  {following
                    ? 'Anyone with the link gets this feed, synced with the curator.'
                    : shareMode === 'live'
                      ? "People who add it get your changes as you make them, and can't edit the accounts."
                      : 'People who add it get their own copy to tailor. Your later changes stay with you.'}
                </span>
              </div>
            </div>
          )}
          <div className="settings-actions">
            {fresh ? (
              // Just created: one tap backs out of it
              <button className="btn-quiet" onClick={cancelNew}>
                Cancel
              </button>
            ) : (
              <button
                className="btn-danger"
                onClick={() => {
                  if (confirm(`Remove the "${col.name}" feed?`)) onRemove();
                }}
              >
                Remove
              </button>
            )}
            {fresh && !ready ? (
              <button className="btn" onClick={() => setEditing(false)}>
                Back
              </button>
            ) : (
              <button className="btn" onClick={() => (setEditing(false), setFresh(false))}>
                {fresh ? 'Add feed' : 'Done'}
              </button>
            )}
          </div>
        </div>
      )}

      {col.kind === 'following' && fids.fids && fids.fids.length > MAX_HISTORY_FIDS && (
        <div className="note">
          Older casts are from {MAX_HISTORY_FIDS} of your {fids.fids.length.toLocaleString()} follows, favoring people who've posted lately. New casts from all of them show up as they're posted.
        </div>
      )}

      {waiting > 0 && (
        <button className="new-pill" onClick={catchUp}>
          ↑ {waiting} new {waiting === 1 ? 'cast' : 'casts'}
        </button>
      )}

      <div className="col-body" ref={body}>
        {notice}
        {!notice && shown.length === 0 && (
          <div className="empty">{col.kind === 'keywords' && !loading ? `Watching for ${describeWords(col.words ?? [])}. Matching casts show up here as they're posted.` : loading || checking ? 'Pouncing on the latest casts…' : source === 'hypersnap' ? 'Quiet as a cat nap. Nobody has posted from a Hypersnap app in this window yet.' : 'Quiet as a cat nap. No casts yet.'}</div>
        )}
        {shown.slice(0, limit).map((c) => (
          <CastBoundary key={c.hash}>
            <CastCard cast={c} onMute={onMute} />
          </CastBoundary>
        ))}
        {shown.length > limit && (
          <button className="btn-quiet more" onClick={() => setLimit(limit + PAGE)}>
            Show more
          </button>
        )}
        {shown.length > 0 && shown.length <= limit && col.kind === 'cats' && (
          <div className="note">Older casts are from /cats and /catwalk. Casts anywhere that mention cats (cat, kitten, meow, 🐈 and friends) or have a cat in a photo show up here as they're posted.</div>
        )}
        {shown.length > 0 && shown.length <= limit && col.kind === 'all' && (
          <div className="note">That's everything since you curled up here, plus the 30 minutes before.</div>
        )}
      </div>
    </section>
  );
}
