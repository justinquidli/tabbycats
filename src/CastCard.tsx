import { Component, type ReactNode, type RefObject, createContext, forwardRef, memo, useCallback, useContext, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { span, t } from './i18n';
import { PackCard, SHORTCODE, ipfsRetry, isStickerUrl, openStickerPack, stickerPackOf, useKnownStickers, useSharedPack } from './stickers';
import { ThankButton, TipButton } from './treat';
import { CASHTAG, HASHTAG, openHashtag } from './keywords';
import { ChannelLabel, openChannel, useRealChannels } from './channels';
import { backdropHandlers } from './Window';
import { appEmoji, useVia } from './via';
import { useCounts } from './counts';
import { type Cast, NETWORKS, type Network, type Profile, castAuthor, farcasterNodeReady, farcasterReachable, getCast, getProfile, getReplies, lookupHandle, peekProfile, peekResolvedHandle } from './api';
import { ProfileHover } from './ProfileCard';
import { openProfile } from './ProfileView';
import { openLinks, primaryLink } from './clients';
import { findLinks } from './links';
import { useWrite } from './account';
import { copyToHypersnap } from './write';
import { createPortal } from 'react-dom';
import { openThread } from './ThreadView';
import { useOrigins } from './sources';
import { foreign, translateCast } from './translate';
import { appKey, muteApp } from './mutedApps';
import { TabbyBadge } from './badges';
import { MENTION_MARK, Markdown, excerpt, placedEmbeds, plainTitle } from './markdown';
import { ReactedBy } from './reactors';

// Casts far down a feed (or in columns scrolled out of view) wait to load profiles, network tags and
// quoted casts until they come near the screen, so opening a board doesn't fire hundreds of lookups
// that queue ahead of what you're actually doing (likes, replies, the casts in view).
const NearScreen = createContext(true); // outside a cast card: load right away
const nearWatchers = new Map<Element, () => void>();
let nearObserver: IntersectionObserver | null = null;
function useNearScreen<T extends Element>(): [RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
    nearObserver ??= new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          nearWatchers.get(e.target)?.();
          nearWatchers.delete(e.target);
          nearObserver!.unobserve(e.target);
        }
      },
      { rootMargin: '600px 300px' }, // a bit ahead of the screen, and just past its sides
    );
    nearWatchers.set(el, () => setNear(true));
    nearObserver.observe(el);
    return () => {
      nearWatchers.delete(el);
      nearObserver?.unobserve(el);
    };
  }, [near]);
  return [ref, near];
}

export function useProfile(network: Network, fid: number): Profile | undefined {
  const near = useContext(NearScreen);
  const [profile, setProfile] = useState(() => peekProfile(network, fid));
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const cached = peekProfile(network, fid);
    if (cached) return setProfile(cached);
    setProfile(undefined);
    if (!near) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    getProfile(network, fid).then((p) => {
      if (!live) return;
      // A lookup that failed (rate-limited, offline) isn't kept: ask again in 30s instead of showing a
      // nameless profile ("replying to @…") for the whole visit
      if (peekProfile(network, fid)) setProfile(p);
      else again = setTimeout(() => setRetry((r) => r + 1), 30_000);
    });
    return () => {
      live = false;
      clearTimeout(again);
    };
  }, [network, fid, near, retry]);
  return profile;
}

export function timeAgo(ts: number) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return span(s, 's');
  if (s < 3600) return span(Math.floor(s / 60), 'm');
  if (s < 86400) return span(Math.floor(s / 3600), 'h');
  if (s < 86400 * 30) return span(Math.floor(s / 86400), 'd');
  return new Date(ts).toLocaleDateString();
}

