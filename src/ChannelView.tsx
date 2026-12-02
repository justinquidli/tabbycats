// A channel inside TabbyCats, like a profile: its header, then its casts as a feed you can scroll and
// engage with, and a button to keep it as a tab. Opened by tapping "/costco" in a cast, or from a
// tabbycats.party/ch/costco link.
import { useEffect, useMemo, useState } from 'react';
import { ColumnView } from './Column';
import { type ChannelInfo, channelLink, getChannel } from './channels';
import { type Column, newId } from './store';
import { useLayer } from './layers';

const count = (n?: number) => (n === undefined ? '' : n >= 10000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function ChannelView({
  id,
  muted,
  onMute,
  onAddTab,
  hasTab,
  onBack,
  backLabel,
  behind,
  onClose,
}: {
  id: string;
  muted: Set<string>;
  onMute: (fid: number, username?: string) => void;
  onAddTab: (col: Column) => void;
  hasTab: (url: string) => boolean; // already on your board
  onBack?: () => void;
  backLabel?: string;
  behind?: boolean; // another window is showing over it: stay loaded, out of sight
  onClose: () => void;
}) {
  const layer = useLayer();
  const [info, setInfo] = useState<ChannelInfo | null | undefined>(undefined);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    getChannel(id).then(setInfo);
  }, [id]);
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

  const col: Column | null = useMemo(
    () =>
      info
        ? { id: `channel-${info.id}`, source: 'combined', kind: 'channel', name: info.name || `/${info.id}`, emoji: '📺', channel: { id: info.id, name: info.name, url: info.url, image: info.image } }
        : null,
    [info],
  );
  const share = async () => {
    const url = channelLink(id);
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) return await navigator.share({ title: `/${id}`, url });
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* closed the share sheet */
    }
  };
  const onBoard = !!info && hasTab(info.url);

  return (
    <div className="modal-backdrop" style={{ zIndex: layer.z, display: behind ? 'none' : undefined }} onClick={onClose}>
      <div className="modal profile-view channel-view" role="dialog" aria-modal="true" aria-label={`/${id}`} onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
        {onBack && (
          <button className="pv-back" onClick={onBack}>
            ‹ {backLabel ?? 'Back'}
          </button>
        )}
        <header className="pv-head">
          {info?.image ? <img className="pv-pfp channel-pfp" src={info.image} alt="" referrerPolicy="no-referrer" /> : <span className="pv-pfp channel-pfp">📺</span>}
          <div className="pv-who">
            <h2>/{id}</h2>
            {info?.name && info.name.toLowerCase() !== id && <span className="handle">{info.name}</span>}
            {!!info?.followers && (
              <p className="pv-counts">
                <b>{count(info.followers)}</b> followers
              </p>
            )}
          </div>
        </header>
        {info === null ? (
          <p className="hint">There's no channel called /{id}.</p>
        ) : (
          <>
            <div className="pv-actions">
              <button className="btn-quiet small" onClick={share} disabled={!info}>
                {copied ? 'Link copied ✓' : 'Share'}
              </button>
              <a className="btn-quiet small" href={`https://farcaster.xyz/~/channel/${id}`} target="_blank" rel="noreferrer noopener">
                Open in another app ↗
              </a>
              <button className="btn small" disabled={!col || onBoard} onClick={() => col && onAddTab({ ...col, id: newId() })}>
                {onBoard ? 'On your board ✓' : 'Add as tab'}
              </button>
            </div>
            <div className="pv-feed">
              {col ? (
                <ColumnView preview col={col} index={0} count={1} justAdded={false} muted={muted} onMute={onMute} onChange={() => {}} onRemove={() => {}} onMove={() => {}} />
              ) : (
                <p className="hint">Loading /{id}…</p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
