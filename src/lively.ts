// Lively now: the casts people are talking about right now. Each row is the cast a conversation
// hangs off; what ranks it is fresh activity on it: replies, quotes, likes and recasts, the newest
// counting most. Everything comes from the live feed (both networks), so nothing is made up and
// nothing extra is stored. The order is redrawn every 45 seconds, not on every new reply, so the
// list doesn't jump around under your thumb.
import { useEffect, useRef, useState } from 'react';
import { type Cast, type Network, getCast } from './api';
import { reactionHeat } from './firehose';

export interface Buzz {
  replies: number;
  quotes: number;
  likes: number; // likes and recasts
  people: number; // distinct accounts replying or quoting
  last: number; // ms, newest activity
}

const WINDOW = 60 * 60_000; // activity in the last hour
const HALF_LIFE = 20 * 60_000; // activity 20 minutes old counts half
const REDRAW = 45_000;
const TOP = 30;

const decay = (age: number) => Math.pow(0.5, age / HALF_LIFE);

interface Pile {
  id: { fid: number; hash: string };
  network: Network;
  score: number;
  buzz: Buzz;
  who: Set<number>;
}

function rank(casts: Cast[], removed: Set<string>): Pile[] {
  const now = Date.now();
  const piles = new Map<string, Pile>();
  const pile = (network: Network, id: { fid: number; hash: string }) => {
    let p = piles.get(id.hash);
    if (!p) piles.set(id.hash, (p = { id, network, score: 0, who: new Set(), buzz: { replies: 0, quotes: 0, likes: 0, people: 0, last: 0 } }));
    return p;
  };
  for (const c of casts) {
    const age = now - c.ts;
    if (age > WINDOW) continue;
    if (removed.has(c.hash)) continue;
    const targets: { id: { fid: number; hash: string }; quote: boolean }[] = [];
    if (c.parent) targets.push({ id: c.parent, quote: false });
    for (const e of c.embeds) if (e.castId) targets.push({ id: e.castId, quote: true });
    for (const t of targets) {
      if (t.id.fid === c.fid && !t.quote) continue; // someone threading their own cast isn't a conversation
      const p = pile(c.network, t.id);
      if (t.quote) p.buzz.quotes++;
      else p.buzz.replies++;
      p.who.add(c.fid);
      p.score += 1.0 * decay(age);
      p.buzz.last = Math.max(p.buzz.last, c.ts);
    }
  }
  for (const [hash, h] of reactionHeat()) {
    const age = now - h.last;
    if (age > WINDOW) continue;
    const p = piles.get(hash);
    if (!p) continue; // likes alone don't make a conversation, but they warm one up
    p.buzz.likes += h.n;
    p.score += 0.25 * h.n * decay(age);
    p.buzz.last = Math.max(p.buzz.last, h.last);
  }
  return [...piles.values()]
    .filter((p) => p.who.size >= 2 && !removed.has(p.id.hash)) // at least two people talking
    .map((p) => ((p.buzz.people = p.who.size), p))
    .sort((a, b) => b.score - a.score)
    .slice(0, TOP);
}

/** Casts with the most going on right now, and what's going on with each. */
export function useLively(on: boolean, casts: Cast[], removed: Set<string>) {
  const [list, setList] = useState<Cast[]>([]);
  const [buzz, setBuzz] = useState<Map<string, Buzz>>(new Map());
  const [loading, setLoading] = useState(false);
  const known = useRef(new Map<string, Cast | null>()); // conversation starters already fetched
  const latest = useRef({ casts, removed });
  latest.current = { casts, removed };
  const ready = casts.length > 0;

  useEffect(() => {
    if (!on || !ready) return;
    let alive = true;
    const draw = async () => {
      const { casts, removed } = latest.current;
      const piles = rank(casts, removed);
      const inFeed = new Map(casts.map((c) => [c.hash, c]));
      await Promise.all(
        piles.map(async (p) => {
          if (known.current.has(p.id.hash)) return;
          const c = inFeed.get(p.id.hash) ?? (await getCast(p.network, p.id).catch(() => null)) ?? (await getCast(p.network === 'farcaster' ? 'hypersnap' : 'farcaster', p.id).catch(() => null));
          known.current.set(p.id.hash, c);
        }),
      );
      if (!alive) return 0;
      const rows = piles.flatMap((p) => {
        const c = known.current.get(p.id.hash);
        return c ? [{ c, b: p.buzz }] : [];
      });
      setList(rows.map((r) => r.c));
      setBuzz(new Map(rows.map((r) => [r.c.hash, r.b])));
      setLoading(false);
      return rows.length;
    };
    setLoading(true);
    // Redraw every 45s; until there's something to show, check every 5s (the live feed is still
    // filling in the last half hour)
    let timer: ReturnType<typeof setTimeout>;
    const loop = async () => {
      const shown = await draw();
      if (alive) timer = setTimeout(loop, shown ? REDRAW : 5000);
    };
    timer = setTimeout(loop, 1500);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [on, ready]);

  return { list, buzz, loading };
}

const ago = (ms: number) => {
  const m = Math.round((Date.now() - ms) / 60_000);
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.round(m / 60)}h ago`;
};

/** "💬 6 replies · 2 quotes · ❤️ 9 · last 2m ago" */
export function buzzLine(b: Buzz) {
  const parts = [
    b.replies ? `💬 ${b.replies} ${b.replies === 1 ? 'reply' : 'replies'}` : '',
    b.quotes ? `${b.quotes} ${b.quotes === 1 ? 'quote' : 'quotes'}` : '',
    b.likes ? `❤️ ${b.likes}` : '',
    `last ${ago(b.last)}`,
  ];
  return parts.filter(Boolean).join(' · ');
}