// Hashtags become buttons that open a keyword feed for them (only in TabbyCats: the cast is unchanged)
// "/costco" starting a word: a channel mention (only once it's confirmed to be a real channel)
const CHANNEL_MENTION = /(?<![\p{L}\p{N}_/:.])\/([a-z0-9][a-z0-9-]{1,31})(?![\p{L}\p{N}_/-])/giu;
// "@handle" in plain text such as profile bios (only once it resolves to a real account)
const HANDLE_MENTION = /(?<![\p{L}\p{N}_./@-])@([a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?)(?![\p{L}\p{N}_-]|\.[a-z0-9_-])/giu;

type MentionOpts = { network: Network; hover?: boolean };

function useResolvedHandles(names: string[], network?: Network): Map<string, { network: Network; fid: number }> {
  const key = names.join(',');
  const unique = useMemo(() => [...new Set(names)], [key]);
  const [, redraw] = useState(0);
  useEffect(() => {
    if (!network || !unique.length) return;
    let live = true;
    for (const name of unique) {
      if (peekResolvedHandle(network, name) !== undefined) continue;
      lookupHandle(network, name).then((hit) => {
        if (live && hit) redraw((n) => n + 1);
      });
    }
    return () => {
      live = false;
    };
  }, [network, unique]);
  const out = new Map<string, { network: Network; fid: number }>();
  if (network) {
    for (const name of unique) {
      const hit = peekResolvedHandle(network, name);
      if (hit) out.set(name, hit);
    }
  }
  return out;
}

function Tagged({ text, mentions }: { text: string; mentions?: MentionOpts }) {
  const channels = [...text.matchAll(CHANNEL_MENTION)].map((m) => m[1].toLowerCase());
  const real = useRealChannels(channels);
  const handleMatches = mentions ? [...text.matchAll(HANDLE_MENTION)].filter((m) => /[a-z]/i.test(m[1])) : [];
  const resolved = useResolvedHandles(
    handleMatches.map((m) => m[1].toLowerCase()),
    mentions?.network,
  );
  // Hashtags, cashtags, real channel mentions, and (in bios) resolved @handles, in the order they appear
  const hits: (
    | { at: number; len: number; tag: string }
    | { at: number; len: number; channel: string }
    | { at: number; len: number; mention: { network: Network; fid: number } }
  )[] = [
    ...[...text.matchAll(HASHTAG)].map((m) => ({ at: m.index!, len: m[0].length, tag: m[0] })),
    ...[...text.matchAll(CASHTAG)].map((m) => ({ at: m.index!, len: m[0].length, tag: m[0] })),
    ...[...text.matchAll(CHANNEL_MENTION)].filter((m) => real.has(m[1].toLowerCase())).map((m) => ({ at: m.index!, len: m[0].length, channel: m[1].toLowerCase() })),
    ...handleMatches
      .map((m) => {
        const hit = resolved.get(m[1].toLowerCase());
        return hit ? { at: m.index!, len: m[0].length, mention: hit } : null;
      })
      .filter((x): x is { at: number; len: number; mention: { network: Network; fid: number } } => !!x),
  ].sort((a, b) => a.at - b.at);
  if (!hits.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const h of hits) {
    if (h.at < at) continue;
    parts.push(text.slice(at, h.at));
    const raw = text.slice(h.at, h.at + h.len);
    parts.push(
      'mention' in h ? (
        mentions?.hover ? (
          <ProfileHover key={h.at} network={h.mention.network} fid={h.mention.fid}>
            <span className="mention" role="button" tabIndex={0} title={t('See profile')}>
              {raw}
            </span>
          </ProfileHover>
        ) : (
          <button
            key={h.at}
            type="button"
            className="mention"
            title={t('See profile')}
            onClick={(e) => {
              e.stopPropagation();
              openProfile(h.mention.network, h.mention.fid);
            }}
          >
            {raw}
          </button>
        )
      ) : 'channel' in h ? (
        <button
          key={h.at}
          type="button"
          className="hashtag channel-mention"
          title={t('Open /{id}', { id: h.channel })}
          onClick={(e) => {
            e.stopPropagation();
            openChannel(h.channel);
          }}
        >
          {raw}
        </button>
      ) : (
        <button
          key={h.at}
          type="button"
          className="hashtag"
          title={t('Open a feed for {tag}', { tag: h.tag })}
          onClick={(e) => {
            e.stopPropagation();
            openHashtag(h.tag);
          }}
        >
          {h.tag}
        </button>
      ),
    );
    at = h.at + h.len;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

function Linkified({ text, mentions }: { text: string; mentions?: MentionOpts }) {
  const links = findLinks(text);
  if (!links.length) return <Tagged text={text} mentions={mentions} />;
  const parts: ReactNode[] = [];
  let at = 0;
  links.forEach((l, i) => {
    parts.push(<Tagged key={`t${i}`} text={text.slice(at, l.start)} mentions={mentions} />);
    parts.push(
      <a key={i} href={l.href} target="_blank" rel="noreferrer noopener">
        {l.label.replace(/^https?:\/\//, '')}
      </a>,
    );
    at = l.end;
  });
  parts.push(<Tagged key="tail" text={text.slice(at)} mentions={mentions} />);
  return <>{parts}</>;
}

/** Profile bio text: links, #hashtags, $cashtags, verified /channels, and resolved @handles. */
export function BioText({ text, network, hover }: { text: string; network: Network; hover?: boolean }) {
  return <Linkified text={text} mentions={{ network, hover }} />;
}

function Mention({ network, fid }: { network: Network; fid: number }) {
  const p = useProfile(network, fid);
  return (
    <ProfileHover network={network} fid={fid}>
      <span className="mention" role="button" tabIndex={0} title={t('See profile')}>
        @{p?.username ?? `fid:${fid}`}
      </span>
    </ProfileHover>
  );
}

// The cast's text with its @mentions put back (they're stored apart from the text, as byte offsets);
// plain names here, for previews inside buttons and chips
export function TextWithNames({ cast }: { cast: Cast }) {
  const parts = useMemo(() => {
    if (!cast.mentions.length) return [cast.text];
    const bytes = new TextEncoder().encode(cast.text);
    const dec = new TextDecoder();
    const out: (string | number)[] = [];
    let last = 0;
    cast.mentionsPositions.forEach((pos, i) => {
      out.push(dec.decode(bytes.slice(last, pos)), cast.mentions[i]);
      last = pos;
    });
    out.push(dec.decode(bytes.slice(last)));
    return out;
  }, [cast]);
  return <>{parts.map((p, i) => (typeof p === 'number' ? <NameAt key={i} network={cast.network} fid={p} /> : p))}</>;
}
function NameAt({ network, fid }: { network: Cast['network']; fid: number }) {
  const p = useProfile(network, fid);
  return <>@{p?.username ?? `fid:${fid}`}</>;
}

// A link whose page is also attached to the cast, on a line of its own or at the very end: the
// attachment below shows it (as a card, picture, video, quoted cast, sticker pack…), so the text
// doesn't repeat it. One rule for every kind of attachment. Links inside a sentence stay.
const linkKey = (u: string) => u.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
function dropAttachedLinks(text: string, attached: Set<string>, first: boolean, last: boolean): string {
  const own = findLinks(text).filter(
    (l) =>
      attached.has(linkKey(l.href)) &&
      // the very end of the cast ("I found this useful x.com/…": the card follows right after)
      ((last && /^\s*$/.test(text.slice(l.end))) ||
        // or a line of its own
        ((first ? /(?:^|\n)[ \t]*$/ : /\n[ \t]*$/).test(text.slice(0, l.start)) && (last ? /^[ \t]*(?:\n|$)/ : /^[ \t]*\n/).test(text.slice(l.end)))),
  );
  if (!own.length) return text;
  let out = text;
  for (const l of own.reverse()) out = out.slice(0, l.start) + out.slice(l.end);
  if (last) out = out.replace(/\s+$/, ''); // a link that was second-to-last may be last now ("…: a.dev⏎b.dev")
  out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
  if (first) out = out.replace(/^\s+/, '');
  return out === text ? out : dropAttachedLinks(out, attached, first, last);
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const CastText = memo(function CastText({ cast, clamp, attachmentsShown }: { cast: Cast; clamp?: boolean; attachmentsShown?: boolean }) {
  // Mentions are stored as UTF-8 byte offsets into the text.
  const segments = useMemo(() => {
    if (!cast.mentions.length) return [{ text: cast.text }];
    const bytes = textEncoder.encode(cast.text);
    const out: { text?: string; fid?: number }[] = [];
    let last = 0;
    cast.mentionsPositions.forEach((pos, i) => {
      out.push({ text: textDecoder.decode(bytes.slice(last, pos)) });
      out.push({ fid: cast.mentions[i] });
      last = pos;
    });
    out.push({ text: textDecoder.decode(bytes.slice(last)) });
    return out;
  }, [cast]);
  const shown = useMemo(() => {
    if (!attachmentsShown) return segments;
    const attached = new Set(cast.embeds.flatMap((e) => (e.url && /^https?:\/\//i.test(e.url) ? [linkKey(e.url)] : [])));
    // a YouTube link typed in the text plays below too (see Embeds)
    if (!cast.embeds.some((e) => e.url && youtubeId(e.url))) {
      const yt = (cast.text.match(/https?:\/\/\S+/g) ?? []).find((u) => youtubeId(u));
      if (yt) attached.add(linkKey(yt));
    }
    if (!attached.size) return segments;
    return segments.map((s, i) => (s.text === undefined ? s : { text: dropAttachedLinks(s.text, attached, i === 0, i === segments.length - 1) }));
  }, [segments, attachmentsShown, cast.embeds]);
  // ":pack:sticker:" codes are shown as the attached sticker, so hide the code itself
  const known = useKnownStickers();
  const hasSticker = cast.embeds.some((e) => e.url && (isStickerUrl(e.url) || known?.images[e.url.split('#')[0]]));
  const unstick = (t: string) => (hasSticker ? t.replace(SHORTCODE, (m, pack: string) => (known?.packs[pack.toLowerCase()] || /^quilcast/i.test(pack) ? '' : m)) : t);
  // A bit of bare punctuation ("“%", "—", "(") stays with the word after it, never left alone at a line's end
  const clean = (t: string) => unstick(t).replace(/(^|[ \t])([^\p{L}\p{N}\s]{1,3}) (?=[\p{L}\p{N}])/gu, '$1$2\u00A0');
  if (shown.length === 1 && !shown[0].text) return null; // the text was only the attached link
  return (
    <p className={clamp ? 'cast-text clamped' : 'cast-text'}>
      {shown.map((s, i) =>
        s.fid !== undefined ? <Mention key={i} network={cast.network} fid={s.fid} /> : <Linkified key={i} text={clean(s.text!).replace(/\s+$/, i === shown.length - 1 ? '' : '$&')} />,
      )}
    </p>
  );
});

// "Translate" under a cast in another language: quiet until tapped, then the translation shows below
// the original (which stays as written)
function Translate({ cast }: { cast: Cast }) {
  const from = useMemo(() => (cast.text.length <= 1500 ? foreign(cast.text) : null), [cast.text]);
  const [state, setState] = useState<{ text?: string; busy?: boolean; error?: string; open?: boolean }>({});
  if (!from) return null;
  const toggle = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    if (state.text) return setState((s) => ({ ...s, open: !s.open }));
    if (state.busy) return;
    setState({ busy: true });
    translateCast(cast, from, (text) => setState({ text, busy: true, open: true })).then(
      (text) => setState({ text, open: true }),
      (err) => setState((s) => s.text ? { text: s.text, open: true } : { error: err instanceof Error && err.message === 'busy' ? t('Lots of translating going on. Try again in a little while.') : t("Couldn't translate right now. Try again in a moment.") }),
    );
  };
  return (
    <div className="translate" onClick={(e) => e.stopPropagation()}>
      {state.open && state.text && (
        <p className="translation">
          <Linkified text={state.text} />
        </p>
      )}
      <button className="link translate-link" onClick={toggle}>
        {state.busy ? t('Translating…') : state.open ? t('Hide translation') : t('Translate')}
      </button>
      {state.error && <span className="translate-error">{state.error}</span>}
    </div>
  );
}

// A cast header's @handle: shown while at least "@abc…" fits, gone when it would be a lone "@".
// One shared ResizeObserver watches every header (they only change size when a tab is resized).
// Reads and writes are batched into separate passes to avoid forced reflows per card.
const HANDLE_MIN = 42; // px: about "@ab…" at 14px
const fits = new ResizeObserver((entries) => {
  const handles = new Set<HTMLElement>();
  for (const e of entries) {
    const h = (e.target as HTMLElement).closest('.cast-head')?.querySelector<HTMLElement>('.handle');
    if (h) handles.add(h);
  }
  if (!handles.size) return;
  for (const h of handles) h.classList.remove('tight');
  const tight: HTMLElement[] = [];
  for (const h of handles) {
    if (h.getBoundingClientRect().width < Math.min(HANDLE_MIN, h.scrollWidth)) tight.push(h);
  }
  for (const h of tight) h.classList.add('tight');
});
function FitHandle({ username }: { username: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    // the header (a tab resized) and the name beside it (its badge or a longer name arriving later)
    // …and the handle itself, so anything that squeezes it (the time growing, the network mark loading) re-checks it.
    // Hiding it stops at size 0 both times, so that can't loop.
    const handle = ref.current;
    const head = handle?.closest('.cast-head');
    const name = head?.querySelector('.who-name');
    if (!handle || !head || !name) return;
    for (const el of [head, name, handle]) fits.observe(el);
    return () => {
      for (const el of [head, name, handle]) fits.unobserve(el);
    };
  }, []);
  return (
    <span ref={ref} className="handle">
      {' '}@{username}
    </span>
  );
}

// Who wrote it, in a one-line header (a cast's own, a quoted or earlier cast's, a treat's): name with
// its TabbyCats badge, then the @handle. The ONE place this is drawn, so every header gets the same
// rules (see ".cast-head" in styles.css): the handle gives way first, then the name shortens with "…",
// and it never wraps. Put it in a header with the cast-head class. scripts/test-layout.mjs checks all of this.
export function AuthorName({ network, fid, name, username, onMute }: { network: Network; fid: number; name: string; username?: string | null; onMute?: () => void }) {
  return (
    <ProfileHover network={network} fid={fid} onMute={onMute}>
      <span className="who-name">
        <span className="display">{name}</span>
        <TabbyBadge fid={fid} />
      </span>
      {username && <FitHandle username={username} />}
    </ProfileHover>
  );
}

const IMG_RE = /\.(png|jpe?g|gif|webp|avif)(\?|#|$)/i; // a #fragment can follow (stickers)
interface Preview {
  title?: string;
  description?: string;
  site?: string;
  image?: string;
  video?: string; // X posts: their video, played here
  ratio?: number;
  small?: boolean; // the picture is an icon or avatar: shown small beside the text
  emoji?: string; // a TabbyCats list's emoji: shown in place of the picture
  picture?: boolean; // the link is itself a picture (no file extension, so only its server could tell)
  audio?: boolean; // the link is itself an audio file (no file extension, so only its server could tell)
  app?: { name: string; url: string }; // a Farcaster mini app (it can be muted)
  x?: { name: string; handle: string; avatar?: string; text: string; photos: string[]; date?: string; likes?: number; reposts?: number; replies?: number };
  player?: { src: string; kind: 'audio' | 'video'; height?: number; ratio?: number }; // SoundCloud, Spotify, Apple Music, Vimeo
}

// The players a link may play in (worker/unfurl.js picks them; checked again here, and in the CSP)
const PLAYER_HOSTS = new Set(['w.soundcloud.com', 'open.spotify.com', 'embed.music.apple.com', 'player.vimeo.com']);
const playerOk = (p?: Preview['player']): p is NonNullable<Preview['player']> => {
  try {
    const u = new URL(p?.src ?? '');
    return u.protocol === 'https:' && PLAYER_HOSTS.has(u.hostname);
  } catch {
    return false;
  }
};

// Music (SoundCloud, Spotify, Apple Music): the link's card with ▶ on its artwork. Nothing loads from
// the service until you press play; then its own player takes the card's place, at its usual height.
function AudioCard({ url, host, p, image, cardRef }: { url: string; host: string; p: Preview & { player: NonNullable<Preview['player']> }; image?: string; cardRef: RefObject<HTMLDivElement> }) {
  const [playing, setPlaying] = useState(false);
  if (playing)
    return (
      <div ref={cardRef} className="audio-player" onClick={(e) => e.stopPropagation()}>
        <iframe src={p.player.src} style={{ height: Math.min(Math.max(p.player.height ?? 166, 80), 460) }} title={p.title || t('Player')} allow="autoplay; encrypted-media; clipboard-write" referrerPolicy="strict-origin-when-cross-origin" />
      </div>
    );
  return (
    <div ref={cardRef} className="link-card link-card-small link-card-audio" onClick={(e) => e.stopPropagation()}>
      <button className="audio-play" aria-label={t('Play {name}', { name: p.title || p.site || host })} onClick={() => setPlaying(true)}>
        {image ? <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="audio-play-blank" />}
        <span className="audio-play-icon" aria-hidden="true">▶</span>
      </button>
      <a className="link-card-text" href={url} target="_blank" rel="noreferrer noopener">
        <span className="link-card-site">{p.site || host}</span>
        <b>{p.title}</b>
        {p.description && <span className="link-card-desc">{p.description}</span>}
      </a>
    </div>
  );
}

// Video players other than YouTube (Vimeo): like YouTube's, the poster first and the player on play
function PagePlayer({ src, ratio, poster, title }: { src: string; ratio: number; poster?: string; title: string }) {
  const style = { aspectRatio: String(ratio) };
  const frame = (cls: string, st?: object) => (
    <iframe className={cls} style={st} src={src} title={title} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" onClick={(e) => e.stopPropagation()} />
  );
  return <FramedVideo style={style} ratio={ratio} poster={poster} frame={frame} />;
}

// An X post, drawn like a post (avatar, name, full text, photos or video, counts); tap opens it on X
const compact = (n?: number) => (n === undefined ? '' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
function XPostCard({ url, p, cardRef }: { url: string; p: Preview & { x: NonNullable<Preview['x']> }; cardRef: RefObject<HTMLDivElement> }) {
  const x = p.x;
  const open = (e: { stopPropagation: () => void }) => (e.stopPropagation(), window.open(url, '_blank', 'noopener'));
  const date = x.date ? new Date(x.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(x.date).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' }) : '';
  return (
    <div ref={cardRef} className="x-card" role="link" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open(e)}>
      <div className="x-card-head">
        {x.avatar ? <img className="x-card-pfp" src={x.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="x-card-pfp" />}
        <span className="x-card-who">
          <b>{x.name}</b>
          {x.handle && <span>@{x.handle}</span>}
        </span>
        <span className="x-card-logo" aria-label="X">𝕏</span>
      </div>
      {x.text && <p className="x-card-text">{x.text}</p>}
      {p.video ? (
        <div onClick={(e) => e.stopPropagation()}>
          <XVideo video={p.video} poster={p.image} ratio={p.ratio} />
        </div>
      ) : (
        x.photos.length > 0 && (
          <div className={`x-card-photos n${x.photos.length}`}>
            {x.photos.map((src) => (
              <img key={src} src={src} alt="" loading="lazy" referrerPolicy="no-referrer" />
            ))}
          </div>
        )
      )}
      <div className="x-card-foot">
        {date && <span>{date}</span>}
        {x.replies ? <span>💬 {compact(x.replies)}</span> : null}
        {x.reposts ? <span>🔁 {compact(x.reposts)}</span> : null}
        {x.likes ? <span>🤍 {compact(x.likes)}</span> : null}
        <span className="x-card-open">{t('View on X ↗')}</span>
      </div>
    </div>
  );
}

// X only serves its videos to pages that don't say where they're from, and TabbyCats' pages do (as
// they should, for everything else). So the player sits in a tiny frame of its own that sends no
// referrer. Nothing loads from X until you press play.
const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function XVideo({ video, poster, ratio }: { video: string; poster?: string; ratio?: number }) {
  const ok = /^https:\/\/video\.twimg\.com\//.test(video);
  const r = ratio && ratio > 0.2 && ratio < 5 ? ratio : 16 / 9;
  // A tall (phone) video stays at most 520px high: narrower and centered, not a full-width tower
  const style = { aspectRatio: String(r), ...(r < 1 ? { maxWidth: `${Math.round(520 * r)}px`, marginInline: 'auto' } : {}) };
  if (!ok) return null;
  const doc =
    '<!doctype html><meta name="referrer" content="no-referrer"><style>html,body{margin:0;height:100%;background:#000}video{width:100%;height:100%;display:block}</style>' +
    `<video src="${attr(video)}"${poster ? ` poster="${attr(poster)}"` : ''} controls autoplay playsinline></video>`;
  const frame = (cls: string, st?: object) => <iframe className={cls} style={st} srcDoc={doc} title={t('Video')} allow="autoplay; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="no-referrer" />;
  return <FramedVideo style={style} ratio={r} poster={poster} frame={frame} />;
}
// YouTube: play inside the cast with YouTube's no-cookie player. Nothing loads from YouTube until
// you press play (the thumbnail comes from its image host, like any link preview).
export function youtubeId(url: string): { id: string; start: number; tall: boolean } | null {
  try {
    const u = new URL(url);
    const h = u.hostname.replace(/^(www|m|music)\./, '');
    let id: string | null = null;
    let tall = false;
    if (h === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
      const m = u.pathname.match(/^\/(shorts|live|embed|v)\/([^/?#]+)/);
      if (m) {
        id = m[2];
        tall = m[1] === 'shorts';
      } else if (u.pathname === '/watch') id = u.searchParams.get('v');
    }
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    const t = u.searchParams.get('t') ?? u.searchParams.get('start') ?? '';
    const p = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
    const start = p ? Number(p[1] ?? 0) * 3600 + Number(p[2] ?? 0) * 60 + Number(p[3] ?? 0) : 0;
    return { id, start, tall };
  } catch {
    return null;
  }
}
function YouTubePlayer({ id, start, tall }: { id: string; start: number; tall: boolean }) {
  const style = { aspectRatio: tall ? '9 / 16' : '16 / 9', maxHeight: tall ? 560 : undefined };
  const frame = (cls: string, st?: object) => (
    <iframe
      className={cls}
      style={st}
      src={`https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0${start ? `&start=${start}` : ''}`}
      title={t('YouTube video')}
      allow="autoplay; encrypted-media; fullscreen; picture-in-picture"
      allowFullScreen
      referrerPolicy="strict-origin-when-cross-origin"
      onClick={(e) => e.stopPropagation()}
    />
  );
  return <FramedVideo style={style} ratio={tall ? 9 / 16 : 16 / 9} poster={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} frame={frame} />;
}

// A video in an iframe (YouTube, X): pressing play opens it in the bigger view over the page; closing
// that brings you back to the cast, and from then on it plays in the cast (⤢ opens the bigger view again).
function FramedVideo({ style, ratio, poster, frame }: { style: object; ratio: number; poster?: string; frame: (cls: string, style?: object) => ReactNode }) {
  const [mode, setMode] = useState<'idle' | 'big' | 'inline'>('idle');
  const [stayInline, setStayInline] = useState(false);
  const start = (e: { preventDefault(): void; stopPropagation(): void }) => {
    e.preventDefault();
    e.stopPropagation();
    setMode(stayInline ? 'inline' : 'big');
  };
  return (
    <div className="embed-video-wrap" onClick={(e) => e.stopPropagation()}>
      {mode === 'inline' ? (
        frame('x-video', style)
      ) : mode === 'big' ? (
        <div className="x-video embed-video-start" style={style}>
          <span aria-hidden="true">⤢</span> {t('Playing in the bigger view')}
        </div>
      ) : (
        <button className="x-video x-video-start" style={style} aria-label={t('Play video')} onClick={start}>
          {poster && <img src={poster} alt="" loading="lazy" referrerPolicy="no-referrer" />}
          <span aria-hidden="true">▶</span>
        </button>
      )}
      {mode !== 'big' && (
        <button className="embed-video-big" title={t('Watch bigger')} aria-label={t('Watch bigger')} onClick={(e) => (e.stopPropagation(), setMode('big'))}>
          ⤢
        </button>
      )}
      {mode === 'big' && (
        <BigFrame
          ratio={ratio}
          onClose={() => {
            setStayInline(true);
            setMode('idle');
          }}
        >
          {frame('video-big-player video-big-frame-player')}
        </BigFrame>
      )}
    </div>
  );
}

// The bigger view for an iframe video: as large as fits, keeping its shape; Escape, ✕ or a tap outside closes it
function BigFrame({ ratio, onClose, children }: { ratio: number; onClose: () => void; children: ReactNode }) {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      onClose();
    };
    // Tapping play inside YouTube or X hands them the keyboard, and Escape would never reach us:
    // take the keyboard straight back (the tap still plays; the video keeps going)
    const onBlur = () =>
      setTimeout(() => {
        const a = document.activeElement;
        if (a?.tagName === 'IFRAME' && frame.current?.contains(a)) frame.current.focus({ preventScroll: true });
      }, 0);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Width that fits both 92% of the screen width and 85% of its height at this shape
  const width = `min(92vw, 1100px, calc(85vh * ${ratio}))`;
  return createPortal(
    <div className="video-big" role="dialog" aria-label={t('Video')} {...backdropHandlers(onClose)}>
      <div className="video-big-frame" ref={frame} tabIndex={-1} style={{ width, outline: 'none' }} onClick={(e) => e.stopPropagation()}>
        <div style={{ aspectRatio: String(ratio) }}>{children}</div>
        <button className="video-big-close" aria-label={t('Close')} onClick={onClose}>
          ✕
        </button>
      </div>
    </div>,
    document.body,
  );
}

const previews = new Map<string, Promise<Preview>>();
const getPreview = (url: string) => {
  let p = previews.get(url);
  if (!p) {
    // TabbyCats' own links change as we change them: always ask fresh (other sites' cards may be reused)
    const own = /^https:\/\/(www\.)?tabbycats?\.party\//i.test(url);
    p = fetch(`/api/unfurl?v=8&url=${encodeURIComponent(url)}`, own ? { cache: 'no-cache' } : undefined)
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    previews.set(url, p);
    // The site was busy (the Worker says retry): forget it, so the card asks again in a little while
    void p.then((d: Preview & { retry?: boolean }) => d.retry && previews.delete(url));
  }
  return p;
};

// A link with its page's preview card, fetched once it scrolls into view
// onPicture: told when the link turns out to be a picture, so a cast can show it with its other photos
// silent: for links pulled from cast text (not attached in cast.embeds); render nothing if unfurl returns no preview
export function LinkCard({ url, host, onPicture, silent }: { url: string; host: string; onPicture?: (url: string) => void; silent?: boolean }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  useEffect(() => {
    if (preview?.picture) onPicture?.(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview?.picture, url]);
  useEffect(() => {
    const el = ref.current;
    if (!el || AUDIO_RE.test(url)) return;
    let alive = true;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        const load = (tries: number) =>
          getPreview(url).then((p: Preview & { retry?: boolean }) => {
            if (!alive) return;
            if (p.retry && tries > 0) setTimeout(() => alive && load(tries - 1), 20000);
            else setPreview(p);
          });
        load(2);
      },
      { rootMargin: '300px' },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [url]);
  const image = preview?.image && /^https:\/\//i.test(preview.image) ? preview.image : undefined;
  const yt = youtubeId(url);
  if (yt) {
    return (
      <div className="link-card link-card-video" onClick={(e) => e.stopPropagation()}>
        <YouTubePlayer {...yt} />
        <a ref={ref} className="link-card-text" href={url} target="_blank" rel="noreferrer noopener">
          <span className="link-card-site">YouTube</span>
          <b>{preview?.title || t('Watch on YouTube')}</b>
          {preview?.description && <span className="link-card-desc">{preview.description}</span>}
        </a>
      </div>
    );
  }
  if (AUDIO_RE.test(url) || preview?.audio) return <AudioFile url={url} host={host} />;
  if (preview?.picture && image)
    return (
      <a ref={ref} className="embed-img-link" href={url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
        <img className="embed-img" src={image} alt="" loading="lazy" referrerPolicy="no-referrer" />
      </a>
    );
  if (preview?.x && (preview.x.text || preview.x.photos.length || preview.video)) return <XPostCard url={url} p={preview as Preview & { x: NonNullable<Preview['x']> }} cardRef={ref as unknown as RefObject<HTMLDivElement>} />;
  if (!preview?.title) {
    if (silent) return preview ? null : <span ref={ref as unknown as RefObject<HTMLSpanElement>} className="link-card-probe" aria-hidden="true" />;
    return (
      <a ref={ref} className="embed-link" href={url} target="_blank" rel="noreferrer noopener">
        🔗 {url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '') || host}
      </a>
    );
  }
  if (playerOk(preview.player)) {
    const pl = preview.player;
    if (pl.kind === 'audio') return <AudioCard url={url} host={host} p={preview as Preview & { player: typeof pl }} image={image} cardRef={ref as unknown as RefObject<HTMLDivElement>} />;
    return (
      <div className="link-card link-card-video" onClick={(e) => e.stopPropagation()}>
        <PagePlayer src={pl.src} ratio={pl.ratio && pl.ratio > 0.2 && pl.ratio < 5 ? pl.ratio : 16 / 9} poster={image} title={preview.title || t('Video')} />
        <a ref={ref} className="link-card-text" href={url} target="_blank" rel="noreferrer noopener">
          <span className="link-card-site">{preview.site || host}</span>
          <b>{preview.title}</b>
          {preview.description && <span className="link-card-desc">{preview.description}</span>}
        </a>
      </div>
    );
  }
  if (preview.video) {
    return (
      <div className="link-card link-card-video">
        <XVideo video={preview.video} poster={image} ratio={preview.ratio} />
        <a ref={ref} className="link-card-text" href={url} target="_blank" rel="noreferrer noopener">
          <span className="link-card-site">{preview.site || host}</span>
          <b>{preview.title}</b>
          {preview.description && <span className="link-card-desc">{preview.description}</span>}
        </a>
      </div>
    );
  }
  return (
    <a ref={ref} className={preview.small && (image || preview.emoji) ? 'link-card link-card-small' : 'link-card'} href={url} target="_blank" rel="noreferrer noopener">
      {preview.emoji ? <span className="link-card-emoji" aria-hidden="true">{preview.emoji}</span> : image && <img src={image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => (e.currentTarget.style.display = 'none')} />}
      <span className="link-card-text">
        <span className="link-card-site">{preview.site || host}</span>
        <b>{preview.title}</b>
        {preview.description && <span className="link-card-desc">{preview.description}</span>}
      </span>
    </a>
  );
}

const AUDIO_RE = /\.(mp3|m4a|ogg|oga|wav|flac|aac|opus)(\?|#|$)/i;
const VIDEO_RE = /\.(mp4|webm|mov|m4v|m3u8)(\?|$)/i;

function audioMeta(url: string, fallbackHost?: string): { host: string; title: string } {
  let host = fallbackHost ?? url;
  let title = '';
  try {
    const u = new URL(url);
    host = u.hostname.replace(/^www\./, '');
    const raw = u.pathname.split('/').filter(Boolean).pop() ?? '';
    if (raw) {
      try {
        title = decodeURIComponent(raw);
      } catch {
        title = raw;
      }
    }
  } catch {
    /* keep fallback */
  }
  return { host, title: title || host };
}

// Direct audio files (.mp3, .m4a, .ogg, .wav, .flac, .aac, .opus or audio/* detected by unfurl):
// plays in the browser's own player, with preload="none" so nothing fetches until play is pressed.
function AudioFile({ url, host }: { url: string; host?: string }) {
  const [failed, setFailed] = useState(false);
  const meta = useMemo(() => audioMeta(url, host), [url, host]);
  useEffect(() => setFailed(false), [url]);
  if (failed) {
    return (
      <a className="embed-link" href={url} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
        🎵 {t("Couldn't play this audio here. Open it ↗")}
      </a>
    );
  }
  return (
    <div className="link-card link-card-audio-file" onClick={(e) => e.stopPropagation()}>
      <a className="link-card-text" href={url} target="_blank" rel="noreferrer noopener">
        <span className="link-card-site">{meta.host}</span>
        <b>{meta.title}</b>
      </a>
      <audio className="embed-audio" controls preload="none" src={url} onError={() => setFailed(true)} />
    </div>
  );
}

// Videos: plain files play in the browser's own player. Streams (.m3u8, how Farcaster's app hosts
// video) play natively in Safari; elsewhere a small stream player loads the first time you press play.
// Pressing play opens it in a bigger view over the page (not full screen); closing that puts the video
// back in the cast where you left off, and from then on it plays there (⤢ opens the bigger view again).
function Video({ url }: { url: string }) {
  const stream = /\.m3u8(\?|$)/i.test(url);
  const [started, setStarted] = useState(!stream);
  const [failed, setFailed] = useState(false);
  const [big, setBig] = useState<{ at: number } | null>(null);
  const [resumeAt, setResumeAt] = useState(0);
  const [inlineKey, setInlineKey] = useState(0);
  const [stayInline, setStayInline] = useState(false); // after the bigger view was closed once
  const inline = useRef<HTMLVideoElement>(null);

  if (failed) {
    return (
      <a className="embed-link" href={url} target="_blank" rel="noreferrer noopener">
        🎬 {t("Couldn't play this video here. Open it ↗")}
      </a>
    );
  }
  if (!started) {
    return (
      <button
        className="embed-video-start"
        onClick={(e) => {
          e.stopPropagation();
          setStarted(true);
          setBig({ at: 0 });
        }}
      >
        <span aria-hidden="true">▶</span> {t('Play video')}
      </button>
    );
  }
  return (
    <div className="embed-video-wrap" onClick={(e) => e.stopPropagation()}>
      {big ? (
        <div className="embed-video-start">
          <span aria-hidden="true">⤢</span> {t('Playing in the bigger view')}
        </div>
      ) : (
        <Player
          key={inlineKey}
          ref={inline}
          url={url}
          stream={stream}
          startAt={resumeAt}
          autoPlay={resumeAt > 0}
          className="embed-video"
          onFail={() => setFailed(true)}
          onPlay={() => {
            if (stayInline) return;
            const v = inline.current;
            v?.pause();
            setBig({ at: v?.currentTime ?? 0 });
          }}
        />
      )}
      {!big && (
        <button
          className="embed-video-big"
          title={t('Bigger')}
          aria-label={t('Watch bigger')}
          onClick={() => {
            const v = inline.current;
            const at = v?.currentTime ?? 0;
            v?.pause();
            setBig({ at });
          }}
        >
          ⤢
        </button>
      )}
      {big && (
        <BigVideo
          url={url}
          stream={stream}
          startAt={big.at}
          onClose={(at) => {
            setStayInline(true);
            setResumeAt(at);
            setInlineKey((k) => k + 1);
            setBig(null);
          }}
          onFail={() => setFailed(true)}
        />
      )}
    </div>
  );
}

// One video element: a plain file, or a stream (hls.js where the browser can feed video, else native); starts at `startAt`
const Player = forwardRef<HTMLVideoElement, { url: string; stream: boolean; startAt: number; autoPlay: boolean; className: string; onFail: () => void; onPlay?: () => void }>(function Player(
  { url, stream, startAt, autoPlay, className, onFail, onPlay },
  outer,
) {
  const ref = useRef<HTMLVideoElement>(null);
  const nativeOn = useRef(false); // a stream handed to the browser's own player (its errors are final)
  useImperativeHandle(outer, () => ref.current!, []);
  useEffect(() => {
    const v = ref.current;
    if (!v) return;
    let cancelled = false;
    nativeOn.current = false;
    let player: { destroy(): void } | undefined;
    const begin = () => {
      if (startAt > 0) v.currentTime = startAt;
      if (autoPlay) v.play().catch(() => {});
    };
    // Streams: the small stream player first, wherever the browser can feed video itself (Chrome, Firefox,
    // Edge, Safari on a Mac or iPad); the browser's own player if that can't (an iPhone, or a host our
    // page isn't allowed to fetch from), and the "open it" link only when both can't. Chrome now says it
    // plays streams itself, but its own player fails on some (fragmented MP4, like Base app's and ones on
    // Blossom) that the stream player plays, so it isn't asked first.
    const native = () => {
      if (cancelled) return;
      if (!v.canPlayType('application/vnd.apple.mpegurl')) return onFail();
      nativeOn.current = true;
      v.addEventListener('loadedmetadata', begin, { once: true });
      v.src = url;
      if (autoPlay) v.play().catch(() => {});
    };
    if (!stream) {
      v.addEventListener('loadedmetadata', begin, { once: true });
    } else if (typeof window === 'undefined' || !('MediaSource' in window)) {
      native();
    } else {
      import('hls.js/light')
        .then(({ default: Hls }) => {
          if (cancelled) return;
          if (!Hls.isSupported()) return native();
          const hls = new Hls({ enableWorker: false, startPosition: startAt > 0 ? startAt : -1 });
          player = hls;
          hls.on(Hls.Events.ERROR, (_e, d) => {
            if (!d.fatal) return;
            hls.destroy();
            player = undefined;
            native();
          });
          hls.loadSource(url);
          hls.attachMedia(v);
          if (autoPlay) v.play().catch(() => {});
        })
        .catch(native);
    }
    return () => {
      cancelled = true;
      v.removeEventListener('loadedmetadata', begin);
      player?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, stream]);
  return <video ref={ref} className={className} controls playsInline preload="metadata" src={stream ? undefined : url} onPlay={onPlay} onError={() => (!stream || nativeOn.current) && onFail()} />;
});

// The bigger view: over the page, as large as fits (not full screen); Escape, ✕ or a tap outside closes it
function BigVideo({ url, stream, startAt, onClose, onFail }: { url: string; stream: boolean; startAt: number; onClose: (at: number) => void; onFail: () => void }) {
  const ref = useRef<HTMLVideoElement>(null);
  const close = () => onClose(ref.current?.currentTime ?? startAt);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return createPortal(
    <div className="video-big" role="dialog" aria-label={t('Video')} onClick={close}>
      <div className="video-big-frame" onClick={(e) => e.stopPropagation()}>
        <Player ref={ref} url={url} stream={stream} startAt={startAt} autoPlay className="video-big-player" onFail={onFail} />
        <button className="video-big-close" aria-label={t('Close')} onClick={close}>
          ✕
        </button>
      </div>
    </div>,
    document.body,
  );
}

// Photos open in a full-screen viewer inside the app (cmd/ctrl-click still opens a new tab).
// Arrows or swipe move between a cast's photos; Escape, ✕ or tapping outside closes it.
function Lightbox({ urls, start, pack, onClose }: { urls: string[]; start: number; pack?: string | null; onClose: () => void }) {
  const [i, setI] = useState(start);
  const touch = useRef<number | null>(null);
  const many = urls.length > 1;
  const go = (d: number) => setI((n) => (n + d + urls.length) % urls.length);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight' && many) go(1);
      else if (e.key === 'ArrowLeft' && many) go(-1);
      else return;
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey, true);
      document.body.style.overflow = overflow;
    };
  }, [onClose, many]);
  return createPortal(
    <div
      className="lightbox"
      role="dialog"
      aria-modal="true"
      aria-label={t('Photo')}
      {...backdropHandlers(onClose, true) /* stop: drawn elsewhere, but clicks still reach the cast holding it */}
      onTouchStart={(e) => (touch.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        const from = touch.current;
        touch.current = null;
        if (from === null || !many) return;
        const dx = e.changedTouches[0].clientX - from;
        if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
      }}
    >
      <img src={urls[i]} alt="" referrerPolicy="no-referrer" onClick={(e) => e.stopPropagation()} />
      <button className="lightbox-close" aria-label={t('Close')} onClick={onClose}>✕</button>
      {many && (
        <>
          <button className="lightbox-nav prev" aria-label={t('Previous photo')} onClick={(e) => (e.stopPropagation(), go(-1))}>‹</button>
          <button className="lightbox-nav next" aria-label={t('Next photo')} onClick={(e) => (e.stopPropagation(), go(1))}>›</button>
          <span className="lightbox-count">{i + 1} / {urls.length}</span>
        </>
      )}
      {/* The cast shares a sticker pack (its pictures may be previews of it): offer it, without assuming this one is */}
      {pack && (
        <button
          className="lightbox-pack"
          onClick={(e) => {
            e.stopPropagation();
            onClose();
            openStickerPack(pack);
          }}
        >
          🐾 {t('See the sticker pack')}
        </button>
      )}
      <a className="lightbox-open" href={urls[i]} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
        {t('Open original ↗')}
      </a>
    </div>,
    document.body,
  );
}

const isPhoto = (url: string) => IMG_RE.test(url) || url.includes('imagedelivery.net');

// Where a cast came from, at the right end of its header: the network's icon (⛩️ Farcaster, 🫰 Hypersnap)
// and the app it was posted with, if it was an app ("🫰 Terminus"). The name gets the room; this is the
// first thing to shorten. Hover for the full sentence; tap the app for a tab of its casts.
const NET_ICON = { farcaster: '⛩️', hypersnap: '🫰' } as const;
const TABBYCATS_APP = 3359500; // @tabbycats, the app behind TabbyCats' keys…
const TABBYCATS_APP_HS = 4294967372; // …and its Hypersnap-native account
function Origin({ cast }: { cast: Cast }) {
  return useContext(NearScreen) ? <OriginNow cast={cast} /> : null;
}
function OriginNow({ cast }: { cast: Cast }) {
  const app = useVia(cast, true);
  // both when it was written to each network with its own key (TabbyCats' casts: the other copy is checked)
  const nets = useOrigins(cast, app?.fid === TABBYCATS_APP || app?.fid === TABBYCATS_APP_HS);
  // This loads after the header is drawn and takes room from the @handle: re-check that the handle still fits
  const ref = useRef<HTMLSpanElement>(null);
  const shown = nets.length > 0 || !!app?.name;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    fits.observe(el);
    return () => fits.unobserve(el);
  }, [shown]);
  if (!shown) return null;
  const net = nets.map((n) => NETWORKS[n].label).join(' + ');
  const where = nets.length ? t('Posted on {net}', { net }) : t('Posted');
  const title = app?.name && nets.length ? t('Posted on {net} from {app}. Tap {app} for a tab of its casts.', { net, app: app.name }) : where;
  return (
    <span ref={ref} className="origin" title={title}>
      {nets.length > 0 && (
        <span className="origin-net" role="img" aria-label={net}>
          {nets.map((n) => NET_ICON[n]).join('')}
        </span>
      )}
      {app?.name && (
        <button
          className="via"
          aria-label={app.name ?? undefined}
          onClick={(e) => {
            e.stopPropagation();
            // A tab of everything posted from this app (its profile is a tap away in that tab)
            const after = (e.currentTarget as HTMLElement).closest('section.column')?.id?.replace(/^col-/, '') || undefined; // the tab it was tapped in
            window.dispatchEvent(new CustomEvent('tabbycats:client', { detail: { fid: app.fid, name: app.name, after } }));
          }}
        >
          {appEmoji(app.fid) ?? app.name}
        </button>
      )}
    </span>
  );
}

function hasLinkPath(href: string): boolean {
  try {
    const u = new URL(href);
    return u.pathname.length > 1 || !!u.search;
  } catch {
    return false;
  }
}

// Links typed in cast.text that weren't attached in cast.embeds (common on cross-posted casts):
// - when the cast has no URL embeds, promote the first explicit link (https?://... or bare host/path)
// - always promote a YouTube link if no YouTube embed is already attached
function textEmbedUrls(cast: Cast): string[] {
  const attached = new Set(cast.embeds.flatMap((e) => (e.url && /^https?:\/\//i.test(e.url) ? [linkKey(e.url)] : [])));
  const links = findLinks(cast.text).filter((l) => !attached.has(linkKey(l.href)));
  const out: string[] = [];
  const add = (href: string) => {
    if (!out.some((u) => linkKey(u) === linkKey(href))) out.push(href);
  };
  if (!cast.embeds.some((e) => e.url)) {
    const first = links.find((l) => /^https?:\/\//i.test(l.label) || hasLinkPath(l.href));
    if (first) add(first.href);
  }
  if (!cast.embeds.some((e) => e.url && youtubeId(e.url))) {
    const yt = links.find((l) => youtubeId(l.href));
    if (yt) add(yt.href);
  }
  return out;
}

function Embeds({ cast, depth = 0 }: { cast: Cast; depth?: number }) {
  const known = useKnownStickers();
  const [viewing, setViewing] = useState<number | null>(null);
  // Links that turned out to be pictures (no file extension: an IPFS upload, say), shown as photos
  const [found, setFound] = useState<ReadonlySet<string>>(() => new Set());
  const onPicture = useCallback((u: string) => setFound((s) => (s.has(u) ? s : new Set(s).add(u))), []);
  // A cast sharing a sticker pack link (in an embed or its text) is usually showing that pack off:
  // its pictures open in the viewer as usual, with a button for the pack
  const pack = useSharedPack([...cast.embeds.map((e) => e.url ?? ''), ...(cast.text.match(/https?:\/\/\S+/g) ?? [])]);
  const sharedPack = pack?.url ?? null;
  const textUrls = useMemo(() => textEmbedUrls(cast), [cast.embeds, cast.text]);
  const allEmbeds = useMemo(
    () => [
      ...cast.embeds.map((e) => ({ e, fromText: false })),
      ...textUrls.map((url) => ({ e: { url } as Cast['embeds'][number], fromText: true })),
    ],
    [cast.embeds, textUrls],
  );
  const photos = useMemo(
    () =>
      allEmbeds
        .map(({ e }) => e.url)
        .filter((u): u is string => !!u && /^https?:\/\//i.test(u) && !VIDEO_RE.test(u) && !AUDIO_RE.test(u) && (isPhoto(u) || found.has(u)) && !((isStickerUrl(u) || known?.images[u.split('#')[0]]) && IMG_RE.test(u))),
    [allEmbeds, known, found],
  );
  // Two or more stickers sit side by side too
  const stickers = allEmbeds.filter(({ e }) => e.url && IMG_RE.test(e.url) && (isStickerUrl(e.url) || known?.images[e.url.split('#')[0]])).length;
  if (!allEmbeds.length) return null;
  // A quoted cast comes last, after the cast's own pictures, videos and links (which keep their order)
  const isQuote = (e: Cast['embeds'][number]) => !!e.castId || /^https:\/\/(?:www\.)?tabbycats?\.party\/c\//i.test(e.url ?? '');
  const ordered = allEmbeds.map(({ e, fromText }, i) => ({ e, fromText, i })).sort((a, b) => Number(isQuote(a.e)) - Number(isQuote(b.e)));
  // Two or more photos sit side by side, not stacked: 2 or 3 in a row, 4 as two rows of two
  return (
    <div className={photos.length >= 2 ? `embeds photo-pair photos-${Math.min(photos.length, 4)}` : stickers >= 2 ? 'embeds sticker-row' : 'embeds'}>
      {viewing !== null && <Lightbox urls={photos} start={viewing} pack={sharedPack} onClose={() => setViewing(null)} />}
      {ordered.map(({ e, fromText, i }) => {
        if (e.castId) {
          const castId = e.castId;
          const link = (
            <a
              key={i}
              className="embed-link"
              href={primaryLink(cast.network, castId)}
              target="_blank"
              rel="noreferrer noopener"
              onClick={(ev) => {
                // Open it here (cmd/ctrl-click still opens the other app); if it can't be found, follow the link
                ev.stopPropagation();
                if (ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                ev.preventDefault();
                findCast(castId, cast.network).then((c) => (c ? openThread(c) : window.open(primaryLink(cast.network, castId), '_blank', 'noopener')));
              }}
            >
              💬 {t('Quoted cast')}
            </a>
          );
          // One level of cast-in-a-cast, shown in full; a quote inside a quoted cast isn't shown (tap the quoted
          // cast to see it with its own quote). Unless the quoted cast is nothing but that quote: then a plain link.
          if (depth >= 1) return cast.text?.trim() ? null : link;
          return <QuotedCast key={i} network={cast.network} id={e.castId} fallback={link} />;
        }
        // Embeds are written by whoever posted the cast: only ever link to web pages,
        // never javascript: or other schemes that could run code on this page.
        if (!e.url || !/^https?:\/\//i.test(e.url)) return null;
        const own = depth < 1 && e.url.match(CAST_LINK);
        if (own) return <QuotedCast key={i} network={cast.network} id={{ fid: linkFid(own[1]), hash: `0x${own[2].toLowerCase()}` }} fallback={<LinkCard url={e.url} host="tabbycats.party" silent={fromText} />} />;
        if (VIDEO_RE.test(e.url)) return <Video key={i} url={e.url} />;
        if (AUDIO_RE.test(e.url)) return <AudioFile key={i} url={e.url} />;
        const knownPack = known?.images[e.url.split('#')[0]];
        if ((isStickerUrl(e.url) || knownPack) && IMG_RE.test(e.url)) {
          const src = e.url.split('#')[0];
          const pack = stickerPackOf(e.url) ?? knownPack ?? sharedPack;
          return (
            <a
              key={i}
              className="embed-sticker"
              href={src}
              target="_blank"
              rel="noreferrer noopener"
              title={pack ? t('Sticker: Tap to see its pack') : t('Sticker')}
              onClick={(ev) => {
                if (!pack || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                ev.preventDefault();
                openStickerPack(pack);
              }}
            >
              <img src={src} alt={t('Sticker')} loading="lazy" referrerPolicy="no-referrer" onError={ipfsRetry} />
            </a>
          );
        }
        if (isPhoto(e.url) || found.has(e.url)) {
          const url = e.url;
          return (
            <a
              key={i}
              className="embed-img-link"
              href={url}
              target="_blank"
              rel="noreferrer noopener"
              onClick={(ev) => {
                ev.stopPropagation();
                if (ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
                ev.preventDefault();
                setViewing(Math.max(0, photos.indexOf(url)));
              }}
            >
              <img className="embed-img" src={e.url} alt="" loading="lazy" referrerPolicy="no-referrer" />
            </a>
          );
        }
        if (pack?.name && e.url === pack.url) return <PackCard key={i} url={pack.url} name={pack.name} />;
        let host = e.url;
        try {
          host = new URL(e.url).hostname.replace(/^www\./, '');
        } catch {
          /* keep raw */
        }
        return <LinkCard key={i} url={e.url} host={host} onPicture={onPicture} silent={fromText} />;
      })}
    </div>
  );
}

// "replying to @x": tap to read the cast it answers, then "Show earlier" to climb the conversation
// A markdown cast's text (formatVersion 1), with its @mentions and [$n] embeds in place. The embeds it
// doesn't place show after it, as usual. `skip` leaves some embeds out (an article's cover, shown apart).
function mentionMarked(cast: Cast, text = cast.text) {
  if (!cast.mentions.length || text !== cast.text) return text;
  const bytes = new TextEncoder().encode(cast.text);
  const dec = new TextDecoder();
  let out = '';
  let last = 0;
  cast.mentionsPositions.forEach((pos, i) => {
    out += dec.decode(bytes.slice(last, pos)) + MENTION_MARK(i);
    last = pos;
  });
  return out + dec.decode(bytes.slice(last));
}
function MarkdownCast({ cast, text, skip = [], depth = 0, clamp }: { cast: Cast; text?: string; skip?: number[]; depth?: number; clamp?: boolean }) {
  const body = text ?? mentionMarked(cast);
  const placed = placedEmbeds(body);
  const rest = cast.embeds.filter((_, i) => !placed.has(i + 1) && !skip.includes(i));
  return (
    <>
      <Markdown
        text={body}
        className={clamp ? 'cast-text md clamped' : 'cast-text md'}
        render={{
          text: (s, key) => <Linkified key={key} text={s} />,
          mention: (i, key) => (cast.mentions[i] ? <Mention key={key} network={cast.network} fid={cast.mentions[i]} /> : null),
          embed: (n, key) => {
            const e = cast.embeds[n - 1];
            return e ? (
              <span key={key} className="md-embed">
                <Embeds cast={{ ...cast, text: '', embeds: [e] }} depth={depth} />
              </span>
            ) : null;
          },
        }}
      />
      {rest.length > 0 && <Embeds cast={{ ...cast, text: '', embeds: rest }} depth={depth} />}
    </>
  );
}

// A Farcaster Article: a chain of casts (the first holds the title and cover, the rest reply to it). In a
// tab it's a small card (cover, title, "Article"); tapping it unfurls the whole article in place, like
// the casts above a reply. The later parts are fetched only then.
const articleRoot = (c: Cast) => c.chain && c.chain.index === 0;
// Shown in full where it's the thread's own cast; anywhere else a card that opens it there (the thread
// window is wider and made for reading, where a tab's column is narrow)
function Article({ cast, startOpen }: { cast: Cast; startOpen: boolean }) {
  const open = startOpen;
  const [parts, setParts] = useState<Cast[] | null>(null);
  const [failed, setFailed] = useState(false);
  const count = cast.chain!.count;
  const marked = mentionMarked(cast);
  const nl = marked.indexOf('\n');
  const title = plainTitle(nl < 0 ? marked : marked.slice(0, nl)) || t('Article');
  const body = nl < 0 ? '' : marked.slice(nl + 1);
  const coverAt = cast.embeds.findIndex((e) => e.url && isPhoto(e.url) && !placedEmbeds(body).has(cast.embeds.indexOf(e) + 1));
  const cover = coverAt >= 0 ? cast.embeds[coverAt].url : undefined;
  useEffect(() => {
    if (!open || parts || count < 2) return;
    let live = true;
    (async () => {
      // Each part replies to the one before it (part 2 to part 1, and so on): follow that chain, looking
      // on the article's own network first, then the other one
      const found = new Map<number, Cast>();
      const nets = [cast.network, cast.network === 'farcaster' ? 'hypersnap' : 'farcaster'] as Network[];
      let parent: Cast = cast;
      while (found.size < count - 1) {
        let next: Cast | undefined;
        for (const n of nets) {
          const rs = await getReplies(n, { fid: parent.fid, hash: parent.hash }, 100).catch(() => [] as Cast[]);
          for (const r of rs) if (r.fid === cast.fid && r.chain?.root?.hash === cast.hash && r.chain.index > 0 && !found.has(r.chain.index)) found.set(r.chain.index, r);
          next = found.get((parent.chain?.index ?? 0) + 1);
          if (next) break;
        }
        if (!next || !live) break;
        parent = next;
      }
      if (!live) return;
      setParts([...found.values()].sort((a, b) => a.chain!.index - b.chain!.index));
      setFailed(found.size < count - 1);
    })();
    return () => {
      live = false;
    };
  }, [open, parts, count, cast]);
  const preview = excerpt(body, title);
  const label = count > 1 ? t('Article · {n} parts', { n: count }) : t('Article');
  if (!open)
    return (
      <button className="article-card" onClick={(e) => (e.stopPropagation(), openThread(cast))} title={t('Read the article')}>
        {cover && <img className="article-thumb" src={cover} alt="" loading="lazy" referrerPolicy="no-referrer" />}
        <span className="article-info">
          <span className="article-label">📰 {label}</span>
          <b className="article-title">{title}</b>
          {preview && <span className="article-excerpt">{preview}</span>}
          <span className="article-read">{t('Read the article')} ›</span>
        </span>
      </button>
    );
  return (
    <div className="article">
      <span className="article-label">📰 {label}</span>
      {cover && <img className="article-cover" src={cover} alt="" loading="lazy" referrerPolicy="no-referrer" />}
      <h3 className="article-title">{title}</h3>
      <MarkdownCast cast={cast} text={body} skip={coverAt >= 0 ? [coverAt] : []} />
      {(parts ?? []).map((p) => (
        <MarkdownCast key={p.hash} cast={p} />
      ))}
      {count > 1 && !parts && <p className="hint">{t('Loading the rest…')}</p>}
      {failed && <p className="hint">{t("Part of this article couldn't be loaded.")}</p>}
    </div>
  );
}

const MAX_THREAD = 12;
// tabbycats.party/c/<fid>/<hash>: with the author's fid the cast can be read from either network (Farcaster's
// nodes can't find a cast by hash alone, and Hypersnap lacks casts signed with post-split Farcaster keys).
// Older links are /c/<hash> and still open.
export const castLink = (hash: string, fid?: number) => `https://tabbycats.party/c/${fid ? `${fid}/` : ''}${hash.replace(/^0x/, '')}`;
export const CAST_LINK = /^https:\/\/(?:www\.)?tabbycats?\.party\/c\/(?:(\d{1,20})\/)?(?:0x)?([0-9a-f]{40})\/?$/i;
export const linkFid = (s?: string) => (s && Number.isSafeInteger(Number(s)) && Number(s) > 0 ? Number(s) : undefined);

export type CastLookup = { status: 'ok'; cast: Cast } | { status: 'missing' } | { status: 'error' };

export async function lookupCast(id: { fid: number; hash: string }, prefer: Network): Promise<CastLookup> {
  await farcasterNodeReady();
  const order: Network[] =
    id.fid >= 2 ** 32
      ? ['hypersnap']
      : !farcasterReachable()
        ? ['hypersnap', 'farcaster']
        : [prefer, prefer === 'farcaster' ? 'hypersnap' : 'farcaster'];
  let failed = false;
  for (const n of order) {
    try {
      const c = await getCast(n, id);
      if (c) return { status: 'ok', cast: c };
    } catch {
      failed = true;
    }
  }
  return failed ? { status: 'error' } : { status: 'missing' };
}

export async function findCast(id: { fid: number; hash: string }, prefer: Network): Promise<Cast | null> {
  const r = await lookupCast(id, prefer);
  return r.status === 'ok' ? r.cast : null;
}

function ReplyTo({ cast }: { cast: Cast }) {
  const p = useProfile(cast.network, cast.parent!.fid);
  // A reply to your own cast says so ("replying to you"): you know what you said, so it stays folded
  const { accounts } = useWrite();
  const toYou = Object.values(accounts).some((a) => a?.fid === cast.parent!.fid);
  // Still loading: @…; loaded: the username, else the display name (many Hypersnap-made accounts have only that), else the fid
  const who = !p ? '@…' : p.username ? `@${p.username}` : p.display || `fid ${p.fid}`;
  const replyingTo = toYou ? t('↳ replying to you') : t('↳ replying to {who}', { who });
  const [chain, setChain] = useState<Cast[] | null>(null); // nearest first
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<'' | 'missing' | 'error'>('');
  const climb = async (from: { fid: number; hash: string }) => {
    setBusy(true);
    setStatus('');
    const r = await lookupCast(from, cast.network);
    setBusy(false);
    if (r.status === 'ok') setChain((ch) => [...(ch ?? []), r.cast]);
    else setStatus(r.status);
  };
  const top = chain?.[chain.length - 1];
  return (
    <div className="reply-to">
      {chain === null ? (
        <button className="reply-to-toggle" onClick={() => climb(cast.parent!)} title={t('Show the cast this replies to')}>
          {replyingTo} {busy ? '…' : '▾'}
        </button>
      ) : (
        <>
          {top?.parent && chain.length < MAX_THREAD && (
            <button className="reply-to-toggle" disabled={busy} onClick={() => climb(top.parent!)}>
              {busy ? t('Loading…') : t('↑ Show earlier')}
            </button>
          )}
          <div className="thread">
            {[...chain].reverse().map((c) => (
              <ParentCast key={c.hash} cast={c} />
            ))}
          </div>
          <button className="reply-to-toggle" onClick={() => setChain(null)}>
            {replyingTo} ▴
          </button>
          <button className="reply-to-toggle reply-to-thread" onClick={() => openThread(cast)}>
            {t('Read the whole thread →')}
          </button>
        </>
      )}
      {status === 'missing' && <span className="hint">{t(" (that cast was deleted or can't be found)")}</span>}
      {status === 'error' && <span className="hint">{t(" (couldn't load right now)")}</span>}
    </div>
  );
}

// A cast shown inside another (the one it replies to, or one it quotes): a real cast, not a picture of
// one. Its picture and name open the profile (hover for the card), tapping it opens it in the thread
// window (Back returns here), and its photos open in the viewer. Starts short (5 lines).
function ParentCast({ cast, depth = 0 }: { cast: Cast; depth?: number }) {
  const p = useProfile(cast.network, cast.fid);
  return (
    <div
      className="thread-cast"
      title={t('Open this cast')}
      onClick={(e) => {
        // Links, buttons, players and pictures inside do their own thing; selecting text isn't a tap
        if ((e.target as HTMLElement).closest('a, button, video, audio, iframe, input, .profile-hover')) return;
        if (window.getSelection()?.toString()) return;
        openThread(cast);
      }}
    >
      <ProfileHover network={cast.network} fid={cast.fid}>
        {p?.pfp ? <img className="thread-pfp" src={p.pfp} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="thread-pfp">🐈</span>}
      </ProfileHover>
      <div className="thread-body">
        <header className="cast-head thread-head">
          <AuthorName network={cast.network} fid={cast.fid} name={p?.display || p?.username || `fid ${cast.fid}`} username={p?.username} />
          <span className="dot">·</span>
          <time title={new Date(cast.ts).toLocaleString()}>{timeAgo(cast.ts)}</time>
        </header>
        {cast.markdown ? <MarkdownCast cast={cast} depth={depth + 1} /> : (
          <>
            <CastText cast={cast} attachmentsShown />
            <Embeds cast={cast} depth={depth + 1} />
          </>
        )}
      </div>
    </div>
  );
}

// A quoted cast, shown inside the cast that quotes it (short until tapped, like earlier casts in a
// thread). Loaded from the cast's network, or the other one; if it can't be found, the plain link.
function QuotedCast({ network, id, fallback }: { network: Network; id: { fid?: number; hash: string }; fallback: ReactNode }) {
  const [quoted, setQuoted] = useState<Cast | null | undefined>(undefined);
  const near = useContext(NearScreen);
  useEffect(() => {
    if (!near) return;
    let live = true;
    (async () => {
      const fid = id.fid ?? (await castAuthor(id.hash).catch(() => null)); // a TabbyCats cast link has only the hash
      if (!fid) return null;
      return findCast({ fid, hash: id.hash }, network);
    })().then((c) => live && setQuoted(c));
    return () => {
      live = false;
    };
  }, [network, id.fid, id.hash, near]);
  if (quoted === null) return <>{fallback}</>;
  if (!quoted) return <div className="quote-cast quote-loading">💬 {t('Loading the quoted cast…')}</div>;
  return <QuoteBox cast={quoted} />;
}

// The box a quoted cast is drawn in, once loaded (exported for the layout test, tests/layout)
export function QuoteBox({ cast }: { cast: Cast }) {
  return (
    <div className="quote-cast" onClick={(e) => e.stopPropagation()}>
      <ParentCast cast={cast} depth={1} />
    </div>
  );
}

type CastCardProps = {
  cast: Cast;
  onMute: (fid: number, username?: string) => void;
  linkcast?: boolean; // in the Linkcast feed: the cast's home is its Linkcast page
  inThread?: boolean; // inside the thread view: the conversation is already shown around it
  shownBelow?: number; // replies of this cast already on screen (a cast above the focus: the next one down)
  branch?: boolean; // in the thread view but not the cast in focus (above it or a reply): if it has replies, offer to open them
  under?: boolean; // a reply shown right under the cast it answers (a tab's conversations): no "replying to" line
};

// The card watches whether it's near the screen; everything inside it loads once it is
export const CastCard = memo(function CastCard(props: CastCardProps) {
  const [ref, near] = useNearScreen<HTMLElement>();
  return (
    <NearScreen.Provider value={near}>
      <CastCardBody {...props} cardRef={ref} />
    </NearScreen.Provider>
  );
});

function CastCardBody({ cast, onMute, linkcast, inThread, branch, under, shownBelow = 0, cardRef }: CastCardProps & { cardRef: RefObject<HTMLElement> }) {
  const linkcastUrl = linkcast ? `https://linkcast.xyz/cast/${cast.hash.replace(/^0x/, '')}` : null;
  const p = useProfile(cast.network, cast.fid);
  const [openMenu, setOpenMenu] = useState(false);
  const [copied, setCopied] = useState(false);
  const [more, setMore] = useState(false);
  const clamp = !inThread && !more && cast.text.length > 900; // long casts start at about 12 lines in a tab
  const write = useWrite();
  const [done, setDone] = useState<{ like?: boolean; recast?: boolean }>({});
  const [recastMenu, setRecastMenu] = useState(false); // Recast or Quote
  // How many replies, recasts and likes (loaded once the card is near the screen). A like or recast you
  // just made counts at once, even before the node's numbers catch up.
  const me = write.accounts.farcaster?.fid ?? write.accounts.hypersnap?.fid;
  const counts = useCounts(cast.hash, useContext(NearScreen), me);
  const reactedAt = useRef<{ like?: number; recast?: number }>({});
  // Already liked or recast (here or in any app) shows as done
  const liked = !!done.like || !!counts?.liked;
  const recasted = !!done.recast || !!counts?.recasted;
  const plus = (kind: 'like' | 'recast') => (done[kind] && counts && !(kind === 'like' ? counts.liked : counts.recasted) && (reactedAt.current[kind] ?? 0) > counts.at ? 1 : 0);
  const num = (n: number | undefined) => (n ? <span className="count">{n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : n}</span> : null);
  useEffect(() => {
    if (!recastMenu) return;
    // Any tap outside closes it, inside windows too (they stop clicks, so listen before they do)
    const close = (e: PointerEvent) => !(e.target as Element).closest?.('.recast-wrap') && setRecastMenu(false);
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [recastMenu]);
  // ··· : the less-used actions (Thread, Copy link, Open in…, Mute), so each cast keeps one row of buttons
  const [moreMenu, setMoreMenu] = useState(false);
  // A mini-app link in this cast: offer "Mute <app>" in the ··· menu (looked up when the menu opens)
  const [miniApp, setMiniApp] = useState<{ name: string; keys: string[] } | null>(null);
  useEffect(() => {
    if (!moreMenu) return;
    let alive = true;
    const urls = [...cast.embeds.map((e) => e.url), ...textEmbedUrls(cast)].filter((u): u is string => !!u && /^https:\/\//i.test(u));
    Promise.all(urls.map((u) => getPreview(u).then((p) => ({ u, p })))).then((found) => {
      const hit = found.find(({ p }) => p.app?.name);
      if (!alive || !hit) return;
      const keys = [...new Set([appKey(hit.u), hit.p.app!.url ? appKey(hit.p.app!.url) : null].filter((k): k is string => !!k && !/^(farcaster\.xyz|warpcast\.com|t\.co|bit\.ly|tinyurl\.com)$/.test(k)))];
      if (keys.length) setMiniApp({ name: hit.p.app!.name, keys });
    });
    return () => {
      alive = false;
    };
  }, [moreMenu, cast]);
  // Your own cast that Hypersnap doesn't have (sent from the Farcaster app with a key Hypersnap doesn't know):
  // offer to send the same cast there with your Hypersnap key (write.ts copyToHypersnap). Asked when the menu opens.
  const hsMe = write.accounts.hypersnap;
  const mine = !!hsMe && hsMe.fid === cast.fid && hsMe.fid < 2 ** 32;
  const [missingOnHs, setMissingOnHs] = useState(false);
  const [hsCopy, setHsCopy] = useState<'' | 'sending' | 'sent' | string>('');
  useEffect(() => {
    if (!moreMenu || !mine || hsCopy === 'sent') return;
    let alive = true;
    getCast('hypersnap', { fid: cast.fid, hash: cast.hash }).then(
      (c) => alive && setMissingOnHs(!c),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [moreMenu, mine, cast.fid, cast.hash, hsCopy]);
  const sendToHs = async () => {
    setHsCopy('sending');
    try {
      await copyToHypersnap(hsMe!, { fid: cast.fid, hash: cast.hash });
      setHsCopy('sent');
      setMissingOnHs(false);
    } catch (e) {
      setHsCopy((e as Error).message || "Couldn't send to Hypersnap");
    }
  };
  useEffect(() => {
    if (!moreMenu) return;
    const close = (e: PointerEvent) => !(e.target as Element).closest?.('.more-wrap') && setMoreMenu(false);
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [moreMenu]);
  const [failed, setFailed] = useState('');
  const actionsRef = useRef<HTMLDivElement>(null);
  // Desktop columns keep full labels ("Reply", "Recast", "Like", "Treat"), switching cleanly to the
  // uniform icon-only row only if a narrow column + large counts would actually overflow one line.
  useLayoutEffect(() => {
    const wrap = actionsRef.current;
    const row = wrap?.firstElementChild as HTMLElement | null;
    if (!wrap || !row) return;
    const fit = () => {
      wrap.classList.remove('compact');
      if (row.scrollWidth > row.clientWidth + 1) wrap.classList.add('compact');
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [counts?.replies, counts?.recasts, counts?.likes, liked, recasted]);
  const doReact = async (kind: 'like' | 'recast') => {
    if (kind === 'like' ? liked : recasted) return;
    setFailed('');
    reactedAt.current[kind] = Date.now();
    setDone((d) => ({ ...d, [kind]: true }));
    try {
      await write.react(kind, cast);
    } catch (e) {
      setDone((d) => ({ ...d, [kind]: false }));
      if ((e as Error).message !== 'signed out') setFailed((e as Error).message); // (signing in shows its own prompt)
    }
  };

  const copy = async () => {
    try {
      // TabbyCats' own link (opens the cast's thread here); in the Linkcast tab, Linkcast's
      await navigator.clipboard.writeText(linkcastUrl ?? castLink(cast.hash, cast.fid));
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard blocked */
    }
  };

  return (
    <article
      ref={cardRef}
      className={linkcastUrl ? 'cast cast-linkcast' : inThread && !branch ? 'cast' : 'cast cast-tap'}
      onClick={
        // Tapping the cast itself (not a link, button, name, picture, video or menu in it) opens its thread,
        // or in Linkcast, its Linkcast page. The cast a thread is about doesn't open itself again.
        linkcastUrl || !inThread || branch
          ? (e) => {
              if ((e.target as Element).closest('a, button, input, textarea, video, audio, iframe, label, [role="link"], [role="menu"], .profile-hover, .open-menu, .thread-cast')) return; // (a cast shown inside opens itself)
              if (window.getSelection()?.toString()) return; // selecting text isn't a tap
              if (linkcastUrl) window.open(linkcastUrl, '_blank', 'noopener');
              else openThread(cast);
            }
          : undefined
      }
    >
      <ProfileHover network={cast.network} fid={cast.fid} onMute={() => onMute(cast.fid, p?.username)}>
        {p?.pfp ? (
          <img className="pfp" src={p.pfp} alt="" loading="lazy" referrerPolicy="no-referrer" />
        ) : (
          <div className="pfp pfp-empty">🐈</div>
        )}
      </ProfileHover>
      <div className="cast-body">
        <header className="cast-head">
          <AuthorName network={cast.network} fid={cast.fid} name={p?.display || p?.username || `fid ${cast.fid}`} username={p?.username} onMute={() => onMute(cast.fid, p?.username)} />
          <span className="dot">·</span>
          {/* the time opens the conversation, as in most apps */}
          <time
            dateTime={new Date(cast.ts).toISOString()}
            title={`${new Date(cast.ts).toLocaleString()} · ${t('open the thread')}`}
            className={inThread && !branch ? undefined : 'time-link'}
            onClick={inThread && !branch ? undefined : (e) => (e.stopPropagation(), openThread(cast))}
          >
            {timeAgo(cast.ts)}
          </time>
          {cast.parentUrl && !cast.parent && <ChannelLabel url={cast.parentUrl} />}
          <Origin cast={cast} />
        </header>
        {cast.parent && !inThread && !under && <ReplyTo cast={cast} />}
        {cast.chain && cast.chain.index > 0 && <p className="article-label">📰 {t('Part {i} of {n} of an article', { i: cast.chain.index + 1, n: cast.chain.count })}</p>}
        {articleRoot(cast) ? (
          <Article cast={cast} startOpen={!!inThread && !branch} />
        ) : cast.markdown ? (
          <MarkdownCast cast={cast} clamp={clamp} />
        ) : (
          <CastText cast={cast} clamp={clamp} attachmentsShown />
        )}
        {clamp && !articleRoot(cast) && (
          <button
            className="link show-more"
            onClick={(e) => {
              e.stopPropagation();
              setMore(true);
            }}
          >
            {t('Show more')}
          </button>
        )}
        {!articleRoot(cast) && !cast.markdown && <Translate cast={cast} />}
        {!articleRoot(cast) && !cast.markdown && <Embeds cast={cast} />}
        {/* signed out: these open sign-in for this cast's network */}
        {(
          <div className="cast-write" ref={actionsRef}>
            <div className="cast-write-row">
              <button onClick={() => write.compose(cast)} title={t('Reply')} aria-label={t('Reply')}>
                <span className="ico">💬{num(counts?.replies)}</span>
                <span className="act-lbl"> {t('Reply')}</span>
              </button>
              <span className="recast-wrap">
                <button className={recasted ? 'on' : recastMenu ? 'open' : ''} onClick={() => setRecastMenu(!recastMenu)} title={t('Recast or quote')} aria-label={recasted ? t('Recasted') : t('Recast')} aria-expanded={recastMenu}>
                  <span className="ico">🔁{num(counts && counts.recasts + plus('recast'))}</span>
                  <span className="act-lbl"> {recasted ? t('Recasted') : t('Recast')}</span>
                </button>
                {recastMenu && (
                  <span className="recast-menu" role="menu" ref={dropDownIfClipped}>
                    <button role="menuitem" disabled={recasted} onClick={() => (setRecastMenu(false), doReact('recast'))}>
                      🔁 {recasted ? t('Recasted') : t('Recast')}
                    </button>
                    <button role="menuitem" onClick={() => (setRecastMenu(false), write.quote(cast))}>
                      💬 {t('Quote')}
                    </button>
                  </span>
                )}
              </span>
              <button className={liked ? 'on' : ''} onClick={() => doReact('like')} title={t('Like')} aria-label={liked ? t('Liked') : t('Like')}>
                <span className="ico">
                  {liked ? '❤️' : '🤍'}
                  {num(counts && counts.likes + plus('like'))}
                </span>
                <span className="act-lbl"> {liked ? t('Liked') : t('Like')}</span>
              </button>
              {Object.values(write.accounts).some((a) => a?.fid === cast.fid) ? <ThankButton cast={cast} /> : <TipButton fid={cast.fid} cast={cast} />}
              <span className="more-wrap">
                <button className={moreMenu || openMenu ? 'open' : ''} onClick={() => setMoreMenu(!moreMenu)} title={t('More')} aria-label={t('More')} aria-expanded={moreMenu}>
                  ···
                </button>
                {moreMenu && (
                  <span className="recast-menu more-menu" role="menu" ref={dropDownIfClipped}>
                    <button role="menuitem" onClick={copy}>
                      🔗 {copied ? t('Copied ✓') : t('Copy link')}
                    </button>
                    <button role="menuitem" onClick={() => (setMoreMenu(false), setOpenMenu(!openMenu))}>
                      ↗ {t('Open in…')}
                    </button>
                    {mine && missingOnHs && (
                      <button
                        role="menuitem"
                        disabled={hsCopy === 'sending'}
                        title={t("Hypersnap doesn't have this cast, so replies to it show as unavailable there. This sends the same cast to Hypersnap.")}
                        onClick={sendToHs}
                      >
                        🫰 {hsCopy === 'sending' ? t('Sending…') : t('Send to Hypersnap')}
                      </button>
                    )}
                    {miniApp && (
                      <button
                        role="menuitem"
                        className="mute"
                        title={t('Hide casts with this mini app everywhere on this device')}
                        onClick={() => {
                          setMoreMenu(false);
                          if (confirm(t('Mute {app}? Casts with this mini app will be hidden in every feed.', { app: miniApp.name }))) muteApp(miniApp);
                        }}
                      >
                        🧩 {t('Mute mini app')}
                      </button>
                    )}
                    <button
                      role="menuitem"
                      className="mute"
                      title={t("Hide this account's casts everywhere on this device")}
                      onClick={() => {
                        setMoreMenu(false);
                        const who = p?.username ? `@${p.username}` : `fid ${cast.fid}`;
                        if (confirm(t('Mute {who}? Their casts will be hidden in every feed.', { who }))) onMute(cast.fid, p?.username);
                      }}
                    >
                      🔇 {t('Mute')}
                    </button>
                  </span>
                )}
              </span>
            </div>
          </div>
        )}
        {failed && <div className="error">{failed}</div>}
        {hsCopy === 'sent' && <div className="hint">{t('🫰 Sent to Hypersnap')}</div>}
        {hsCopy && hsCopy !== 'sent' && hsCopy !== 'sending' && <div className="error">{t(hsCopy)}</div>}
        {/* The cast a thread is about: who liked it and who recast it */}
        {inThread && !branch && counts && <ReactedBy cast={cast} likes={counts.likes + plus('like')} recasts={counts.recasts + plus('recast')} />}
        {/* In a thread, a cast above or below the focus with replies of its own: open them (Back comes back here) */}
        {branch && (counts?.replies ?? 0) > shownBelow && (
          <button className="link tv-branch" onClick={(e) => (e.stopPropagation(), openThread(cast))}>
            {shownBelow
              ? t(counts!.replies - shownBelow === 1 ? 'Show {n} more reply ›' : 'Show {n} more replies ›', { n: counts!.replies - shownBelow })
              : t(counts!.replies === 1 ? 'Show {n} reply ›' : 'Show {n} replies ›', { n: counts!.replies })}
          </button>
        )}
        {openMenu && (
          <nav className="open-menu" aria-label={t('Open this cast in')}>
            {[...(linkcastUrl ? [{ label: 'Linkcast', href: linkcastUrl }] : []), ...openLinks(cast.network, cast, p?.username)].map((l) => (
              <a key={l.label} href={l.href} target="_blank" rel="noreferrer noopener" onClick={() => setOpenMenu(false)}>
                {l.label}
              </a>
            ))}
            <span className="open-credit">
              {t('Client list from')}{' '}
              <a href="https://forkcaster.xyz" target="_blank" rel="noreferrer noopener">
                Forkcaster
              </a>
            </span>
          </nav>
        )}
      </div>
    </article>
  );
}

// Cast menus open upward; near the top of a feed or window that would be cut off, so open downward there
function dropDownIfClipped(el: HTMLElement | null) {
  if (!el) return;
  let box = el.parentElement;
  while (box && getComputedStyle(box).overflowY === 'visible') box = box.parentElement;
  if (el.getBoundingClientRect().top < Math.max(box ? box.getBoundingClientRect().top : 0, 0)) el.classList.add('down');
}

// One malformed cast should never take the whole board down: it just disappears.
export class CastBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  render() {
    return this.state.broken ? null : this.props.children;
  }
}
