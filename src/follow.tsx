import { useEffect, useState } from 'react';
import { type Network, follows } from './api';
import { type Account, useWrite } from './account';
import { follow, targetsFor } from './write';
import { FIRST_NATIVE_FID } from './sources';
import { t } from './i18n';

// Following: who follows whom, and a Follow button. Follows are signed in this browser like likes.
// The button flips straight away and flips back if the network says no.

// Hypersnap keys from before follows were added can't follow (they were made for casts and
// reactions only). Farcaster sign-in keys can do anything an app can.
const canFollow = (a: Account) => a.follow === true || !a.expiresAt;

type Rel = { iFollow: boolean; followsMe: boolean };
const known = new Map<string, Rel>(); // me→them on a network, so cards don't flicker or ask twice

function useMe(target: number) {
  const { accounts } = useWrite();
  // Native Hypersnap accounts only exist there; for everyone else Farcaster's graph comes first
  const net: Network | undefined =
    target >= FIRST_NATIVE_FID ? (accounts.hypersnap ? 'hypersnap' : undefined) : accounts.farcaster ? 'farcaster' : accounts.hypersnap ? 'hypersnap' : undefined;
  const me = net ? accounts[net] : undefined;
  return { accounts, net, me };
}

export function useFollow(target: number) {
  const { accounts, net, me } = useMe(target);
  const key = me && net ? `${net}:${me.fid}:${target}` : '';
  const [rel, setRel] = useState<Rel | undefined>(() => known.get(key));
  useEffect(() => {
    setRel(known.get(key));
    if (!key || !me || !net || me.fid === target) return;
    let live = true;
    Promise.all([follows(net, me.fid, target), follows(net, target, me.fid)]).then(([iFollow, followsMe]) => {
      const r = { iFollow, followsMe };
      known.set(key, r);
      if (live) setRel(r);
    });
    return () => {
      live = false;
    };
  }, [key, me, net, target]);
  const set = (r: Rel) => (known.set(key, r), setRel(r));
  return { accounts, net, me, rel, set, self: !!me && me.fid === target };
}

/** "Follows you", when they do (whether you follow them back shows on the Follow button) */
export function FollowsYou({ fid, quiet }: { fid: number; quiet?: boolean }) {
  const { rel, self } = useFollow(fid);
  if (self || !rel?.followsMe) return null;
  return <span className={quiet ? 'follows-you-quiet' : 'follows-you'}>{t('Follows you')}</span>;
}

export function FollowButton({ fid, className = 'btn-quiet small' }: { fid: number; className?: string }) {
  const { accounts, me, rel, set, self } = useFollow(fid);
  const { signIn } = useWrite();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [hover, setHover] = useState(false);
  const [pop, setPop] = useState(false); // a little bounce when you follow
  const [fresh, setFresh] = useState(false); // just tapped: no "Unfollow" until the pointer leaves
  if (!me || self || !rel) return null;
  const toggle = async () => {
    if (busy) return;
    // Send from every network you're signed in to as this account (only where it exists), with keys that can follow
    const nets: Network[] = fid >= FIRST_NATIVE_FID ? ['hypersnap'] : ['farcaster', 'hypersnap'];
    const targets = targetsFor(accounts, nets).filter((tg) => canFollow(tg.account as Account));
    if (!targets.length) {
      setNote(t('Sign in to Hypersnap again to follow: your key from before can only cast and react.'));
      return signIn('hypersnap', 'follow');
    }
    const on = !rel.iFollow;
    const before = rel;
    set({ ...rel, iFollow: on });
    setFresh(true);
    if (on) (setPop(true), setTimeout(() => setPop(false), 600));
    setBusy(true);
    setNote('');
    try {
      await follow(targets, fid, on);
    } catch (e) {
      set(before);
      setNote((e as Error).message || t("Couldn't do that. Try again."));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        className={`${className} follow-btn${rel.iFollow ? ' on' : ''}${pop ? ' pop' : ''}`}
        onClick={toggle}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => (setHover(false), setFresh(false))}
        aria-pressed={rel.iFollow}
      >
        {rel.iFollow ? (hover && !fresh ? t('Unfollow') : t('Following')) : rel.followsMe ? t('Follow back') : t('Follow')}
      </button>
      {note && <span className="follow-note">{note}</span>}
    </>
  );
}
