import { createContext, useContext, useEffect, useState } from 'react';
import type { Channel } from './store';
import { t } from './i18n';

// ── Channels as places: "/costco" in a cast opens the channel's window (like a profile), the
// composer suggests channels after "/", and tabbycats.party/ch/costco links open the same window.

export interface ChannelInfo extends Channel {
  followers?: number;
}

/** "/costco" (in a cast, or as a link): open its window */
export const openChannel = (id: string) => window.dispatchEvent(new CustomEvent('tabbycats:channel', { detail: id.toLowerCase() }));
export const channelLink = (id: string) => `https://tabbycats.party/ch/${id}`;

const infos = new Map<string, Promise<ChannelInfo | null>>();
/** One channel by its id, or null if there's no such channel */
export function getChannel(id: string): Promise<ChannelInfo | null> {
  const key = id.toLowerCase();
  let p = infos.get(key);
  if (!p) {
    p = fetch(`/api/channels?id=${encodeURIComponent(key)}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    infos.set(key, p);
  }
  return p;
}

// Which "/names" in casts are real channels. Asked in small batches as casts appear, and remembered
// for this visit, so only real channels turn into links (not "and/or" or "1/2").
const known = new Map<string, boolean>();
const asking = new Set<string>();
const waiting = new Set<() => void>();
let batch: ReturnType<typeof setTimeout> | undefined;
function ask(ids: string[]) {
  let added = false;
  for (const id of ids) if (!known.has(id) && !asking.has(id)) (asking.add(id), (added = true));
  if (!added || batch) return;
  batch = setTimeout(async () => {
    batch = undefined;
    const now = [...asking].slice(0, 40);
    now.forEach((id) => asking.delete(id));
    const real = new Set<string>(await fetch(`/api/channels?ids=${now.join(',')}`).then((r) => (r.ok ? r.json() : [])).catch(() => []));
    now.forEach((id) => known.set(id, real.has(id)));
    waiting.forEach((w) => w());
    if (asking.size) ask([]);
  }, 150);
}
export function useRealChannels(ids: string[]): Set<string> {
  const key = ids.join(',');
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!ids.length) return;
    const w = () => redraw((n) => n + 1);
    waiting.add(w);
    ask(ids);
    return () => {
      waiting.delete(w);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return new Set(ids.filter((id) => known.get(id)));
}

/** Channel suggestions for "/" in the composer */
export function useChannelSuggestions(query: string | null): ChannelInfo[] {
  const [list, setList] = useState<ChannelInfo[]>([]);
  useEffect(() => {
    if (!query) return setList([]);
    let live = true;
    const timer = setTimeout(() => {
      fetch(`/api/channels?q=${encodeURIComponent(query)}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((l: ChannelInfo[]) => live && setList(l.slice(0, 6)))
        .catch(() => {});
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);
  return list;
}

/** "/costco" right before the cursor (the start of a word): the channel being typed */
export function channelAt(text: string, caret: number): { start: number; query: string } | null {
  const m = text.slice(0, caret).match(/(^|\s)\/([a-z0-9][a-z0-9-]{0,31})$/i);
  if (!m) return null;
  return { start: caret - m[2].length - 1, query: m[2] };
}

// Search Farcaster channels (via TabbyCats' Worker) and pick one
export function ChannelPicker({ onPick }: { onPick: (c: Channel) => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Channel[]>([]);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      fetch(`/api/channels?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((list: Channel[]) => live && setResults(list))
        .catch(() => {});
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);
  return (
    <div className="channel-picker">
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search channels, e.g. memes')} aria-label={t('Search channels')} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <ul>
        {results.map((c) => (
          <li key={c.id}>
            <button onClick={() => onPick(c)}>
              {c.image ? <img src={c.image} alt="" referrerPolicy="no-referrer" /> : <span className="mention-dot">📺</span>}
              <b>/{c.id}</b>
              {c.name && c.name.toLowerCase() !== c.id && <span>{c.name}</span>}
            </button>
          </li>
        ))}
        {!results.length && <li className="hint">{t('No channels found.')}</li>}
      </ul>
    </div>
  );
}

// ── A cast's channel, shown as "/base" in its header (tap: the channel's window) ──
// Nearly every channel's URL ends in its name (farcaster.xyz/~/channel/memes, or the older
// warpcast.com one), read right here. A few use another URL (/base is onchainsummer.xyz, /memes an NFT
// address): those are asked of the Worker in small batches and remembered for this visit.
const CHANNEL_URL = /^https:\/\/(?:www\.)?(?:warpcast\.com|farcaster\.xyz)\/~\/channel\/([a-z0-9][a-z0-9-]{0,31})\/?$/i;
const byUrl = new Map<string, string | null>(); // URL → channel name (null: not a channel)
const askingUrls = new Set<string>();
const waitingUrls = new Set<() => void>();
let urlBatch: ReturnType<typeof setTimeout> | undefined;
function askUrl(u: string) {
  if (byUrl.has(u) || askingUrls.has(u)) return;
  askingUrls.add(u);
  if (urlBatch) return;
  urlBatch = setTimeout(async () => {
    urlBatch = undefined;
    const now = [...askingUrls].slice(0, 20);
    now.forEach((x) => askingUrls.delete(x));
    const qs = now.map((x) => `url=${encodeURIComponent(x)}`).join('&');
    const found: Record<string, string> = await fetch(`/api/channels?${qs}`)
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    now.forEach((x) => byUrl.set(x, typeof found[x] === 'string' ? found[x] : null));
    waitingUrls.forEach((w) => w());
    if (askingUrls.size) {
      const next = [...askingUrls][0];
      askingUrls.delete(next);
      askUrl(next);
    }
  }, 150);
}
function useChannelOf(url: string | undefined): string | null {
  const direct = url?.match(CHANNEL_URL)?.[1]?.toLowerCase();
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!url || direct || byUrl.has(url)) return;
    const w = () => byUrl.has(url) && redraw((n) => n + 1);
    waitingUrls.add(w);
    askUrl(url);
    return () => {
      waitingUrls.delete(w);
    };
  }, [url, direct]);
  return direct ?? (url ? byUrl.get(url) ?? null : null);
}

/** The channel a tab shows: its casts don't each repeat "/memes" */
export const InChannel = createContext<string | undefined>(undefined);

export function ChannelLabel({ url }: { url?: string }) {
  const id = useChannelOf(url);
  const here = useContext(InChannel);
  if (!url || !id || url === here) return null;
  return (
    <button
      className="cast-channel"
      title={t('Cast in /{id}. Tap to open the channel.', { id })}
      onClick={(e) => {
        e.stopPropagation();
        openChannel(id);
      }}
    >
      /{id}
    </button>
  );
}
