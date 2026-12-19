// Conversations in a tab (trial: on with tabbycats.party/?convos, off with ?convos=off; kept on this
// device, so the desktop app picks it up from a browser window).
// Replies from a tab's accounts are gathered under the cast they answer, shown once, with the replies
// beneath it. The conversation sits where its newest reply is, so it rises again when the tab's accounts
// reply, and sinks when they stop. The replies lead: the cast they answer is a short line above them.
// Grouped: replies to a cast that's in the tab, and two or more of the tab's casts answering the same
// cast from outside it. A lone reply to a cast outside the tab stays a plain reply ("↳ replying to").
// A reply to a reply keeps its "replying to" line, so it's clear who it answers.
import { useEffect, useState } from 'react';
import { type Cast, type CastId, type Network, getProfile } from './api';
import { CastCard, lookupCast, useProfile } from './CastCard';
import { openThread } from './ThreadView';
import { t } from './i18n';

const KEY = 'tabbycats:convos';
export const convosOn = (() => {
  try {
    const q = new URLSearchParams(location.search);
    if (q.has('convos')) {
      if (q.get('convos') === 'off') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, '1');
      q.delete('convos');
      history.replaceState(null, '', location.pathname + (q.toString() ? `?${q}` : '') + location.hash);
    }
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
})();

export interface Convo {
  convo: true;
  key: string; // the hash of the cast it all answers
  parent: CastId;
  network: Network; // where to look that cast up first
  head?: Cast; // that cast, when it's in the tab
  replies: Cast[]; // newest first; deeper replies (to a reply) included
}
export type Item = Cast | Convo;
export const isConvo = (i: Item): i is Convo => 'convo' in i;

/** The tab's casts (newest first) with replies gathered into conversations, each where its newest cast is.
 *  A reply belongs to the conversation of the highest cast above it that's in the tab (so a back-and-forth
 *  stays one conversation); when that cast is itself a reply to something outside the tab, the outside
 *  cast is what they gather under. */
export function gather(casts: Cast[]): Item[] {
  const byHash = new Map(casts.map((c) => [c.hash, c]));
  const up = (c: Cast) => (c.parent && !c.chain ? byHash.get(c.parent.hash) : undefined); // an article's parts stay with it
  const keyOf = new Map<string, { key: string; head?: Cast; parent: CastId; network: Network }>();
  const size = new Map<string, number>();
  for (const c of casts) {
    let top = c;
    for (let i = 0, next = up(top); next && i < 50; i++, next = up(top)) top = next;
    const outside = top.parent && !top.chain ? top.parent : undefined;
    const k = outside ? { key: outside.hash, parent: outside, network: top.network } : { key: top.hash, head: top, parent: { fid: top.fid, hash: top.hash }, network: top.network };
    keyOf.set(c.hash, k);
    size.set(k.key, (size.get(k.key) ?? 0) + 1);
  }
  // A cast in the tab with replies under it, or two or more of the tab's casts answering one outside cast
  const grouped = (k: { key: string; head?: Cast }) => (size.get(k.key) ?? 0) >= 2;
  const made = new Map<string, Convo>();
  const out: Item[] = [];
  for (const c of casts) {
    const k = keyOf.get(c.hash)!;
    if (!grouped(k)) {
      out.push(c);
      continue;
    }
    let g = made.get(k.key);
    if (!g) {
      g = { convo: true, key: k.key, parent: k.parent, network: k.network, head: k.head, replies: [] };
      made.set(k.key, g);
      out.push(g); // first seen = its newest cast, so this is its place
    }
    if (c !== k.head) g.replies.push(c);
  }
  return out;
}

