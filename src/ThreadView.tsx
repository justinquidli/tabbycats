// A whole conversation in one place: the cast it started from, every reply down to this one, this
// one, then the replies to it. Each cast is full size (reply, like, recast, quote, treat). Thread on
// any reply re-centres on it, so any branch can be followed; Back steps out again.
import { useEffect, useRef, useState } from 'react';
import { type Cast, type Network, getReplies } from './api';
import { CastCard, findCast } from './CastCard';
import { mergeByHash } from './sources';
import { Window } from './Window';
import { t } from './i18n';

export const openThread = (cast: Cast) => window.dispatchEvent(new CustomEvent('tabbycats:thread', { detail: cast }));

const MAX_UP = 40; // how far up a long chain to climb

export function ThreadView({
  cast,
  muted,
  onMute,
  onBack,
  backLabel,
  behind,
  onClose,
  invite,
}: {
  cast: Cast;
  muted: Set<string>;
  onMute: (fid: number, username?: string) => void;
  onBack?: () => void; // when you came here from another thread or a profile
  backLabel?: string;
  behind?: boolean; // another window is showing over it: stay loaded, out of sight
  onClose: () => void;
  invite?: () => void; // signed out and arrived by a shared cast link: an invitation to sign in and join in
}) {
  const [above, setAbove] = useState<Cast[]>([]); // oldest first
  const [climbing, setClimbing] = useState(!!cast.parent);
  const [missing, setMissing] = useState(false); // an earlier cast was deleted or can't be found
  const [replies, setReplies] = useState<Cast[] | null>(null);
  const focus = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // Climb to the start of the conversation, one cast at a time (the view fills in as it goes)
  useEffect(() => {
    let live = true;
    setAbove([]);
    setMissing(false);
    setClimbing(!!cast.parent);
    (async () => {
      let next = cast.parent;
      for (let i = 0; next && i < MAX_UP && live; i++) {
        const c = await findCast(next, cast.network);
        if (!live) return;
        if (!c) {
          setMissing(true);
          break;
        }
        setAbove((a) => [c, ...a]);
        next = c.parent;
      }
      if (live) setClimbing(false);
    })();
    return () => {
      live = false;
    };
  }, [cast.hash, cast.network, cast.parent]);

  // Replies to this cast, from both networks, in the order they were written
  useEffect(() => {
    let live = true;
    setReplies(null);
    Promise.all((['farcaster', 'hypersnap'] as Network[]).map((n) => getReplies(n, { fid: cast.fid, hash: cast.hash }, 100).then((casts) => ({ network: n, casts }), () => ({ network: n, casts: [] as Cast[] })))).then(
      (lists) => live && setReplies(mergeByHash(lists).sort((a, b) => a.ts - b.ts)),
    );
    return () => {
      live = false;
    };
  }, [cast.hash, cast.fid]);

  // Keep this cast in view while earlier ones load in above it, until you scroll yourself
  const moved = useRef(false);
  useEffect(() => {
    moved.current = false;
  }, [cast.hash]);
  useEffect(() => {
    if (!moved.current) focus.current?.scrollIntoView({ block: 'start' });
  }, [above.length, cast.hash]);

  const hidden = (c: Cast) => muted.has(`farcaster:${c.fid}`) || muted.has(`hypersnap:${c.fid}`);
  // An article's later parts are shown inside it, not again as replies
  const shownReplies = (replies ?? []).filter((c) => !hidden(c) && c.chain?.root?.hash !== cast.hash);

  return (
    <Window label={t('Thread')} className="thread-view" onClose={onClose} onBack={onBack} behind={behind} closeButton={false}>
        <header className="tv-head">
          {onBack ? (
            <button className="tv-back" onClick={onBack} aria-label={backLabel != null ? t('Back to {where}', { where: backLabel }) : t('Back to the last window')}>
              ‹ {backLabel ?? t('Back')}
            </button>
          ) : (
            <span />
          )}
          <h2>{t('Thread')}</h2>
          <button className="modal-close" aria-label={t('Close')} onClick={onClose}>
            ×
          </button>
        </header>
        <div className="tv-scroll" ref={scroller} onWheel={() => (moved.current = true)} onTouchMove={() => (moved.current = true)}>
          {climbing && <p className="tv-note">{t('Finding the start of the conversation…')}</p>}
          {missing && <p className="tv-note">{t("An earlier cast in this thread was deleted or can't be found.")}</p>}
          {above.map((c) => (
            <div key={c.hash} className="tv-above">
              {hidden(c) ? <p className="tv-note">{t('A cast from an account you muted')}</p> : <CastCard cast={c} onMute={onMute} inThread branch shownBelow={1} />}
            </div>
          ))}
          <div className="tv-focus" ref={focus}>
            <CastCard cast={cast} onMute={onMute} inThread />
          </div>
          {invite && (
            <div className="tv-invite">
              <span>{t('Join the conversation: sign in to reply, like and treat right here, on Farcaster and Hypersnap.')}</span>
              <button className="btn small" onClick={invite}>
                {t('Sign in')}
              </button>
            </div>
          )}
          <div className="tv-replies-head">{replies === null ? t('Loading replies…') : shownReplies.length ? t(shownReplies.length === 1 ? '{n} reply' : '{n} replies', { n: shownReplies.length }) : t('No replies yet')}</div>
          {shownReplies.map((c) => (
            <CastCard key={c.hash} cast={c} onMute={onMute} inThread branch />
          ))}
        </div>
    </Window>
  );
}
