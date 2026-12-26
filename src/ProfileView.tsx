// A person's profile inside TabbyCats: their header, then their casts (or casts and replies) as a
// feed you can scroll and engage with, and a button to keep them as a tab, with their picture as
// the tab's icon. Opened from Profile on a profile card.
import { TabbyBadge } from './badges';
import { useEffect, useMemo, useState } from 'react';
import { type Network, type ProfileCard as Card, getProfileCard } from './api';
import { BioText, useProfile } from './CastCard';
import { ColumnView } from './Column';
import { TipButton } from './treat';
import { type Column, newId } from './store';
import { FollowButton, FollowsYou } from './follow';
import { Window } from './Window';
import { locale, t } from './i18n';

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
  const p = useProfile(network, fid);
  const [card, setCard] = useState<Card | null | undefined>(undefined);
  const [replies, setReplies] = useState(false);
  useEffect(() => {
    getProfileCard(fid).then(setCard);
  }, [fid]);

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
    <Window label={t("{name}'s profile", { name })} className="profile-view" onClose={onClose} onBack={onBack} behind={behind}>
        {onBack && (
          <button className="pv-back" onClick={onBack}>
            ‹ {backLabel ?? t('Back')}
          </button>
        )}
        <header className="pv-head">
          {p?.pfp ? <img className="pv-pfp" src={p.pfp} alt="" referrerPolicy="no-referrer" /> : <span className="pv-pfp">🐈</span>}
          <div className="pv-who">
            <h2>
              {name}
              <TabbyBadge fid={fid} />
            </h2>
            {p?.username && <span className="handle">@{p.username}</span>}
            {card && (
              <p className="pv-counts">
                {locale === 'ko' ? (
                  <>
                    {t('following')} <b>{count(card.following)}</b> · {t('followers')} <b>{count(card.followers)}</b>
                  </>
                ) : (
                  <>
                    <b>{count(card.following)}</b> {t('following')} · <b>{count(card.followers)}</b> {t('followers')}
                  </>
                )}
                <FollowsYou fid={fid} />
              </p>
            )}
          </div>
        </header>
        {(card?.bio || p?.bio) && (
          <p className="pv-bio">
            <BioText text={card?.bio || p!.bio!} network={network} hover />
          </p>
        )}
        <div className="pv-actions">
          <div className="switch small" role="radiogroup" aria-label={t('Show')}>
            <button role="radio" aria-checked={!replies} className={replies ? '' : 'on'} onClick={() => setReplies(false)}>
              {t('Casts')}
            </button>
            <button role="radio" aria-checked={replies} className={replies ? 'on' : ''} onClick={() => setReplies(true)}>
              {t('Casts & replies')}
            </button>
          </div>
          <FollowButton fid={fid} className="btn small" />
          <TipButton className="btn-quiet small" fid={fid} />
          <a className="btn-quiet small" href={link} target="_blank" rel="noreferrer noopener">
            {t('Open in another app ↗')}
          </a>
          <button className="btn small" disabled={hasTab} onClick={() => onAddTab({ ...col, id: newId() })}>
            {hasTab ? t('On your board ✓') : t('Add as tab')}
          </button>
        </div>
        <div className="pv-feed">
          <ColumnView preview col={col} index={0} count={1} justAdded={false} muted={muted} onMute={onMute} onChange={() => {}} onRemove={() => {}} onMove={() => {}} />
        </div>
    </Window>
  );
}