// The cast a conversation answers, when it's not in the tab (looked up once per session; transient errors aren't cached)
const found = new Map<string, Cast | null>();
type ParentState = { status: 'loading' } | { status: 'ok'; cast: Cast } | { status: 'missing' } | { status: 'error' };
function useParent(g: Convo): ParentState & { retry: () => void } {
  const initial = (): ParentState => {
    if (g.head) return { status: 'ok', cast: g.head };
    if (found.has(g.key)) {
      const c = found.get(g.key);
      return c ? { status: 'ok', cast: c } : { status: 'missing' };
    }
    return { status: 'loading' };
  };
  const [state, setState] = useState<ParentState>(initial);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (g.head) return void setState({ status: 'ok', cast: g.head });
    if (found.has(g.key)) {
      const c = found.get(g.key);
      return void setState(c ? { status: 'ok', cast: c } : { status: 'missing' });
    }
    let live = true;
    setState({ status: 'loading' });
    lookupCast(g.parent, g.network).then((r) => {
      if (r.status === 'ok') found.set(g.key, r.cast);
      else if (r.status === 'missing') found.set(g.key, null);
      if (live) setState(r);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.key, g.head, attempt]); // (the tab regroups as casts arrive: same conversation, new object)
  return { ...state, retry: () => setAttempt((n) => n + 1) };
}

const SHOWN = 2; // replies showing at first (the newest), the rest a tap away

// The cast the replies answer, as a short line above them: who, and the start of what they said (no
// pictures or buttons; tap to read it in the thread). The replies are what the tab is about, so they lead.
function Context({ cast }: { cast: Cast }) {
  const p = useProfile(cast.network, cast.fid);
  const [text, setText] = useState(cast.mentions.length ? '' : cast.text);
  useEffect(() => {
    if (!cast.mentions.length) return setText(cast.text);
    let live = true;
    // @mentions written in, like the cast shows them
    Promise.all(cast.mentions.map((fid) => getProfile(cast.network, fid).then((x) => `@${x.username ?? fid}`, () => `@${fid}`))).then((names) => {
      const bytes = new TextEncoder().encode(cast.text);
      const dec = new TextDecoder();
      let out = '';
      let last = 0;
      cast.mentionsPositions.forEach((pos, i) => {
        out += dec.decode(bytes.slice(last, pos)) + names[i];
        last = pos;
      });
      if (live) setText(out + dec.decode(bytes.slice(last)));
    });
    return () => {
      live = false;
    };
  }, [cast]);
  const said = text.trim() || (cast.embeds.length ? t('(a photo or link)') : '');
  return (
    <button className="convo-ctx" onClick={(e) => (e.stopPropagation(), openThread(cast))} title={t('Open this cast')}>
      {p?.pfp ? <img className="convo-ctx-pfp" src={p.pfp} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="convo-ctx-pfp">🐈</span>}
      <span className="convo-ctx-body">
        <b>{p?.display || p?.username || `fid ${cast.fid}`}</b>
        {p?.username && <span className="handle"> @{p.username}</span>}
        <span className="convo-ctx-text">{said}</span>
      </span>
    </button>
  );
}

export function ConvoCard({ g, onMute }: { g: Convo; onMute: (fid: number, username?: string) => void }) {
  const parent = useParent(g);
  const [all, setAll] = useState(false);
  const n = g.replies.length;
  const visible = (all ? g.replies : g.replies.slice(0, SHOWN)).slice().reverse(); // read top to bottom
  return (
    <div className="convo">
      {parent.status === 'ok' ? (
        <Context cast={parent.cast} />
      ) : parent.status === 'error' ? (
        <p className="convo-note">
          {t("Couldn't load the cast these reply to.")}{' '}
          <button className="link" onClick={parent.retry}>
            {t('Try again')}
          </button>
        </p>
      ) : (
        <p className="convo-note">{parent.status === 'missing' ? t("The cast these reply to was deleted or can't be found.") : t('Loading the conversation…')}</p>
      )}
      <div className="convo-replies">
        {!all && n > SHOWN && (
          <button className="link convo-more" onClick={() => setAll(true)}>
            {t(n - SHOWN === 1 ? 'Show 1 earlier reply' : 'Show {n} earlier replies', { n: n - SHOWN })}
          </button>
        )}
        {visible.map((r) => (
          <CastCard key={r.hash} cast={r} onMute={onMute} under={r.parent?.hash === g.key} />
        ))}
      </div>
    </div>
  );
}
