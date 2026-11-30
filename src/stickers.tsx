// Stickers (community draft: farcaster-sticker-pack v1 + the draft 0.2 "#sticker=v1" marker).
// A sticker is an ordinary image embed whose link ends in #sticker=v1, so every app shows it;
// apps that know the marker show it small and frameless. Nothing is installed by default:
// people add packs from the public directory (in its own order) or by pasting a pack link.
// Packs live only in this browser. Accusation stickers (a pack's "charges", like the Network
// Code pack's) are grouped under their own NSFNS heading: not safe for Network School.
import { useEffect, useMemo, useRef, useState } from 'react';

const STORE = 'tabbycats:stickers';
// Our own pack: the one pack that comes installed (removable like any other). Served from this
// site, so it's read directly rather than through the Worker.
export const TABBYCATS_PACK = 'https://tabbycats.party/stickers/tabbycats/pack.json';

export interface Sticker {
  id: string;
  name: string;
  alt: string;
  url: string;
  tags: string[];
  rule?: { code: string; title: string };
}
export interface Pack {
  manifestUrl: string;
  id: string;
  name: string;
  description: string;
  author: { name: string; url: string | null } | null;
  stickers: Sticker[];
}
interface DirectoryPack {
  name: string;
  manifestUrl: string;
  author: string;
}

const loadPacks = (): Pack[] => {
  try {
    const d = JSON.parse(localStorage.getItem(STORE) ?? '[]');
    return Array.isArray(d) ? d : [];
  } catch {
    return [];
  }
};
const savePacks = (packs: Pack[]) => localStorage.setItem(STORE, JSON.stringify(packs));

async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(path);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'Something went wrong. Try again.');
  return d as T;
}
const fetchPack = async (url: string): Promise<Pack> => {
  if (url !== TABBYCATS_PACK) return getJson<Pack>(`/api/stickers/pack?url=${encodeURIComponent(url)}`);
  const d = await getJson<Pack & { stickers: (Sticker & { url: string })[] }>('/stickers/tabbycats/pack.json');
  return { manifestUrl: TABBYCATS_PACK, id: d.id, name: d.name, description: d.description, author: d.author, stickers: d.stickers.map(({ id, name, alt, url, tags }) => ({ id, name, alt, url, tags })) };
};
const firstTime = () => localStorage.getItem(STORE) === null;

// A pack's own labels say which stickers accuse someone: rule codes other than commendations
// (G1–G7, AG1–AG3 in the Network Code pack)
const isCharge = (s: Sticker) => !!s.rule?.code && !/^A?G\d/i.test(s.rule.code);

// The embed link: the image plus the sticker marker, and the pack so others can add it
export function stickerEmbed(sticker: Sticker, pack: Pack): string {
  const fragment = new URLSearchParams({ sticker: 'v1', pack: pack.manifestUrl, id: sticker.id }).toString();
  const full = `${sticker.url}#${fragment}`;
  return new TextEncoder().encode(full).length <= 256 ? full : `${sticker.url}#sticker=v1`; // the draft's size limit
}

// Is this embed a sticker? (draft 0.2 marker in the link's fragment)
export const isStickerUrl = (url: string) => {
  const hash = url.indexOf('#');
  return hash > 0 && new URLSearchParams(url.slice(hash + 1)).get('sticker') === 'v1';
};

export function StickerPicker({ onPick, onClose }: { onPick: (sticker: Sticker, pack: Pack) => void; onClose: () => void }) {
  const [packs, setPacks] = useState(loadPacks);
  const [view, setView] = useState<'mine' | 'browse'>(packs.length || firstTime() ? 'mine' : 'browse');
  const [q, setQ] = useState('');
  const store = (next: Pack[]) => (savePacks(next), setPacks(next));

  // Refresh installed packs quietly (creators add stickers; old links keep working)
  useEffect(() => {
    let live = true;
    if (firstTime()) fetchPack(TABBYCATS_PACK).then((p) => live && store([p]), () => live && (store([]), setView('browse')));
    else
      Promise.all(loadPacks().map((p) => fetchPack(p.manifestUrl).catch(() => p))).then((fresh) => {
        if (!live) return;
        // Merge into what's installed now: packs added or removed meanwhile stay that way
        const byUrl = new Map(fresh.map((p) => [p.manifestUrl, p]));
        store(loadPacks().map((p) => byUrl.get(p.manifestUrl) ?? p));
      });
    return () => {
      live = false;
    };
  }, []);

  const add = (p: Pack) => store([...packs.filter((x) => x.manifestUrl !== p.manifestUrl), p]);
  const remove = (url: string) => store(packs.filter((x) => x.manifestUrl !== url));

  return (
    <div className="sticker-picker">
      <div className="sticker-tabs">
        <button className={view === 'mine' ? 'on' : ''} onClick={() => setView('mine')}>
          My stickers
        </button>
        <button className={view === 'browse' ? 'on' : ''} onClick={() => setView('browse')}>
          Browse packs
        </button>
        {view === 'mine' && packs.length > 0 && (
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search stickers" aria-label="Search stickers" />
        )}
        <button className="sticker-close" aria-label="Close stickers" onClick={onClose}>
          ×
        </button>
      </div>
      {view === 'mine' ? <Mine packs={packs} q={q} onPick={onPick} onBrowse={() => setView('browse')} /> : <Browse installed={packs} onAdd={add} onRemove={remove} />}
    </div>
  );
}

