// Hover a name or picture to see who someone is: bio, follower counts, and quick actions.
// Only on devices that can hover (phones skip it rather than fighting taps).
import { TabbyBadge } from './badges';
import { openProfile } from './ProfileView';
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type Network, type ProfileCard as Card, getProfileCard, peekProfileCard } from './api';
import { BioText, useProfile } from './CastCard';
import { openTip } from './treat';
import { useWrite } from './account';
import { FollowButton, FollowsYou } from './follow';
import { locale, t } from './i18n';

const canHover = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
const count = (n: number | null) => (n === null ? '–' : n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

// Mute from a card that has no feed handler (e.g. a mention): App listens for this
export const muteAccount = (network: Network, fid: number, username?: string) => window.dispatchEvent(new CustomEvent('tabbycats:mute', { detail: { network, fid, username } }));

type Placement = { top: number; bottom?: undefined } | { top?: undefined; bottom: number };

// A name, picture or @mention: tap or click opens the person's profile inside TabbyCats; on devices
// that can hover, resting on it also shows a quick card (who they are, Treat, Mute)
export function ProfileHover({ network, fid, onMute, children }: { network: Network; fid: number; onMute?: () => void; children: ReactNode }) {
  // The card is drawn on top of the page (the cast header clips anything inside it), under
  // the name; above it instead when the card wouldn't fit below (near the bottom of the screen)
  const [at, setAt] = useState<{ top: number; above: number; left: number } | null>(null);
  const [pos, setPos] = useState<Placement | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const enter = () => {
    clearTimeout(timer.current);
    if (card.current) return; // already open: keep it open without re-triggering placement
    timer.current = setTimeout(() => {
      if (!anchor.current?.matches(':hover')) return;
      const r = anchor.current.getBoundingClientRect();
      setAt({ top: r.bottom + 6, above: r.top - 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 316)) });
    }, 450); // a beat, so passing the mouse over doesn't flash cards
  };
  const leave = (e?: MouseEvent) => {
    clearTimeout(timer.current);
    const next = e?.relatedTarget;
    if (next instanceof Node && (anchor.current?.contains(next) || card.current?.contains(next))) return;
    timer.current = setTimeout(() => {
      if (anchor.current?.matches(':hover') || card.current?.matches(':hover')) return;
      setAt(null);
    }, 200); // time to move onto the card
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  // Opening a profile, channel, or hashtag feed closes any hover card
  useEffect(() => {
    const close = () => setAt(null);
    window.addEventListener('tabbycats:profile', close);
    window.addEventListener('tabbycats:channel', close);
    window.addEventListener('tabbycats:hashtag', close);
    return () => {
      window.removeEventListener('tabbycats:profile', close);
      window.removeEventListener('tabbycats:channel', close);
      window.removeEventListener('tabbycats:hashtag', close);
    };
  }, []);
  // Place it once its height is known, and again as it fills in (the profile loads after it opens).
  // Pin the bottom edge when above the anchor so loading bio/counts grows upward instead of over the pointer.
  useLayoutEffect(() => {
    if (!at) {
      setPos(null);
      return;
    }
    const el = card.current;
    if (!el) return;
    const place = () => {
      const h = el.offsetHeight;
      const vh = window.innerHeight;
      const belowRoom = vh - 8 - at.top;
      const aboveRoom = at.above - 8;
      const next: Placement =
        h <= belowRoom ? { top: at.top } : h <= aboveRoom ? { bottom: vh - at.above } : aboveRoom >= belowRoom ? { top: 8 } : { bottom: 8 };
      setPos((prev) => (prev && prev.top === next.top && prev.bottom === next.bottom ? prev : next));
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => ro.disconnect();
  }, [at]);
  useEffect(() => {
    if (!at) return;
    // Scrolling moves the name: the card follows it while you're still pointing at the name or the card,
    // and closes once the name has gone out from under the pointer. A trackpad keeps scrolling a little
    // after you stop (momentum, the bounce at the end of a list), which used to close or flicker the card.
    const close = (e: Event) => {
      if (card.current?.contains(e.target as Node)) return; // scrolling inside the card itself
      const r = anchor.current?.getBoundingClientRect();
      const left = r ? Math.max(8, Math.min(r.left, window.innerWidth - 316)) : 0;
      if (r && Math.abs(r.bottom + 6 - at.top) <= 4 && Math.abs(left - at.left) <= 4) return; // didn't really move
      const pointing = anchor.current?.matches(':hover') || card.current?.matches(':hover');
      if (r && pointing) {
        clearTimeout(timer.current);
        setAt({ top: r.bottom + 6, above: r.top - 6, left });
      } else setAt(null);
    };
    const outside = (e: PointerEvent) => {
      if (!card.current?.contains(e.target as Node) && !anchor.current?.contains(e.target as Node)) setAt(null);
    };
    window.addEventListener('scroll', close, true);
    document.addEventListener('pointerdown', outside, true);
    return () => {
      window.removeEventListener('scroll', close, true);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [at]);
  return (
    <span
      className="profile-hover"
      ref={anchor}
      onMouseEnter={canHover ? enter : undefined}
      onMouseLeave={canHover ? leave : undefined}
      onClick={(e) => {
        e.stopPropagation();
        clearTimeout(timer.current);
        openProfile(network, fid);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        openProfile(network, fid);
      }}
    >
      {children}
      {at &&
        createPortal(
          <div
            ref={card}
            style={{ position: 'fixed', left: at.left, zIndex: 50, ...(pos ?? { top: at.top, visibility: 'hidden' }) }}
            onMouseEnter={() => clearTimeout(timer.current)}
            onMouseLeave={canHover ? leave : undefined}
          >
            <ProfileCard network={network} fid={fid} onMute={onMute} />
          </div>,
          document.body,
        )}
    </span>
  );
}

function ProfileCard({ network, fid, onMute }: { network: Network; fid: number; onMute?: () => void }) {
  const p = useProfile(network, fid);
  const [card, setCard] = useState<Card | null | undefined>(() => peekProfileCard(fid));
  const { accounts } = useWrite();
  const me = Object.values(accounts).some((a) => a?.fid === fid);
  useEffect(() => {
    let live = true;
    const cached = peekProfileCard(fid);
    if (cached !== undefined) {
      setCard(cached);
      return;
    }
    setCard(undefined);
    getProfileCard(fid).then((c) => live && setCard(c));
    return () => {
      live = false;
    };
  }, [fid]);
  const link = p?.username ? `https://farcaster.xyz/${p.username}` : `https://quilcast.com/u/${fid}`;
  return (
    <div className="profile-card" role="dialog" aria-label={t('Profile')} onClick={(e) => e.stopPropagation()}>
      <div className="profile-card-top">
        {p?.pfp ? <img src={p.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="profile-card-pfp">🐈</span>}
        <div className="profile-card-who">
          <b>
            {p?.display || p?.username || `fid ${fid}`}
            <TabbyBadge fid={fid} />
          </b>
          {p?.username && <span className="handle">@{p.username}</span>}
          <FollowsYou fid={fid} quiet />
        </div>
      </div>
      {card === undefined && !p?.bio && <p className="hint">…</p>}
      {(card?.bio || p?.bio) && (
        <p className="profile-card-bio">
          <BioText text={card?.bio || p!.bio!} network={network} />
        </p>
      )}
      {/* Follow sits with the counts, so the name and handle get the card's full width */}
      <div className="profile-card-follow">
        {card && (
          <p className="profile-card-counts">
            {locale === 'ko' ? (
              <>
                {t('following')} <b>{count(card.following)}</b> · {card.followers === 1 ? t('follower') : t('followers')} <b>{count(card.followers)}</b>
              </>
            ) : (
              <>
                <b>{count(card.following)}</b> {t('following')} · <b>{count(card.followers)}</b> {card.followers === 1 ? t('follower') : t('followers')}
              </>
            )}
          </p>
        )}
        <FollowButton fid={fid} className="btn small" />
      </div>
      <div className="profile-card-links">
        <a
          href={link}
          target="_blank"
          rel="noreferrer noopener"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey) return; // still opens their page elsewhere
            e.preventDefault();
            openProfile(network, fid);
          }}
        >
          {t('Profile')}
        </a>
        {!me && <button onClick={() => openTip(fid)}>🐟 {t('Treat')}</button>}
        {!me && (
          <button
            className="mute-link"
            onClick={() => {
              const who = p?.username ? `@${p.username}` : `fid ${fid}`;
              if (confirm(t('Mute {who}? Their casts will be hidden in every feed.', { who }))) (onMute ? onMute() : muteAccount(network, fid, p?.username));
            }}
          >
            {t('Mute')}
          </button>
        )}
      </div>
    </div>
  );
}
