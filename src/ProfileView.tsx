// A person's profile inside TabbyCats: their header, then their casts (or casts and replies) as a
// feed you can scroll and engage with, and a button to keep them as a tab, with their picture as
// the tab's icon. Opened from Profile on a profile card.
import { useEffect, useMemo, useState } from 'react';
import { type Network, type ProfileCard as Card, getProfileCard } from './api';
import { useProfile } from './CastCard';
import { ColumnView } from './Column';
import { TipButton } from './tips';
import { type Column, newId } from './store';
import { useLayer } from './layers';
import { FollowButton, FollowsYou } from './follow';

export const openProfile = (network: Network, fid: number) => window.dispatchEvent(new CustomEvent('tabbycats:profile', { detail: { network, fid } }));

const count = (n: number | null) => (n === null ? '–' : n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function ProfileView({
  network,
  fid,
  muted,
  onMute,
  onAddTab,
  hasTab,
  onBack,
  backLabel,
  behind,
  onClose,
}: {
  network: Network;
  fid: number;
  muted: Set<string>;
  onMute: (fid: number, username?: string) => void;
  onAddTab: (col: Column) => void;
  hasTab: boolean; // already on your board
  onBack?: () => void; // back to the thread or profile you came from
  backLabel?: string;
  behind?: boolean; // another window is showing over it: stay loaded, out of sight
  onClose: () => void;
}) {
  const layer = useLayer();
  const p = useProfile(network, fid);
  const [card, setCard] = useState<Card | null | undefined>(undefined);
  const [replies, setReplies] = useState(false);
  useEffect(() => {
    getProfileCard(fid).then(setCard);
  }, [fid]);
  useEffect(() => {
    // Escape steps back when there's somewhere to go back to, otherwise closes
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !layer.isTop()) return;
      e.stopImmediatePropagation();
      (onBack ?? onClose)();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [layer, onBack, onClose]);

  const name = p?.display || (p?.username ? `@${p.username}` : `fid ${fid}`);
  // Their feed is a custom feed with just them in it, so casts behave exactly as in any tab
  const col: Column = useMemo(
    () => ({
      id: `profile-${fid}`,
      source: 'combined',
      kind: 'list',
      name,
      emoji: '👤',
      ...(p?.pfp ? { icon: p.pfp } : {}),
      members: [{ fid, username: p?.username ?? p?.display }],
      hideReplies: !replies,
    }),
    [fid, name, p?.pfp, p?.username, p?.display, replies],
  );
  const link = p?.username ? `https://farcaster.xyz/${p.username}` : `https://quilcast.com/u/${fid}`; // same as the profile card

  return (
    <div className="modal-backdrop" style={{ zIndex: layer.z, display: behind ? 'none' : undefined }} onClick={onClose}>
      <div className="modal profile-view" role="dialog" aria-modal="true" aria-label={`${name}'s profile`} onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        {onBack && (
          <button className="pv-back" onClick={onBack}>
            ‹ {backLabel ?? 'Back'}
          </button>
        )}
        <header className="pv-head">
          {p?.pfp ? <img className="pv-pfp" src={p.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="pv-pfp">🐈</span>}
          <div className="pv-who">
            <h2>{name}</h2>
            {p?.username && <span className="handle">@{p.username}</span>}
            {card && (
              <p className="pv-counts">
                <b>{count(card.following)}</b> following · <b>{count(card.followers)}</b> followers
                <FollowsYou fid={fid} />
              </p>
            )}
          </div>
        </header>
        {card?.bio && <p className="pv-bio">{card.bio}</p>}
        <div className="pv-actions">
          <div className="switch small" role="radiogroup" aria-label="Show">
            <button role="radio" aria-checked={!replies} className={replies ? '' : 'on'} onClick={() => setReplies(false)}>
              Casts
            </button>
            <button role="radio" aria-checked={replies} className={replies ? 'on' : ''} onClick={() => setReplies(true)}>
              Casts & replies
            </button>
          </div>
          <FollowButton fid={fid} className="btn small" />
          <TipButton className="btn-quiet small" fid={fid} />
          <a className="btn-quiet small" href={link} target="_blank" rel="noreferrer noopener">
            Open in another app ↗
          </a>
          <button className="btn small" disabled={hasTab} onClick={() => onAddTab({ ...col, id: newId() })}>
            {hasTab ? 'On your board ✓' : 'Add as tab'}
          </button>
        </div>
        <div className="pv-feed">
          <ColumnView preview col={col} index={0} count={1} justAdded={false} muted={muted} onMute={onMute} onChange={() => {}} onRemove={() => {}} onMove={() => {}} />
        </div>
      </div>
    </div>
  );
}
