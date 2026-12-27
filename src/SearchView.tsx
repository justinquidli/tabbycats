// Search across accounts, channels and casts in one pop-up window, using the endpoints
// TabbyCats already calls (Hypersnap account + cast search, and the Worker's channel list).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type Cast, sanitizeSearchQuery, searchAccounts, searchCastsPage } from './api';
import { CastCard } from './CastCard';
import { openProfile } from './ProfileView';
import { type ChannelInfo, openChannel } from './channels';
import { TabbyBadge } from './badges';
import { Window } from './Window';
import { t } from './i18n';

export const openSearch = () => window.dispatchEvent(new CustomEvent('tabbycats:search'));

type AccountHit = { fid: number; username?: string; display?: string; pfp?: string };

const PAGE_SIZE = 25;
const formatCount = (n?: number) => (n === undefined || !n ? '' : n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function SearchView({
  muted,
  onMute,
  onAddTab,
  onBack,
  backLabel,
  behind,
  onClose,
}: {
  muted: Set<string>;
  onMute: (fid: number, username?: string) => void;
  onAddTab: (query: string) => void;
  onBack?: () => void;
  backLabel?: string;
  behind?: boolean;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [accounts, setAccounts] = useState<AccountHit[]>([]);
  const [allAccounts, setAllAccounts] = useState(false);
  const [channels, setChannels] = useState<ChannelInfo[]>([]);
  const [loadingEntities, setLoadingEntities] = useState(false);

  const [casts, setCasts] = useState<Cast[]>([]);
  const [searchedQuery, setSearchedQuery] = useState('');
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [loadingCasts, setLoadingCasts] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [castError, setCastError] = useState('');

  const inputRef = useRef<HTMLInputElement>(null);
  const entityReq = useRef(0);
  const castReq = useRef(0);
  const castTimer = useRef<ReturnType<typeof setTimeout>>();

  // Focus and select the search input when Cmd/Ctrl+K brings Search back to front
  useEffect(() => {
    const onFocus = () => {
      if (behind) return;
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    window.addEventListener('tabbycats:search-focus', onFocus);
    return () => window.removeEventListener('tabbycats:search-focus', onFocus);
  }, [behind]);

  const trimmed = query.trim();
  const isHandleOnly = /^@[^\s]+$/.test(trimmed);
  const isChannelOnly = /^\/[^\s]+$/.test(trimmed);
  const cleanCastQuery = useMemo(() => sanitizeSearchQuery(trimmed), [trimmed]);

  const runCastSearch = useCallback(async (raw: string) => {
    clearTimeout(castTimer.current);
    const clean = sanitizeSearchQuery(raw);
    const id = ++castReq.current;
    if (!clean) {
      setCasts([]);
      setSearchedQuery('');
      setNextCursor(undefined);
      setLoadingCasts(false);
      setCastError('');
      return;
    }
    setLoadingCasts(true);
    setCastError('');
    setSearchedQuery(raw.trim());
    try {
      const res = await searchCastsPage(raw, PAGE_SIZE);
      if (castReq.current !== id) return;
      const seen = new Set<string>();
      const unique = res.casts.filter((c) => {
        const k = c.hash.toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
      setCasts(unique);
      setNextCursor(res.nextCursor);
    } catch (e) {
      if (castReq.current !== id) return;
      setCasts([]);
      setNextCursor(undefined);
      setCastError((e as Error)?.message || t("Couldn't search casts right now. Try again in a moment."));
    } finally {
      if (castReq.current === id) setLoadingCasts(false);
    }
  }, []);

  // Live typeahead for accounts and channels
  useEffect(() => {
    const id = ++entityReq.current;
    setAllAccounts(false);
    if (!trimmed) {
      setAccounts([]);
      setChannels([]);
      setLoadingEntities(false);
      return;
    }
    const accQ = trimmed.startsWith('/') ? '' : trimmed.replace(/^@+/, '').trim();
    const chQ = trimmed.startsWith('@') ? '' : trimmed.replace(/^\/+/, '').trim();
    if (!accQ && !chQ) {
      setAccounts([]);
      setChannels([]);
      setLoadingEntities(false);
      return;
    }
    setLoadingEntities(true);
    const timer = setTimeout(() => {
      Promise.all([
        accQ ? searchAccounts(accQ).catch(() => [] as AccountHit[]) : Promise.resolve([] as AccountHit[]),
        chQ
          ? fetch(`/api/channels?q=${encodeURIComponent(chQ)}`)
              .then((r) => (r.ok ? r.json() : []))
              .catch(() => [] as ChannelInfo[])
          : Promise.resolve([] as ChannelInfo[]),
      ]).then(([acc, ch]) => {
        if (entityReq.current !== id) return;
        setAccounts(acc);
        setChannels(ch.slice(0, 5));
        setLoadingEntities(false);
      });
    }, 220);
    return () => clearTimeout(timer);
  }, [trimmed]);

  // Debounced cast search (skipped while typing a bare @handle or /channel unless user submits)
  useEffect(() => {
    clearTimeout(castTimer.current);
    if (!trimmed) {
      castReq.current++;
      setCasts([]);
      setSearchedQuery('');
      setNextCursor(undefined);
      setLoadingCasts(false);
      setCastError('');
      return;
    }
    if (isHandleOnly || isChannelOnly || cleanCastQuery.length < 2) {
      castReq.current++;
      setCasts([]);
      setSearchedQuery('');
      setNextCursor(undefined);
      setLoadingCasts(false);
      setCastError('');
      return;
    }
    castTimer.current = setTimeout(() => {
      runCastSearch(trimmed);
    }, 450);
    return () => clearTimeout(castTimer.current);
  }, [trimmed, isHandleOnly, isChannelOnly, cleanCastQuery, runCastSearch]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore || !searchedQuery) return;
    const id = castReq.current;
    setLoadingMore(true);
    try {
      const res = await searchCastsPage(searchedQuery, PAGE_SIZE, nextCursor);
      if (castReq.current !== id) return;
      setCasts((prev) => {
        const seen = new Set(prev.map((c) => c.hash.toLowerCase()));
        const added = res.casts.filter((c) => {
          const k = c.hash.toLowerCase();
          if (seen.has(k)) return false;
          seen.add(k);
          return true;
        });
        return [...prev, ...added];
      });
      setNextCursor(res.nextCursor);
    } catch {
      if (castReq.current === id) setCastError(t("Couldn't load more casts right now."));
    } finally {
      if (castReq.current === id) setLoadingMore(false);
    }
  };

  const visibleCasts = useMemo(
    () => casts.filter((c) => !muted.has(`${c.network}:${c.fid}`) && !muted.has(`farcaster:${c.fid}`) && !muted.has(`hypersnap:${c.fid}`)),
    [casts, muted],
  );
  const shownAccounts = allAccounts ? accounts : accounts.slice(0, 5);
  const canSaveAsTab = !!trimmed && !isHandleOnly && !isChannelOnly && cleanCastQuery.length > 0;

  return (
    <Window label={t('Search')} className="profile-view search-view" onClose={onClose} onBack={onBack} behind={behind}>
      {onBack && (
        <button className="pv-back" onClick={onBack}>
          ‹ {backLabel ?? t('Back')}
        </button>
      )}
      <form
        className="sv-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (trimmed) runCastSearch(trimmed);
        }}
      >
        <div className="sv-input-wrap">
          <svg className="sv-icon" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" />
            <path d="M13 13l4 4" />
          </svg>
          <input
            ref={inputRef}
            autoFocus
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('Search accounts, channels, casts…')}
            aria-label={t('Search')}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="sv-clear"
              aria-label={t('Clear search')}
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
            >
              ×
            </button>
          )}
        </div>
      </form>

      <div className="sv-body">
        {!trimmed ? (
          <div className="sv-empty">
            <p className="hint">{t('Search @accounts, /channels, or words in casts.')}</p>
          </div>
        ) : (
          <>
            {accounts.length > 0 && (
              <section className="sv-section" aria-label={t('Accounts')}>
                <div className="sv-section-head">
                  <h3>{t('Accounts')}</h3>
                  {accounts.length > 5 && (
                    <button className="link" type="button" onClick={() => setAllAccounts((v) => !v)}>
                      {allAccounts ? t('Show fewer') : t('Show all ({n})', { n: accounts.length })}
                    </button>
                  )}
                </div>
                <ul className="sv-list">
                  {shownAccounts.map((u) => (
                    <li key={u.fid}>
                      <button type="button" className="sv-hit" onClick={() => openProfile(u.fid >= 2 ** 32 ? 'hypersnap' : 'farcaster', u.fid)}>
                        {u.pfp ? <img className="sv-pfp" src={u.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="sv-pfp">🐈</span>}
                        <span className="sv-hit-text">
                          <b>
                            {u.display || (u.username ? `@${u.username}` : `fid ${u.fid}`)}
                            <TabbyBadge fid={u.fid} />
                          </b>
                          <small>{u.username ? `@${u.username}` : t('Hypersnap account · fid {fid}', { fid: u.fid })}</small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {channels.length > 0 && (
              <section className="sv-section" aria-label={t('Channels')}>
                <div className="sv-section-head">
                  <h3>{t('Channels')}</h3>
                </div>
                <ul className="sv-list">
                  {channels.map((c) => (
                    <li key={c.id}>
                      <button type="button" className="sv-hit" onClick={() => openChannel(c.id)}>
                        {c.image ? <img className="sv-pfp sv-ch-pfp" src={c.image} alt="" referrerPolicy="no-referrer" /> : <span className="sv-pfp sv-ch-pfp">📺</span>}
                        <span className="sv-hit-text">
                          <b>/{c.id}</b>
                          <small>
                            {c.name && c.name.toLowerCase() !== c.id ? c.name : ''}
                            {c.name && c.name.toLowerCase() !== c.id && c.followers ? ' · ' : ''}
                            {c.followers ? `${formatCount(c.followers)} ${t('followers')}` : ''}
                          </small>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            <section className="sv-section sv-casts-section" aria-label={t('Casts')}>
              <div className="sv-section-head">
                <h3>{t('Casts')}</h3>
                {canSaveAsTab && (
                  <button type="button" className="btn-quiet small" onClick={() => onAddTab(trimmed)}>
                    {t('＋ Add as tab')}
                  </button>
                )}
              </div>

              {(isHandleOnly || isChannelOnly) && !searchedQuery && !loadingCasts ? (
                <div className="sv-cast-prompt">
                  <button type="button" className="btn-quiet small" onClick={() => runCastSearch(trimmed)}>
                    {t('Search casts for "{q}"', { q: trimmed })}
                  </button>
                </div>
              ) : loadingCasts ? (
                <p className="hint sv-status">{t('Searching casts…')}</p>
              ) : castError ? (
                <p className="hint sv-status">{castError}</p>
              ) : visibleCasts.length > 0 ? (
                <div className="sv-casts">
                  {visibleCasts.map((cast) => (
                    <CastCard key={cast.hash} cast={cast} onMute={onMute} />
                  ))}
                  {nextCursor && (
                    <div className="sv-more">
                      <button type="button" className="btn-quiet small" disabled={loadingMore} onClick={loadMore}>
                        {loadingMore ? t('Loading…') : t('Load more')}
                      </button>
                    </div>
                  )}
                </div>
              ) : searchedQuery ? (
                <p className="hint sv-status">{t('No matching casts found.')}</p>
              ) : !loadingEntities && accounts.length === 0 && channels.length === 0 ? (
                <p className="hint sv-status">{t('Type at least 2 characters or press Enter to search casts.')}</p>
              ) : null}
            </section>
          </>
        )}
      </div>
    </Window>
  );
}