function Mine({ packs, q, onPick, onBrowse }: { packs: Pack[]; q: string; onPick: (s: Sticker, p: Pack) => void; onBrowse: () => void }) {
  const query = q.trim().toLowerCase();
  const match = (s: Sticker) => !query || [s.name, ...s.tags, s.rule?.title ?? '', s.rule?.code ?? ''].some((t) => t.toLowerCase().includes(query));
  if (!packs.length)
    return (
      <div className="sticker-empty">
        <p>{firstTime() ? 'Loading stickers…' : 'No sticker packs yet.'}</p>
        <button className="btn-quiet" onClick={onBrowse}>
          Browse packs
        </button>
      </div>
    );
  const grid = (list: Sticker[], pack: Pack) => (
    <div className="sticker-grid">
      {list.map((s) => (
        <button key={s.id} title={s.rule ? `${s.name} (${s.rule.code}: ${s.rule.title})` : s.name} onClick={() => onPick(s, pack)}>
          <img src={s.url} alt={s.alt} loading="lazy" referrerPolicy="no-referrer" />
        </button>
      ))}
    </div>
  );
  let shown = 0;
  return (
    <div className="sticker-body">
      {packs.map((pack) => {
        const list = pack.stickers.filter(match);
        if (!list.length) return null;
        shown += list.length;
        const charges = list.filter(isCharge);
        const rest = list.filter((s) => !isCharge(s));
        return (
          <section key={pack.manifestUrl} className="sticker-pack">
            <h4>{pack.name}</h4>
            {rest.length > 0 && grid(rest, pack)}
            {charges.length > 0 && (
              <>
                <h5 title="Not safe for Network School">NSFNS</h5>
                {grid(charges, pack)}
              </>
            )}
          </section>
        );
      })}
      {!shown && <p className="sticker-empty">No stickers match “{q}”.</p>}
    </div>
  );
}

function Browse({ installed, onAdd, onRemove }: { installed: Pack[]; onAdd: (p: Pack) => void; onRemove: (url: string) => void }) {
  const [dir, setDir] = useState<DirectoryPack[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [link, setLink] = useState('');
  const have = useMemo(() => new Set(installed.map((p) => p.manifestUrl)), [installed]);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getJson<{ packs: DirectoryPack[] }>('/api/stickers').then(
      (d) => setDir(d.packs),
      (e) => setError((e as Error).message),
    );
  }, []);

  const install = async (url: string) => {
    setBusy(url);
    setError('');
    try {
      onAdd(await fetchPack(url));
      setLink('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };

  // Ours first (it's not in the public directory), then the directory, then any you added by link
  const ours = { name: 'TabbyCats', manifestUrl: TABBYCATS_PACK, author: 'TabbyCats' };
  const extra = installed.filter((p) => p.manifestUrl !== TABBYCATS_PACK && !dir?.some((d) => d.manifestUrl === p.manifestUrl));
  return (
    <div className="sticker-body">
      <p className="hint">Packs from the public sticker directory, in its order. Add any you like; they're saved on this device only.</p>
      {!dir && !error && <p className="hint">Loading packs…</p>}
      <ul className="sticker-dir">
        {[ours, ...(dir ?? []), ...extra.map((p) => ({ name: p.name, manifestUrl: p.manifestUrl, author: p.author?.name ?? '' }))].map((p) => (
          <li key={p.manifestUrl}>
            <div>
              <b>{p.name}</b>
              {p.author && <span className="hint"> by {p.author}</span>}
            </div>
            {have.has(p.manifestUrl) ? (
              <button className="btn-quiet small" onClick={() => onRemove(p.manifestUrl)}>
                Remove
              </button>
            ) : (
              <button className="btn small" disabled={busy === p.manifestUrl} onClick={() => install(p.manifestUrl)}>
                {busy === p.manifestUrl ? 'Adding…' : 'Add'}
              </button>
            )}
          </li>
        ))}
      </ul>
      <form
        className="inline-form sticker-link"
        onSubmit={(e) => {
          e.preventDefault();
          if (link.trim()) install(link.trim());
        }}
      >
        <input ref={input} value={link} onChange={(e) => setLink(e.target.value)} placeholder="Or paste a sticker pack link" aria-label="Sticker pack link" />
        <button className="btn">Add</button>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
