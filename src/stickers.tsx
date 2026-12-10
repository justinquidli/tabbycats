// Stickers (community draft: farcaster-sticker-pack v1 + the draft 0.2 "#sticker=v1" marker).
// A sticker is an ordinary image embed whose link ends in #sticker=v1, so every app shows it;
// apps that know the marker show it small and frameless. Nothing is installed by default:
// people add packs from the public directory (in its own order) or by pasting a pack link.
// Packs live only in this browser. Accusation stickers (a pack's "charges", like the Network
// Code pack's) are grouped under their own NSFNS heading: not safe for Network School.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { t } from './i18n';
import { Window } from './Window';
import { ProfileHover } from './ProfileCard';
import { resolveHandle } from './api';
import { usePackWeek } from './stickeruse';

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
  author: { name: string; url: string | null; fid?: number } | null;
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
  const r = await fetch(path, { cache: 'no-cache' }); // check for a newer copy each time (packs gain stickers)
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || t('Something went wrong. Try again.'));
  return d as T;
}
const fetchPack = async (url: string): Promise<Pack> => {
  if (url !== TABBYCATS_PACK) return getJson<Pack>(`/api/stickers/pack?url=${encodeURIComponent(url)}`);
  const d = await getJson<Pack & { stickers: (Sticker & { url: string })[] }>('/stickers/tabbycats/pack.json');
  return { manifestUrl: TABBYCATS_PACK, id: d.id, name: d.name, description: d.description, author: d.author, stickers: d.stickers.map(({ id, name, alt, url, tags }) => ({ id, name, alt, url, tags })) };
};
const firstTime = () => localStorage.getItem(STORE) === null;

// Moving a board to another device brings its sticker packs: only their links travel, and each
// pack is fetched fresh here (through the same checks as pasting a pack link).
export const packUrls = (): string[] => loadPacks().map((p) => p.manifestUrl);
export async function addPacks(urls: string[]): Promise<number> {
  const have = loadPacks();
  const missing = urls.filter((u) => !have.some((p) => p.manifestUrl === u));
  const got = (await Promise.all(missing.map((u) => fetchPack(u).catch(() => null)))).filter((p): p is Pack => !!p);
  if (!got.length) return 0;
  const byUrl = new Map([...have, ...got].map((p) => [p.manifestUrl, p]));
  // the other device's order first, then any packs only this device had
  savePacks([...urls.flatMap((u) => byUrl.get(u) ?? []), ...have.filter((p) => !urls.includes(p.manifestUrl))]);
  return got.length;
}

// A pack's own labels say which stickers accuse someone: rule codes other than commendations
// (G1–G7, AG1–AG3 in the Network Code pack)
const isCharge = (s: Sticker) => !!s.rule?.code && !/^A?G\d/i.test(s.rule.code);

