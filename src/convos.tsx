// Conversations in a tab (trial: on with tabbycats.party/?convos, off with ?convos=off; kept on this
// device, so the desktop app picks it up from a browser window).
// Replies from a tab's accounts are gathered under the cast they answer, shown once, with the replies
// beneath it. The conversation sits where its newest reply is, so it rises again when the tab's accounts
// reply, and sinks when they stop. A cast that isn't in the tab itself is shown as context, marked.
// Grouped: replies to a cast that's in the tab, and two or more of the tab's casts answering the same
// cast from outside it. A lone reply to a cast outside the tab stays a plain reply ("↳ replying to").
// A reply to a reply keeps its "replying to" line, so it's clear who it answers.
import { useEffect, useState } from 'react';
import type { Cast, CastId, Network } from './api';
import { CastCard, findCast } from './CastCard';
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

// The cast a conversation answers, when it's not in the tab (looked up once per session)
const found = new Map<string, Cast | null>();
function useParent(g: Convo) {
  const [c, setC] = useState<Cast | null | undefined>(g.head ?? found.get(g.key));
  useEffect(() => {
    if (g.head || found.has(g.key)) return void setC(g.head ?? found.get(g.key));
    let live = true;
    findCast(g.parent, g.network).then((x) => {
      found.set(g.key, x);
      if (live) setC(x);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [g.key, g.head]); // (the tab regroups as casts arrive: same conversation, new object)
  return c;
}

const SHOWN = 3; // replies showing at first (the newest), the rest a tap away

// members: the tab's accounts, when it has a set list of them (Following, Favorites, lists). A cast from
// one of them can still be missing (older than what the tab loaded), so "not in this tab" is said only
// when its author isn't one of them; otherwise, and in tabs without a set list, just "shown for context".
export function ConvoCard({ g, onMute, members }: { g: Convo; onMute: (fid: number, username?: string) => void; members?: Set<number> }) {
  const parent = useParent(g);
  const [all, setAll] = useState(false);
  const n = g.replies.length;
  const visible = (all ? g.replies : g.replies.slice(0, SHOWN)).slice().reverse(); // read top to bottom
  return (
    <div className="convo">
      {!g.head && parent && <div className="convo-context">{members && !members.has(parent.fid) ? t('Not in this tab, shown for context') : t('Shown for context')}</div>}
      {parent ? <CastCard cast={parent} onMute={onMute} /> : <p className="convo-note">{parent === null ? t("The cast these reply to was deleted or can't be found.") : t('Loading the conversation…')}</p>}
      <div className="convo-replies">
        <div className="convo-count">💬 {t(n === 1 ? '1 reply from this tab' : '{n} replies from this tab', { n })}</div>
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
