// GIF search for the composer. Results are Tenor GIFs, attached by link: nothing is uploaded.
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';

export interface Gif {
  id: string;
  url: string;
  preview: string;
  title: string;
  ratio: number;
}

async function searchGifs(q: string, pos = ''): Promise<{ items: Gif[]; next: string }> {
  const res = await fetch(`/api/gifs?${new URLSearchParams({ q, ...(pos ? { pos } : {}) })}`).catch(() => null);
  const data = await res?.json().catch(() => null);
  if (!res?.ok || !Array.isArray(data?.items)) throw new Error(data?.error ?? t("GIFs aren't available right now"));
  return data;
}

export function GifPicker({ onPick, onClose }: { onPick: (g: Gif) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState<Gif[]>([]);
  const [next, setNext] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | string>('loading');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);

  // Trending to start; search once you pause typing
  useEffect(() => {
    let live = true;
    setStatus('loading');
    const timer = setTimeout(
      () =>
        searchGifs(q.trim()).then(
          (d) => {
            if (!live) return;
            setItems(d.items);
            setNext(d.next);
            setStatus('ready');
          },
          (e) => live && setStatus((e as Error).message),
        ),
      q ? 400 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [q]);

  const more = () => {
    setStatus('loading');
    searchGifs(q.trim(), next).then(
      (d) => {
        setItems((old) => [...old, ...d.items.filter((g) => !old.some((o) => o.id === g.id))]);
        setNext(d.next);
        setStatus('ready');
      },
      (e) => setStatus((e as Error).message),
    );
  };

  return (
    <div className="gif-picker" onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onClose())}>
      <input
        ref={input}
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={t('Search GIFs')}
        aria-label={t('Search GIFs')}
        maxLength={100}
      />
      {/* The scroll box is separate from the columns: a height limit on the columns themselves
          makes the browser add more columns sideways instead of scrolling down */}
      <div className="gif-scroll">
        <div className="gif-grid">
          {items.map((g) => (
            <button key={g.id} title={g.title} aria-label={g.title} onClick={() => onPick(g)} style={{ aspectRatio: `1 / ${g.ratio}` }}>
              <img src={g.preview} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      </div>
      <div className="gif-foot">
        {status === 'loading' && <span className="hint">{t('Fetching GIFs…')}</span>}
        {status !== 'loading' && status !== 'ready' && <span className="error">{status}</span>}
        {status === 'ready' && !items.length && <span className="hint">{t('No GIFs for that. Try another word.')}</span>}
        {status === 'ready' && next && (
          <button className="chip" onClick={more}>
            {t('More')}
          </button>
        )}
        <span className="hint gif-credit">{t('via Tenor')}</span>
      </div>
    </div>
  );
}
