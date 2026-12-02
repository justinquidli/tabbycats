import { useEffect, useState } from 'react';
import type { Channel } from './store';

// Search Farcaster channels (via TabbyCats' Worker) and pick one
export function ChannelPicker({ onPick }: { onPick: (c: Channel) => void }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState<Channel[]>([]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      fetch(`/api/channels?q=${encodeURIComponent(q)}`)
        .then((r) => (r.ok ? r.json() : []))
        .then((list: Channel[]) => live && setResults(list))
        .catch(() => {});
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);
  return (
    <div className="channel-picker">
      <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search channels, e.g. memes" aria-label="Search channels" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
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
        {!results.length && <li className="hint">No channels found.</li>}
      </ul>
    </div>
  );
}
