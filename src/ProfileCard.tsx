// Hover a name or picture to see who someone is: bio, follower counts, and quick actions.
// Only on devices that can hover (phones skip it rather than fighting taps).
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { type Network, type ProfileCard as Card, getProfileCard } from './api';
import { useProfile } from './CastCard';
import { openTip } from './tips';
import { useWrite } from './account';

const canHover = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches;
const count = (n: number | null) => (n === null ? '–' : n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function ProfileHover({ network, fid, onMute, children }: { network: Network; fid: number; onMute: () => void; children: ReactNode }) {
  // The card is drawn on top of the page (the cast header clips anything inside it), under the name
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const enter = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const r = anchor.current?.getBoundingClientRect();
      if (r) setAt({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 296)) });
    }, 450); // a beat, so passing the mouse over doesn't flash cards
  };
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAt(null), 200); // time to move onto the card
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!at) return;
    const close = () => setAt(null); // scrolling moves the name away from the card
    window.addEventListener('scroll', close, true);
    return () => window.removeEventListener('scroll', close, true);
  }, [at]);
  if (!canHover) return <>{children}</>;
  return (
    <span className="profile-hover" ref={anchor} onMouseEnter={enter} onMouseLeave={leave}>
      {children}
      {at &&
        createPortal(
          <div style={{ position: 'fixed', top: at.top, left: at.left, zIndex: 50 }} onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={leave}>
            <ProfileCard network={network} fid={fid} onMute={onMute} />
          </div>,
          document.body,
        )}
    </span>
  );
}

function ProfileCard({ network, fid, onMute }: { network: Network; fid: number; onMute: () => void }) {
  const p = useProfile(network, fid);
  const [card, setCard] = useState<Card | null | undefined>(undefined);
  const { accounts } = useWrite();
  const me = Object.values(accounts).some((a) => a?.fid === fid);
  useEffect(() => {
    getProfileCard(fid).then(setCard);
  }, [fid]);
  const link = p?.username ? `https://farcaster.xyz/${p.username}` : `https://quilcast.com/u/${fid}`;
  return (
    <div className="profile-card" role="dialog" aria-label="Profile" onClick={(e) => e.stopPropagation()}>
      <div className="profile-card-top">
        {p?.pfp ? <img src={p.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="profile-card-pfp">🐈</span>}
        <div>
          <b>{p?.display || p?.username || `fid ${fid}`}</b>
          {p?.username && <span className="handle">@{p.username}</span>}
        </div>
      </div>
      {card === undefined && <p className="hint">…</p>}
      {card?.bio && <p className="profile-card-bio">{card.bio}</p>}
      {card && (
        <p className="profile-card-counts">
          <b>{count(card.following)}</b> following · <b>{count(card.followers)}</b> followers
        </p>
      )}
      <div className="profile-card-actions">
        <a className="btn-quiet small" href={link} target="_blank" rel="noreferrer noopener">
          Profile ↗
        </a>
        {!me && (
          <button className="btn-quiet small" onClick={() => openTip(fid)}>
            🐾 Tip
          </button>
        )}
        {!me && (
          <button
            className="btn-quiet small"
            onClick={() => {
              const who = p?.username ? `@${p.username}` : `fid ${fid}`;
              if (confirm(`Mute ${who}? Their casts will be hidden in every feed.`)) onMute();
            }}
          >
            Mute
          </button>
        )}
      </div>
    </div>
  );
}