// The embed link: the image plus the sticker marker, and the pack so others can add it
export function stickerEmbed(sticker: Sticker, pack: Pack): string {
  // Quilcast stickers go out exactly as Quilcast sends them (it recognizes its own links; TabbyCats does too)
  if (/^https:\/\/quilcast\.com\/st\//.test(sticker.url)) return sticker.url;
  const fragment = new URLSearchParams({ sticker: 'v1', pack: pack.manifestUrl, id: sticker.id }).toString();
  const full = `${sticker.url}#${fragment}`;
  return new TextEncoder().encode(full).length <= 256 ? full : `${sticker.url}#sticker=v1`; // the draft's size limit
}

// Is this embed a sticker? (draft 0.2 marker in the link's fragment)
// Quilcast stickers: quilcast.com/st/<pack>/<sticker>.webp (Quilcast's own format, no marker)
const QUILCAST_STICKER = /^https:\/\/quilcast\.com\/st\/([A-Za-z0-9_-]{4,32})\/[0-9a-f]{8,64}\.webp(?:[?#].*)?$/;
const quilcastPackOf = (url: string) => {
  const id = url.match(QUILCAST_STICKER)?.[1];
  return id ? `https://quilcast.com/api/stickers/pack/${id}` : null;
};

// The pack a sticker embed points to (draft 0.2 puts it in the fragment; Quilcast in the path), if any
export const stickerPackOf = (url: string): string | null => {
  const quilcast = quilcastPackOf(url);
  if (quilcast) return quilcast;
  const own = url.match(OWN_STICKER)?.[1];
  if (own && !url.includes('#')) return `https://tabbycats.party/stickers/${own.toLowerCase()}/pack.json`;
  const hash = url.indexOf('#');
  if (hash < 0) return null;
  const pack = new URLSearchParams(url.slice(hash + 1)).get('pack');
  return pack && /^https:\/\//.test(pack) ? pack : null;
};

// A link that opens "add this sticker pack" in TabbyCats (works for any pack, anywhere)
export const packShareLink = (manifestUrl: string) => `https://tabbycats.party/?stickers=${encodeURIComponent(manifestUrl)}`;
export const packFromShareLink = (href: string): string | null => {
  try {
    const u = new URL(href);
    // Quilcast's own pack links (stickers.quilcast.com/<id>, quilcast.com/stickers/<id>): its pack API
    const quilcast =
      u.protocol === 'https:' &&
      ((/^stickers\.quilcast\.com$/i.test(u.hostname) && u.pathname.match(/^\/([A-Za-z0-9_-]{4,32})\/?$/)) ||
        (/^(www\.)?quilcast\.com$/i.test(u.hostname) && u.pathname.match(/^\/stickers\/([A-Za-z0-9_-]{4,32})\/?$/)));
    if (quilcast) return `https://quilcast.com/api/stickers/pack/${quilcast[1]}`;
    if (!/^(www\.)?tabbycats?\.party$/i.test(u.hostname)) return null;
    const pack = u.searchParams.get('stickers');
    return pack && /^https:\/\//.test(pack) ? pack : null;
  } catch {
    return null;
  }
};

// Ask TabbyCats to show the "add this pack" pop-up (from a sticker in a cast, or a share link)
// A cast that links a pack's own .json file (as packs are published on GitHub and elsewhere):
// checked once per link through the pack endpoint, so only real packs turn into "add this pack"
const checkedPacks = new Map<string, Promise<Pack | null>>();
const packOnce = (url: string) => {
  if (!checkedPacks.has(url)) checkedPacks.set(url, fetchPack(url).catch(() => null));
  return checkedPacks.get(url)!;
};
const PACK_JSON = /^https:\/\/[^\s#]+\.json(?:\?[^\s#]*)?$/i;
export function useSharedPack(urls: string[]): { url: string; name: string } | null {
  const direct = urls.map((u) => packFromShareLink(u)).find(Boolean) ?? null;
  const json = direct ? null : (urls.find((u) => PACK_JSON.test(u)) ?? null);
  const [found, setFound] = useState<{ url: string; name: string } | null>(null);
  useEffect(() => {
    if (!json) return;
    let live = true;
    packOnce(json).then((p) => live && p && setFound({ url: json, name: p.name || t('Sticker pack') }));
    return () => {
      live = false;
    };
  }, [json]);
  return direct ? { url: direct, name: '' } : found;
}

// A pack linked in a cast, unfurled: name, maker and its first stickers (the same pack file the
// link was checked with, so no extra request). Tapping it opens the pack window to add it.
const PACK_CARD_STICKERS = 5;
export function PackCard({ url, name }: { url: string; name: string }) {
  const [pack, setPack] = useState<Pack | null>(null);
  useEffect(() => {
    let live = true;
    packOnce(url).then((p) => live && setPack(p));
    return () => {
      live = false;
    };
  }, [url]);
  const n = pack?.stickers.length ?? 0;
  const count = n === 1 ? t('1 sticker') : t('{n} stickers', { n });
  return (
    <a
      className="embed-pack"
      href={packShareLink(url)}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(ev) => {
        ev.stopPropagation();
        if (ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
        ev.preventDefault();
        openStickerPack(url);
      }}
    >
      <span className="embed-pack-head">
        <b>🐾 {pack?.name || name}</b>
        {n > 0 && (
          <span className="hint">
            {pack?.author?.name ? withAuthor(n === 1 ? t('1 sticker by {author}') : t('{n} stickers by {author}', { n }), pack.author.name) : count}
          </span>
        )}
      </span>
      {n > 0 && (
        <span className="embed-pack-row">
          {pack!.stickers.slice(0, PACK_CARD_STICKERS).map((s) => (
            <img key={s.id} src={s.url} alt={s.alt} title={s.name} loading="lazy" referrerPolicy="no-referrer" onError={ipfsRetry} />
          ))}
        </span>
      )}
    </a>
  );
}

// "· used 214 times this week", counted across both networks and every app
function WeekUses({ manifestUrl }: { manifestUrl: string }) {
  const n = usePackWeek(manifestUrl);
  return n > 0 ? <>{n === 1 ? t(' · used 1 time this week') : t(' · used {n} times this week', { n: n.toLocaleString() })}</> : null;
}

// "Used 54 times this week", under a pack's name in Browse packs (nothing until it's been used)
function PackUses({ manifestUrl }: { manifestUrl: string }) {
  const n = usePackWeek(manifestUrl);
  return n > 0 ? <span className="pack-uses">{n === 1 ? t('Used 1 time this week') : t('Used {n} times this week', { n: n.toLocaleString() })}</span> : null;
}

// A sticker image on an IPFS gateway that won't load (some private gateways are slow or picky): try the
// same file on public gateways (IPFS links name the content itself, so it's the same picture)
const IPFS_PATH = /\/ipfs\/([A-Za-z0-9]{46,}(?:\/[^?#]*)?)/;
const GATEWAYS = ['https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/'];
export function ipfsRetry(e: { currentTarget: HTMLImageElement }) {
  const img = e.currentTarget;
  const tried = Number(img.dataset.tried ?? 0);
  const path = (img.dataset.ipfs ??= img.src.match(IPFS_PATH)?.[1] ?? '');
  if (!path || tried >= GATEWAYS.length) return;
  img.dataset.tried = String(tried + 1);
  img.src = GATEWAYS[tried] + path;
}

// A sentence with the pack's maker in it, wherever the language puts the name ("16 stickers by X" · "X가 만든 스티커 16개")
function withAuthor(sentence: string, author: ReactNode) {
  const [before, after = ''] = sentence.split('{author}');
  return (
    <>
      {before}
      {author}
      {after}
    </>
  );
}

export const openStickerPack = (manifestUrl: string) => window.dispatchEvent(new CustomEvent('tabbycats:stickerpack', { detail: manifestUrl }));

export function StickerPackModal({ manifestUrl, onClose }: { manifestUrl: string; onClose: () => void }) {
  const [pack, setPack] = useState<Pack | null>(null);
  const [error, setError] = useState('');
  const [have, setHave] = useState(() => loadPacks().some((p) => p.manifestUrl === manifestUrl));
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    fetchPack(manifestUrl).then(setPack, (e) => setError((e as Error).message));
  }, [manifestUrl]);
  const add = () => {
    if (!pack) return;
    savePacks([...loadPacks().filter((p) => p.manifestUrl !== pack.manifestUrl), pack]); // saved on this device only
    setHave(true);
  };
  return (
    <Window label={t('Sticker pack')} className="sticker-pack-modal" onClose={onClose}>
        {!pack && !error && <p className="hint">{t('Loading sticker pack…')}</p>}
        {error && <p className="error">{error}</p>}
        {pack && (
          <>
            <h2>{pack.name}</h2>
            <p className="hint">
              {pack.author?.name
                ? withAuthor(pack.stickers.length === 1 ? t('1 sticker by {author}') : t('{n} stickers by {author}', { n: pack.stickers.length }), <PackAuthor author={pack.author} />)
                : pack.stickers.length === 1
                  ? t('1 sticker')
                  : t('{n} stickers', { n: pack.stickers.length })}
              <WeekUses manifestUrl={manifestUrl} />
            </p>
            {pack.description && <p className="shared-description">{pack.description}</p>}
            <div className="sticker-grid pack-preview">
              {pack.stickers.map((s) => (
                <span key={s.id} title={s.name}>
                  <img src={s.url} alt={s.alt} loading="lazy" referrerPolicy="no-referrer" onError={ipfsRetry} />
                </span>
              ))}
            </div>
            <div className="shared-actions">
              <button
                className="btn-quiet"
                onClick={() => navigator.clipboard.writeText(packShareLink(pack.manifestUrl)).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), () => {})}
              >
                {copied ? t('Link copied ✓') : t('🔗 Copy link')}
              </button>
              {have ? (
                <button className="btn" onClick={onClose}>
                  {t('Added ✓')}
                </button>
              ) : (
                <button className="btn" onClick={add}>
                  {t('Add pack')}
                </button>
              )}
            </div>
            {have && <p className="hint">{t("It's in your stickers, under the Sticker button when you write a cast.")}</p>}
          </>
        )}
    </Window>
  );
}

// Our own stickers are stickers even when another app drops the #sticker=v1 marker from the link
const OWN_STICKER = /^https:\/\/(?:www\.)?tabbycats?\.party\/stickers\/([a-z0-9-]+)\/[a-z0-9-]+\.(?:png|webp|gif)(?:[?#].*)?$/i;

export const isStickerUrl = (url: string) => {
  if (QUILCAST_STICKER.test(url) || OWN_STICKER.test(url)) return true;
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
    // First open: add ours, keeping anything added meanwhile
    if (firstTime()) fetchPack(TABBYCATS_PACK).then((p) => live && store([p, ...loadPacks().filter((x) => x.manifestUrl !== p.manifestUrl)]), () => live && (store(loadPacks()), setView('browse')));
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
          {t('My stickers')}
        </button>
        <button className={view === 'browse' ? 'on' : ''} onClick={() => setView('browse')}>
          {t('Browse packs')}
        </button>
        {view === 'mine' && packs.length > 0 && (
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search')} aria-label={t('Search stickers')} />
        )}
        <button className="sticker-close" aria-label={t('Close stickers')} onClick={onClose}>
          ×
        </button>
      </div>
      {view === 'mine' ? <Mine packs={packs} q={q} onPick={onPick} onBrowse={() => setView('browse')} /> : <Browse installed={packs} onAdd={add} onRemove={remove} />}
    </div>
  );
}

function ShareButton({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="sticker-share"
      title={t('Copy a link that adds this pack')}
      onClick={() => navigator.clipboard.writeText(packShareLink(url)).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), () => {})}
    >
      {copied ? t('Copied ✓') : t('Share')}
    </button>
  );
}

function Mine({ packs, q, onPick, onBrowse }: { packs: Pack[]; q: string; onPick: (s: Sticker, p: Pack) => void; onBrowse: () => void }) {
  const query = q.trim().toLowerCase();
  const match = (s: Sticker) => !query || [s.name, ...s.tags, s.rule?.title ?? '', s.rule?.code ?? ''].some((t) => t.toLowerCase().includes(query));
  if (!packs.length)
    return (
      <div className="sticker-empty">
        <p>{firstTime() ? t('Loading stickers…') : t('No sticker packs yet.')}</p>
        <button className="btn-quiet" onClick={onBrowse}>
          {t('Browse packs')}
        </button>
      </div>
    );
  const grid = (list: Sticker[], pack: Pack) => (
    <div className="sticker-grid">
      {list.map((s) => (
        <button key={s.id} title={s.rule ? `${s.name} (${s.rule.code}: ${s.rule.title})` : s.name} onClick={() => onPick(s, pack)}>
          <img src={s.url} alt={s.alt} loading="lazy" referrerPolicy="no-referrer" onError={ipfsRetry} />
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
            <h4>
              {pack.name}
              <ShareButton url={pack.manifestUrl} />
            </h4>
            {rest.length > 0 && grid(rest, pack)}
            {charges.length > 0 && (
              <>
                <h5 title={t('Not safe for Network School')}>NSFNS</h5>
                {grid(charges, pack)}
              </>
            )}
          </section>
        );
      })}
      {!shown && <p className="sticker-empty">{t('No stickers match “{q}”.', { q })}</p>}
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
      <p className="hint">{t("Packs from the public sticker directory, in its order. Add any you like; they're saved on this device only.")}</p>
      {!dir && !error && <p className="hint">{t('Loading packs…')}</p>}
      <ul className="sticker-dir">
        {[ours, ...(dir ?? []), ...extra.map((p) => ({ name: p.name, manifestUrl: p.manifestUrl, author: p.author?.name ?? '' }))].map((p) => (
          <li key={p.manifestUrl}>
            <div>
              <b>{p.name}</b>
              {p.author && <span className="hint"> {t('by {author}', { author: p.author })}</span>}
              <PackUses manifestUrl={p.manifestUrl} />
            </div>
            {have.has(p.manifestUrl) ? (
              <button className="btn-quiet small" onClick={() => onRemove(p.manifestUrl)}>
                {t('Remove')}
              </button>
            ) : (
              <button className="btn small" disabled={busy === p.manifestUrl} onClick={() => install(p.manifestUrl)}>
                {busy === p.manifestUrl ? t('Adding…') : t('Add')}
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
        <input ref={input} value={link} onChange={(e) => setLink(e.target.value)} placeholder={t('Or paste a sticker pack link')} aria-label={t('Sticker pack link')} />
        <button className="btn">{t('Add')}</button>
      </form>
      {error && <p className="error">{error}</p>}
    </div>
  );
}

// Sticker images from the public packs, for stickers posted without the #sticker=v1 marker (older
// apps, and the :pack:sticker: shortcode style): image link -> its pack, and pack id -> pack.
interface Known {
  images: Record<string, string>;
  packs: Record<string, string>;
}
let known: Known | null = null;
let loadingKnown: Promise<Known> | null = null;
export function useKnownStickers(): Known | null {
  const [k, setK] = useState(known);
  useEffect(() => {
    if (known) return;
    (loadingKnown ??= fetch('/api/stickers/known')
      .then((r) => (r.ok ? r.json() : { images: {}, packs: {} }))
      .catch(() => ({ images: {}, packs: {} }))).then((d) => {
      known = d;
      setK(d);
    });
  }, []);
  return k;
}

// The draft's optional shortcodes, e.g. ":banny:wow:" next to the sticker's image
export const SHORTCODE = /:([A-Za-z0-9][A-Za-z0-9_-]{0,79}):([A-Za-z0-9][A-Za-z0-9_-]{0,79}):/g;

// The pack's maker: an @handle (or a Quilcast fid) opens their profile like any other name
function PackAuthor({ author }: { author: { name: string; fid?: number } }) {
  const handle = /^@[a-z0-9][a-z0-9.-]{0,40}$/i.test(author.name) ? author.name : null;
  const [fid, setFid] = useState<number | null>(author.fid ?? null);
  useEffect(() => {
    if (author.fid || !handle) return;
    let live = true;
    resolveHandle('farcaster', handle).then((f) => live && setFid(f), () => {});
    return () => {
      live = false;
    };
  }, [author.fid, handle]);
  if (!fid) return <>{author.name}</>;
  return (
    <ProfileHover network="farcaster" fid={fid}>
      <span className="pack-author" role="link" tabIndex={0}>
        {author.name}
      </span>
    </ProfileHover>
  );
}
