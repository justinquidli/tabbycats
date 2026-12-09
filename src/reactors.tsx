// Who liked and who recast a cast: a quiet "12 likes · 3 recasts" under the cast a thread is about,
// each opening the list of accounts (from both networks, newest first; tap one for their profile).
import { useEffect, useState } from 'react';
import { type Cast, type Network, getReactions } from './api';
import { useProfile } from './CastCard';
import { Window } from './Window';
import { t } from './i18n';

type Kind = 'like' | 'recast';
const netFor = (fid: number, fallback: Network): Network => (fid >= 2 ** 32 ? 'hypersnap' : fallback);

export function ReactedBy({ cast, likes, recasts }: { cast: Cast; likes: number; recasts: number }) {
  const [open, setOpen] = useState<Kind | null>(null);
  if (!likes && !recasts) return null;
  return (
    <div className="reacted-by">
      {likes > 0 && (
        <button className="link" onClick={(e) => (e.stopPropagation(), setOpen('like'))}>
          {likes === 1 ? t('1 like') : t('{n} likes', { n: likes.toLocaleString() })}
        </button>
      )}
      {likes > 0 && recasts > 0 && <span aria-hidden="true"> · </span>}
      {recasts > 0 && (
        <button className="link" onClick={(e) => (e.stopPropagation(), setOpen('recast'))}>
          {recasts === 1 ? t('1 recast') : t('{n} recasts', { n: recasts.toLocaleString() })}
        </button>
      )}
      {open && <ReactedByWindow cast={cast} kind={open} total={open === 'like' ? likes : recasts} onKind={setOpen} onClose={() => setOpen(null)} />}
    </div>
  );
}

function ReactedByWindow({ cast, kind, total, onKind, onClose }: { cast: Cast; kind: Kind; total: number; onKind: (k: Kind) => void; onClose: () => void }) {
  const [all, setAll] = useState<{ kind: Kind; fid: number; ts: number }[] | null>(null);
  useEffect(() => {
    let live = true;
    // Both networks: a reaction made on either shows up (the same account once, its latest)
    const nets: Network[] = cast.fid >= 2 ** 32 ? ['hypersnap'] : ['farcaster', 'hypersnap'];
    Promise.all(nets.map((n) => getReactions(n, { fid: cast.fid, hash: cast.hash }).catch(() => []))).then((lists) => {
      if (!live) return;
      const best = new Map<string, { kind: Kind; fid: number; ts: number }>();
      for (const r of lists.flat()) {
        const k = `${r.kind}:${r.fid}`;
        if (!best.has(k) || best.get(k)!.ts < r.ts) best.set(k, r);
      }
      setAll([...best.values()].sort((a, b) => b.ts - a.ts));
    });
    return () => {
      live = false;
    };
  }, [cast.fid, cast.hash]);
  const shown = (all ?? []).filter((r) => r.kind === kind);
  return (
    <Window label={kind === 'like' ? t('Liked by') : t('Recast by')} className="reacted-window" onClose={onClose}>
      <div className="switch small" role="tablist">
        {(['like', 'recast'] as const).map((k) => (
          <button key={k} role="tab" aria-selected={k === kind} className={k === kind ? 'on' : ''} onClick={() => onKind(k)}>
            {k === 'like' ? t('Likes') : t('Recasts')}
          </button>
        ))}
      </div>
      {!all ? (
        <p className="hint">{t('Loading…')}</p>
      ) : !shown.length ? (
        <p className="hint">{t('Nobody yet.')}</p>
      ) : (
        <ul className="reacted-list">
          {shown.map((r) => (
            <Reactor key={r.fid} fid={r.fid} network={netFor(r.fid, cast.network)} />
          ))}
        </ul>
      )}
      {all && shown.length > 0 && total > shown.length && <p className="hint">{t('and {n} more', { n: (total - shown.length).toLocaleString() })}</p>}
    </Window>
  );
}

function Reactor({ fid, network }: { fid: number; network: Network }) {
  const p = useProfile(network, fid);
  return (
    <li>
      <button onClick={() => window.dispatchEvent(new CustomEvent('tabbycats:profile', { detail: { network, fid } }))}>
        {p?.pfp ? <img src={p.pfp} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="reacted-pfp">🐈</span>}
        <span className="reacted-name">
          <b>{p?.display || p?.username || `fid ${fid}`}</b>
          {p?.username && <span>@{p.username}</span>}
        </span>
      </button>
    </li>
  );
}
