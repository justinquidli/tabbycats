// Notifications: what happens to an account's casts. Likes and recasts are grouped on the cast
// they're about; replies, quotes and mentions show as full casts you can answer.
// Older activity comes from the nodes (recent casts, mentions, followers); new activity arrives
// live from the same stream every other feed uses.
import { ipfsRetry, isStickerUrl } from './stickers';
import { locale, t } from './i18n';
const tr = t; // (TreatItem's own `t` is the treat)
import { Fragment, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { reportAlert } from './alerts';
import { sinceLabel } from './seen';
import {
  type Cast,
  type CastId,
  type Network,
  getCast,
  getCastsByFid,
  getFollowers,
  getMentions,
  getNotificationIds,
  getQuoteIds,
  getReactions,
  getReplies,
  resolveHandle,
} from './api';
import { CastBoundary, CastCard, TextWithNames, findCast, timeAgo, useProfile } from './CastCard';
import { type ReceivedTreat, type TreatFrom, TurnOnTreats, treatAmount, treatTxLink, useReceivedTreats } from './treat';
import { ProfileHover } from './ProfileCard';
import { openThread } from './ThreadView';
import { watchAccount } from './firehose';
import { FIRST_NATIVE_FID, type Source, mergeByHash, useCombinedFirehose } from './sources';
import { type PackUses, useMyStickerUses } from './stickeruse';

const OWN_CASTS = 25; // how many of your latest casts to check for likes and replies
const PAGE = 40;
// Replies to older casts come from Hypersnap's notifications list, which never has casts signed with Farcaster
// keys added after the split (TabbyCats' own Farcaster sign-ins among them). Farcaster has no such list, so
// on Farcaster the replies under your casts from the last two weeks (up to 100) are looked up directly.
const OLDER_CASTS = 100;
const OLDER_DAYS = 14;
const FOLLOWUP_CHECKS = 40; // direct replies to look under for the replier's own follow-ups
// Replies, mentions and quotes that arrived live are kept on this device for two weeks: some can't be found
// again later (a Farcaster-only quote is on no list Farcaster or Hypersnap offers), so a reload lost them
const KEPT_DAYS = 14;
const KEPT_MAX = 200;
const keptKey = (fid: number) => `tabbycats:notifs-kept:${fid}`;
type KeptItem = { cast: Cast; why: Why };
function loadKept(fid: number): KeptItem[] {
  try {
    const since = Date.now() - KEPT_DAYS * 86400000;
    const all = JSON.parse(localStorage.getItem(keptKey(fid)) ?? '[]');
    return Array.isArray(all) ? all.filter((x) => typeof x?.cast?.hash === 'string' && x.cast.ts >= since && x.why) : [];
  } catch {
    return []; // storage unavailable: this visit only
  }
}
function mergeKept(...lists: KeptItem[][]): KeptItem[] {
  const since = Date.now() - KEPT_DAYS * 86400000;
  const byHash = new Map<string, KeptItem>();
  for (const list of lists) {
    for (const item of list) {
      if (typeof item?.cast?.hash !== 'string' || item.cast.ts < since || !item.why) continue;
      const prev = byHash.get(item.cast.hash);
      if (!prev) {
        byHash.set(item.cast.hash, item);
      } else {
        const on = [...new Set([...(prev.cast.on ?? [prev.cast.network]), ...(item.cast.on ?? [item.cast.network])])];
        const prevKeys = prev.cast.signers ?? (prev.cast.signer ? { [prev.cast.network]: prev.cast.signer } : {});
        const nextKeys = item.cast.signers ?? (item.cast.signer ? { [item.cast.network]: item.cast.signer } : {});
        const signers = { ...nextKeys, ...prevKeys };
        const cast = item.cast.network === 'farcaster' && prev.cast.network !== 'farcaster' ? { ...item.cast, on, signers } : { ...prev.cast, on, signers };
        byHash.set(item.cast.hash, { cast, why: prev.why });
      }
    }
  }
  return [...byHash.values()].sort((a, b) => b.cast.ts - a.cast.ts).slice(0, KEPT_MAX);
}
function sameKept(a: KeptItem[], b: KeptItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].cast.hash !== b[i].cast.hash || a[i].why !== b[i].why) return false;
    const an = a[i].cast.on ?? [a[i].cast.network];
    const bn = b[i].cast.on ?? [b[i].cast.network];
    if (an.length !== bn.length || an.some((n) => !bn.includes(n))) return false;
  }
  return true;
}

interface Actor {
  fid: number;
  network: Network;
  ts: number;
}
interface Reaction extends Actor {
  kind: 'like' | 'recast';
  target: CastId;
}
type Why = 'reply' | 'followup' | 'thread' | 'quote' | 'mention';

type Item =
  | { type: 'reactions'; key: string; ts: number; target: CastId; cast?: Cast; likes: Actor[]; recasts: Actor[] }
  | { type: 'follows'; key: string; ts: number; actors: Actor[] }
  | { type: 'cast'; key: string; ts: number; cast: Cast; why: Why }
  | { type: 'treat'; key: string; ts: number; treat: ReceivedTreat }
  | { type: 'stickers'; key: string; ts: number; packs: PackUses[] };

interface Backlog {
  own: Cast[];
  reactions: Reaction[];
  casts: { cast: Cast; why: Why }[];
  follows: Actor[];
}

const networksFor = (source: Source, fid: number): Network[] =>
  source === 'combined' ? (fid >= FIRST_NATIVE_FID ? ['hypersnap'] : ['farcaster', 'hypersnap']) : [source];

// `replies`: hashes of casts that replied to you (or followed up). Someone adding to their own reply
// to you ("here's what I meant") is a follow-up; anyone else's reply under it isn't news to you.
// `thread`: hashes of casts in threads you started (your casts and the replies under them), when
// the tab is set to include replies anywhere in those threads.
function whyFor(c: Cast, fid: number, replies?: Set<string>, thread?: Set<string>): Why | null {
  if (c.fid === fid) return null; // your own casts aren't news to you
  if (c.parent?.fid === fid) return 'reply';
  if (c.parent && c.parent.fid === c.fid && replies?.has(c.parent.hash)) return 'followup';
  if (c.parent && thread?.has(c.parent.hash)) return 'thread';
  if (c.embeds.some((e) => e.castId?.fid === fid)) return 'quote';
  if (c.mentions.includes(fid)) return 'mention';
  return null;
}

// onProgress: what's in so far, every 1.5s, so a slow connection shows notifications as they arrive
// instead of a blank tab until the last of a few hundred lookups is back
async function loadBacklog(networks: Network[], fid: number, threads: boolean, onProgress?: (b: Backlog) => void): Promise<Backlog> {
  const quiet = <T,>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
  const own = mergeByHash(
    await Promise.all(networks.map(async (n) => ({ network: n, casts: await quiet(getCastsByFid(n, fid, OWN_CASTS), []) }))),
  ).slice(0, OWN_CASTS);
  const reactions: Reaction[] = [];
  const casts: { cast: Cast; why: Why }[] = [];
  const follows: Actor[] = [];
  let checks = 0;
  const tick = onProgress ? setInterval(() => onProgress({ own, reactions: [...reactions], casts: [...casts], follows: [...follows] }), 1500) : undefined;
  // Follow-ups: the replier's own replies under their reply to you (one level, a few at most)
  const followUps = async (n: Network, reply: Cast) => {
    if (checks++ >= FOLLOWUP_CHECKS) return;
    for (const r of await quiet(getReplies(n, { fid: reply.fid, hash: reply.hash }), []))
      if (r.fid === reply.fid) casts.push({ cast: r, why: 'followup' });
      else if (threads && r.fid !== fid) casts.push({ cast: r, why: 'thread' }); // someone else answering them, in your thread
  };
  // Hypersnap's notifications list never includes quotes, so look up quotes directly on your casts
  const seenQuotes = new Set<string>();
  const loadQuotes = async (target: Cast) => {
    const ids = await quiet(getQuoteIds(target.hash), []);
    const todo = ids.filter((id) => {
      if (id.fid === fid) return false;
      if (!networks.includes('hypersnap') && id.fid >= FIRST_NATIVE_FID) return false;
      if (seenQuotes.has(id.hash)) return false;
      seenQuotes.add(id.hash);
      return true;
    });
    const found = await Promise.all(todo.map((id) => findCast(id, networks[0]).catch(() => null)));
    for (const c of found) {
      if (!c) continue;
      // Quotes come from Hypersnap's index, so Hypersnap has a copy too
      const withOn =
        networks.includes('hypersnap') && c.network !== 'hypersnap'
          ? { ...c, on: [...new Set([...(c.on ?? [c.network]), 'hypersnap' as Network])] }
          : c;
      const why = whyFor(withOn, fid);
      if (why) casts.push({ cast: withOn, why });
    }
  };
  try {
    await Promise.all([
      ...own.flatMap((c) =>
        networks.map(async (n) => {
          const target = { fid: c.fid, hash: c.hash };
          const [rs, replies] = await Promise.all([quiet(getReactions(n, target), []), quiet(getReplies(n, target), [])]);
          for (const r of rs) if (r.fid !== fid) reactions.push({ ...r, network: n, target });
          const direct = replies.filter((r) => r.fid !== fid);
          for (const r of direct) casts.push({ cast: r, why: 'reply' });
          await Promise.all(direct.map((r) => followUps(n, r)));
        }),
      ),
      ...own.map((c) => loadQuotes(c)),
      // Older casts from the last two weeks (up to OLDER_CASTS): direct Farcaster replies and quotes on both networks
      (async () => {
        const since = Date.now() - OLDER_DAYS * 86400000;
        const ownHashes = new Set(own.map((c) => c.hash));
        const byNet = await Promise.all(
          networks.map(async (n) => ({ network: n, casts: await quiet(getCastsByFid(n, fid, OLDER_CASTS), []) })),
        );
        const olderAll = mergeByHash(byNet).filter((c) => !ownHashes.has(c.hash) && c.ts >= since);
        const olderFc = networks.includes('farcaster')
          ? (byNet.find((x) => x.network === 'farcaster')?.casts ?? []).filter((c) => !ownHashes.has(c.hash) && c.ts >= since)
          : [];
        await Promise.all([
          ...olderFc.map(async (c) => {
            for (const r of await quiet(getReplies('farcaster', { fid: c.fid, hash: c.hash }), [])) if (r.fid !== fid) casts.push({ cast: r, why: 'reply' });
          }),
          ...olderAll.map((c) => loadQuotes(c)),
        ]);
      })(),
      // Replies, mentions and quotes on any of your casts (not only the latest few), from the node's notifications
      (async () => {
        const ids = await quiet(getNotificationIds(fid), []);
        const found = await Promise.all(ids.slice(0, 80).map((id) => findCast(id, networks[0]).catch(() => null)));
        for (const c of found) {
          if (!c) continue;
          const why = whyFor(c, fid);
          if (why) casts.push({ cast: c, why });
        }
        // A reply to an older cast of yours (past the latest few): the replier's follow-ups under it too
        await Promise.all(found.filter((c): c is Cast => !!c && whyFor(c, fid) === 'reply').map((c) => followUps(networks[0], c)));
      })(),
      ...networks.map(async (n) => {
        for (const c of await quiet(getMentions(n, fid), [])) {
          const why = whyFor(c, fid);
          if (why) casts.push({ cast: c, why });
        }
        for (const f of await quiet(getFollowers(n, fid), [])) follows.push({ ...f, network: n });
      }),
    ]);
  } finally {
    clearInterval(tick);
  }
  return { own, reactions, casts, follows };
}

// ---- small pieces ----
function Face({ a }: { a: Actor }) {
  const p = useProfile(a.network, a.fid);
  return (
    <ProfileHover network={a.network} fid={a.fid}>
      {p?.pfp ? <img className="notif-face" src={p.pfp} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <span className="notif-face">🐈</span>}
    </ProfileHover>
  );
}
function Name({ a }: { a: Actor }) {
  const p = useProfile(a.network, a.fid);
  return (
    <ProfileHover network={a.network} fid={a.fid}>
      <b>{p?.display || (p?.username ? `@${p.username}` : `fid ${a.fid}`)}</b>
    </ProfileHover>
  );
}
// "A, B and 3 others liked" · "A、B ほか3人がいいねしました" · "A, B 외 3명이 좋아요를 눌렀어요"
// (Japanese and Korean put the verb last, so the sentence is built, not translated word by word)
function Who({ actors, verb }: { actors: Actor[]; verb: 'liked' | 'recast' | 'followed you' }) {
  const [a, b] = actors;
  const others = actors.length - 2;
  if (locale === 'ja' || locale === 'ko')
    return (
      <span>
        <Name a={a} />
        {b && (locale === 'ja' ? '、' : ', ')}
        {b && <Name a={b} />}
        {locale === 'ja' ? `${others > 0 ? ` ほか${others}人` : ''}が${t(verb)}` : `${others > 0 ? ` 외 ${others}명이` : '님이'} ${t(verb)}`}
      </span>
    );
  return (
    <span>
      <Name a={a} />
      {b && (others > 0 ? ', ' : ' and ')}
      {b && <Name a={b} />}
      {others > 0 && ` and ${others} ${others === 1 ? 'other' : 'others'}`} {verb}
    </span>
  );
}
function Faces({ actors }: { actors: Actor[] }) {
  // Someone who liked and recast is one face, not two
  const seen = new Set<number>();
  const once = actors.filter((a) => !seen.has(a.fid) && seen.add(a.fid));
  return (
    <span className="notif-faces">
      {once.slice(0, 4).map((a) => (
        <Face key={`${a.network}:${a.fid}`} a={a} />
      ))}
    </span>
  );
}

function ReactionsItem({ item }: { item: Extract<Item, { type: 'reactions' }> }) {
  return (
    <div className="notif">
      <div className="notif-head">
        <Faces actors={[...item.likes, ...item.recasts]} />
        <time title={new Date(item.ts).toLocaleString()}>{timeAgo(item.ts)}</time>
      </div>
      {item.likes.length > 0 && (
        <div className="notif-line">
          ❤️ <Who actors={item.likes} verb="liked" />
        </div>
      )}
      {item.recasts.length > 0 && (
        <div className="notif-line">
          🔁 <Who actors={item.recasts} verb="recast" />
        </div>
      )}
      {/* Tap to open your cast's thread (the whole text and its replies) */}
      <button className="notif-own" onClick={() => item.cast && openThread(item.cast)} title={t('Open the thread')}>
        {item.cast ? <OwnCast cast={item.cast} /> : t('One of your casts')}
      </button>
    </div>
  );
}

// Your cast, as a reminder of what was liked: its text, and a small picture of its first image,
// GIF or sticker (a sticker-only reply has no text at all)
const PICTURE = /\.(png|jpe?g|gif|webp|avif)(\?|#|$)/i;
function OwnCast({ cast }: { cast: Cast }) {
  const url = cast.embeds.map((e) => e.url).find((u) => u && /^https:\/\//.test(u) && (PICTURE.test(u) || u.includes('imagedelivery.net')));
  const src = url?.split('#')[0];
  const sticker = !!url && isStickerUrl(url);
  return (
    <>
      {/* a picture-only cast is just its picture (named for screen readers) */}
      {src && <img className={`notif-thumb${sticker ? ' sticker' : ''}${cast.text ? '' : ' alone'}`} src={src} alt={cast.text ? '' : sticker ? t('Your sticker') : t('Your image')} loading="lazy" referrerPolicy="no-referrer" />}
      {cast.text ? <TextWithNames cast={cast} /> : src ? null : cast.embeds.length ? t('📎 (a cast with attachments)') : '…'}
    </>
  );
}

function FollowsItem({ item }: { item: Extract<Item, { type: 'follows' }> }) {
  return (
    <div className="notif">
      <div className="notif-head">
        <Faces actors={item.actors} />
        <time title={new Date(item.ts).toLocaleString()}>{timeAgo(item.ts)}</time>
      </div>
      <div className="notif-line">
        👥 <Who actors={item.actors} verb="followed you" />
      </div>
    </div>
  );
}

const safeHttps = (u?: string | null) => (u && /^https:\/\//.test(u) ? u : null);

function monogramFor(label: string) {
  const ch = label.replace(/^@/, '').trim().match(/[\p{L}\p{N}]/u)?.[0];
  return ch ? ch.toUpperCase() : '?';
}

function AvatarImage({ src, label }: { src?: string | null; label: string }) {
  const [brokenSrc, setBrokenSrc] = useState<string | null>(null);
  if (src && brokenSrc !== src) {
    return <img className="pfp" src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBrokenSrc(src)} />;
  }
  return (
    <span className="pfp treat-monogram" aria-hidden="true">
      {monogramFor(label)}
    </span>
  );
}

// Separate component so useProfile is only invoked when the treat has a Farcaster/Hypersnap fid
function TreatFidContent({
  from,
  ts,
  amount,
  chainText,
  note,
  footer,
}: {
  from: TreatFrom & { fid: number };
  ts: number;
  amount: string;
  chainText: string;
  note?: string | null;
  footer: ReactNode;
}) {
  const net: Network = from.network ?? (from.fid >= FIRST_NATIVE_FID ? 'hypersnap' : 'farcaster');
  const p = useProfile(net, from.fid);
  const display = p?.display || p?.username || from.username || `fid ${from.fid}`;
  const handle = p?.username || from.username || null;
  return (
    <div className="cast treat-card">
      <ProfileHover network={net} fid={from.fid}>
        <AvatarImage src={p?.pfp} label={display} />
      </ProfileHover>
      <div className="cast-body treat-body">
        <header className="cast-head">
          <ProfileHover network={net} fid={from.fid}>
            <span className="who-name">
              <span className="display">{display}</span>
            </span>
            {handle && <span className="handle">@{handle}</span>}
          </ProfileHover>
          <span className="dot">·</span>
          <time title={new Date(ts).toLocaleString()}>{timeAgo(ts)}</time>
        </header>
        <div className="treat-amount-row">
          <span className="treat-amount">
            {amount}
            {chainText && <span className="treat-chain">{chainText}</span>}
          </span>
        </div>
        {note && <p className="treat-note-shown">“{tr(note)}”</p>}
        {footer}
      </div>
    </div>
  );
}

// Sent treat card: aligned with CastCard notifications (type explainer above, 36px avatar + body)
function TreatItem({ treat: t, fid, onUnpin }: { treat: ReceivedTreat; fid: number; onUnpin?: () => void }) {
  const tx = treatTxLink(t);
  const amount = t.decimals === null ? tr('A treat') : `+${treatAmount(t)} ${t.symbol ?? tr('tokens')}`;
  const chainText = t.chain ? tr(' on {chain}', { chain: t.chain }).trim() : '';
  const links: ReactNode[] = [];
  if (t.cast)
    links.push(
      <button key="cast" className="link" onClick={() => findCast({ fid, hash: t.cast! }, 'farcaster').then((c) => c && openThread(c))}>
        {tr('On your cast')}
      </button>,
    );
  if (tx)
    links.push(
      <a key="tx" href={tx} target="_blank" rel="noreferrer noopener">
        {tr('Receipt ↗')}
      </a>,
    );

  const hasFid = typeof t.from?.fid === 'number' && t.from.fid > 0;
  const connectDisplay = !hasFid && t.from ? t.from.name || t.from.username || null : null;
  const connectHandle = !hasFid && t.from?.username && t.from.username !== connectDisplay ? t.from.username : null;
  const connectUrl = !hasFid ? safeHttps(t.from?.url) : null;
  const connectPfp = !hasFid ? safeHttps(t.from?.pfp) : null;
  const hasSender = hasFid || !!connectDisplay;

  const footer = (
    <>
      <div className="notif-foot treat-foot">
        <a className="powered-by treat-wallet" href="https://wallet.quidli.xyz/wallet" target="_blank" rel="noreferrer noopener">
          {hasSender && <img src="/quidli-wallet.svg" alt="" width={14} height={14} />}
          {hasSender ? tr('Quidli Wallet ↗') : tr('Open in Quidli Wallet ↗')}
        </a>
        {links.length > 0 && (
          <span className="treat-foot-links">
            {links.map((el, i) => (
              <Fragment key={i}>
                {i > 0 && (
                  <span className="treat-sep" aria-hidden="true">
                    ·
                  </span>
                )}
                {el}
              </Fragment>
            ))}
          </span>
        )}
      </div>
      <div className="treat-setup">
        <TurnOnTreats className="link treat-spend" />
      </div>
    </>
  );

  return (
    <div className="notif-cast">
      <div className="notif-why treat-why">
        <span>🐟 {tr('Sent you a treat')}</span>
        {onUnpin && (
          <button className="link treat-dismiss" onClick={onUnpin}>
            {tr('Dismiss')}
          </button>
        )}
      </div>
      {hasFid ? (
        <TreatFidContent from={t.from as TreatFrom & { fid: number }} ts={t.ts} amount={amount} chainText={chainText} note={t.note} footer={footer} />
      ) : (
        <div className="cast treat-card">
          {connectDisplay ? (
            connectUrl ? (
              <a className="treat-avatar-link" href={connectUrl} target="_blank" rel="noreferrer noopener">
                <AvatarImage src={connectPfp} label={connectDisplay} />
              </a>
            ) : (
              <AvatarImage src={connectPfp} label={connectDisplay} />
            )
          ) : (
            <a className="treat-wallet-slot" href="https://wallet.quidli.xyz/wallet" target="_blank" rel="noreferrer noopener" aria-label="Quidli Wallet">
              <img src="/quidli-wallet.svg" alt="" width={34} height={34} />
            </a>
          )}
          <div className="cast-body treat-body">
            {connectDisplay ? (
              <>
                <header className="cast-head">
                  {connectUrl ? (
                    <a className="treat-sender-link" href={connectUrl} target="_blank" rel="noreferrer noopener">
                      <span className="display">{connectDisplay}</span>
                      {connectHandle && <span className="handle">@{connectHandle}</span>}
                    </a>
                  ) : (
                    <>
                      <span className="display">{connectDisplay}</span>
                      {connectHandle && <span className="handle">@{connectHandle}</span>}
                    </>
                  )}
                  <span className="dot">·</span>
                  <time title={new Date(t.ts).toLocaleString()}>{timeAgo(t.ts)}</time>
                </header>
                <div className="treat-amount-row">
                  <span className="treat-amount">
                    {amount}
                    {chainText && <span className="treat-chain">{chainText}</span>}
                  </span>
                </div>
              </>
            ) : (
              <header className="cast-head">
                <span className="display">{amount}</span>
                {chainText && <span className="handle">{chainText}</span>}
                <span className="dot">·</span>
                <time title={new Date(t.ts).toLocaleString()}>{timeAgo(t.ts)}</time>
              </header>
            )}
            {t.note && <p className="treat-note-shown">“{tr(t.note)}”</p>}
            {footer}
          </div>
        </div>
      )}
    </div>
  );
}

// "🐾 Your stickers were used 18 times today": one card a day for accounts that made a sticker pack.
// Tap to see the casts; "Turn off sticker counts" turns it off right there (and back on in the tab's settings).
const netOf = (fid: number): Network => (fid >= FIRST_NATIVE_FID ? 'hypersnap' : 'farcaster');
// Where they were used, most first ("Terminus: 3", "Quilcast: 1"…; keys with no app behind them last)
function breakdown(apps: Map<string, number>): [string, number][] {
  return [...apps].sort((a, b) => (a[0] === 'Other' ? 1 : b[0] === 'Other' ? -1 : b[1] - a[1])).map(([a, n]) => [a === 'Other' ? t('Elsewhere') : a, n]);
}

function StickersItem({ packs, off, onOff, pinned, onPin }: { packs: PackUses[]; off: boolean; onOff: () => void; pinned: boolean; onPin?: (on: boolean) => void }) {
  const total = packs.reduce((n, p) => n + p.n, 0);
  const per = new Map<string, number>();
  const apps = new Map<string, number>();
  for (const p of packs) {
    for (const [img, n] of Object.entries(p.s)) per.set(img, (per.get(img) ?? 0) + n);
    for (const [app, n] of Object.entries(p.a ?? {})) apps.set(app, (apps.get(app) ?? 0) + n);
  }
  const top = [...per].sort((a, b) => b[1] - a[1]).slice(0, 4);
  const where = breakdown(apps);
  const [showWhere, setShowWhere] = useState(false);
  const ts = Math.max(...packs.map((p) => p.t ?? 0));
  if (off)
    return (
      <div className="notif">
        <div className="notif-line">{t("🐾 Turned off. Turn it back on in this tab's settings.")}</div>
      </div>
    );
  return (
    <div className="notif">
      {/* Counts only: a sticker is aimed at someone else, not at its maker, so never who or which casts */}
      <div className="notif-head">
        <div className="notif-line">
          {locale === 'en' ? (
            <>
              🐾 Your stickers were used <b>{total === 1 ? 'once' : `${total} times`}</b> today
            </>
          ) : (
            <>
              {/* the count sits inside the sentence, where each language puts it */}
              {(() => {
                const [before, after] = t('🐾 Your stickers were used {count} today', { count: '\u0000' }).split('\u0000');
                return (
                  <>
                    {before}
                    <b>{t('{n} times', { n: total })}</b>
                    {after}
                  </>
                );
              })()}
            </>
          )}
        </div>
        <span className="notif-head-end">
          <time title={new Date(ts).toLocaleString()}>{timeAgo(ts)}</time>
          {onPin && (
            <button className={pinned ? 'notif-pin on' : 'notif-pin'} onClick={() => onPin(!pinned)} title={pinned ? t('Unpin') : t('Pin to the top')} aria-label={pinned ? t('Unpin') : t('Pin to the top')} aria-pressed={pinned}>
              📌
            </button>
          )}
        </span>
      </div>
      {/* Where they were used: on hover (desktop), or tap the stickers (anywhere) */}
      <div className="notif-stickers" title={where.length ? where.map(([a, n]) => `${a}: ${n}`).join('\n') : undefined} onClick={() => where.length && setShowWhere(!showWhere)} role={where.length ? 'button' : undefined}>
        {top.map(([img, n]) => (
          <span key={img}>
            <img src={img} alt="" loading="lazy" referrerPolicy="no-referrer" onError={ipfsRetry} />×{n}
          </span>
        ))}
      </div>
      {showWhere && where.length > 0 && (
        <dl className="notif-where">
          {where.map(([a, n]) => (
            <div key={a}>
              <dt>{a}:</dt>
              <dd>{n}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="notif-foot">
        <button className="link" onClick={onOff}>
          {t('Turn off sticker counts')}
        </button>
      </div>
    </div>
  );
}

const WHY_LABEL: Record<Why, string> = { reply: '💬 Replied to you', followup: '💬 Followed up', thread: '🧵 Replied in your thread', quote: '🗨️ Quoted you', mention: '@ Mentioned you' };
const whyLabel = (w: Why) => t(WHY_LABEL[w]);

export function Notifications({
  source,
  handle,
  muted,
  onMute,
  threads = false,
  stickers = true,
  pinStickers = false,
  onStickers,
  onPinStickers,
  onOwner,
  onLatest,
  boardId,
  background = false,
  since,
  catchupRef,
  onUnread,
  onDismissCatchup,
}: {
  source: Source;
  handle: string;
  muted: Set<string>;
  onMute: (fid: number, username?: string) => void;
  threads?: boolean;
  stickers?: boolean;
  pinStickers?: boolean;
  onStickers?: (on: boolean) => void;
  onPinStickers?: (on: boolean) => void;
  onOwner?: () => void;
  onLatest?: (ts: number) => void; // the newest reply, mention or quote (a board you're not on shows a dot for it)
  boardId?: string;
  background?: boolean; // running out of sight for a board you're not on: nothing counts as seen
  since?: number; // previous visit's watermark, for the "new since last visit" divider
  catchupRef?: RefObject<HTMLDivElement>;
  onUnread?: (count: number, newestTs: number) => void;
  onDismissCatchup?: () => void;
}) {
  const mountedAt = useRef(Date.now());
  const seededAlerts = useRef<{ fid?: number; done: boolean; keys: Set<string> }>({ done: false, keys: new Set() });
  const fh = useCombinedFirehose();
  const [fid, setFid] = useState<number>();
  const [backlog, setBacklog] = useState<Backlog | null>(null);
  const [done, setDone] = useState(false); // the backlog is all in (until then it fills in as it arrives)
  const [error, setError] = useState('');
  const [extra, setExtra] = useState<Map<string, Cast>>(new Map()); // your older casts that got a live like
  const [kept, setKept] = useState<{ fid?: number; items: KeptItem[] }>({ items: [] });
  if (fid && kept.fid !== fid) setKept({ fid, items: loadKept(fid) });
  // Keep what arrives live (see KEPT_DAYS); merge against localStorage before writing so multiple
  // tabs or background boards never clobber each other, and update when a cast's second network arrives
  useEffect(() => {
    if (!fid || kept.fid !== fid) return;
    const byHash = new Map(kept.items.map((x) => [x.cast.hash, x]));
    const cutoff = kept.items.length >= KEPT_MAX ? kept.items[kept.items.length - 1].cast.ts : 0;
    const fresh: KeptItem[] = [];
    for (const c of fh.casts) {
      if (c.fid === fid) continue;
      const why = whyFor(c, fid);
      if (!why) continue;
      const prev = byHash.get(c.hash);
      if (!prev && c.ts <= cutoff) continue;
      const seen = c.on ?? [c.network];
      const prevSeen = prev ? prev.cast.on ?? [prev.cast.network] : [];
      if (!prev || seen.some((n) => !prevSeen.includes(n))) fresh.push({ cast: c, why });
    }
    if (!fresh.length) return;
    const items = mergeKept(fresh, kept.items, loadKept(fid));
    if (sameKept(items, kept.items)) return;
    setKept({ fid, items });
    try {
      localStorage.setItem(keptKey(fid), JSON.stringify(items));
    } catch {
      /* full or unavailable: this visit only */
    }
  }, [fh.casts, fid, kept]);
  useEffect(() => {
    if (!fid) return;
    const key = keptKey(fid);
    const onStorage = (e: StorageEvent) => {
      if (e.key === key) setKept((prev) => (prev.fid === fid ? { fid, items: mergeKept(prev.items, loadKept(fid)) } : prev));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [fid]);
  const [limit, setLimit] = useState(PAGE);
  const uses = useMyStickerUses(fid);
  const [justOff, setJustOff] = useState(false);
  useEffect(() => {
    if (uses.owner) onOwner?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uses.owner]);

  useEffect(() => {
    let live = true;
    setFid(undefined);
    setBacklog(null);
    setError('');
    resolveHandle(source === 'hypersnap' ? 'hypersnap' : 'farcaster', handle)
      .catch((e) => (source === 'combined' ? resolveHandle('hypersnap', handle) : Promise.reject(e))) // a Hypersnap-only handle
      .then(
      (f) => live && setFid(f),
      (e) => live && setError((e as Error).message),
    );
    return () => {
      live = false;
    };
  }, [source, handle]);

  useEffect(() => {
    if (!fid) return;
    const unwatch = watchAccount(fid); // ask the live stream to keep likes and follows aimed at you
    let live = true;
    setBacklog(null);
    setDone(false);
    loadBacklog(networksFor(source, fid), fid, threads, (b) => live && setBacklog(b)).then(
      (b) => {
        if (!live) return;
        setBacklog(b);
        setDone(true);
      },
      () => live && setError(t("Couldn't load notifications right now.")),
    );
    return () => {
      live = false;
      unwatch();
    };
  }, [source, fid, threads]);

  const nets = useMemo(() => (fid ? networksFor(source, fid) : []), [source, fid]);
  const liveActions = useMemo(
    () => (fid ? fh.actions.filter((a) => a.targetFid === fid && a.fid !== fid && nets.includes(a.network)) : []),
    [fh.actions, fid, nets],
  );

  // A live like on an older cast: fetch that cast so the card can show what was liked
  const ownByHash = useMemo(() => new Map((backlog?.own ?? []).map((c) => [c.hash, c])), [backlog]);
  useEffect(() => {
    const missing = liveActions.filter((a) => a.target && !ownByHash.has(a.target.hash) && !extra.has(a.target.hash));
    if (!missing.length) return;
    const seen = new Set<string>();
    for (const a of missing) {
      if (seen.has(a.target!.hash)) continue;
      seen.add(a.target!.hash);
      getCast(a.network, a.target!).then(
        (c) => c && setExtra((m) => new Map(m).set(c.hash, c)),
        () => {},
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveActions, ownByHash]);

  // Only when it's your own account (signed with your key); looked at again whenever something new arrives
  const mine = useMemo(() => (fid ? fh.casts.filter((c) => whyFor(c, fid)).length : 0), [fh.casts, fid]);
  const treats = useReceivedTreats(fid, mine + liveActions.length);
  // Treats you haven't seen yet sit on top for this visit (a treat from days ago shouldn't be buried under
  // newer likes); next time they're in their place by time. What counts as seen: what was here last visit.
  const seenKey = `tabbycats:treats-seen:${fid}`;
  const seenBefore = useRef<{ fid?: number; keys: Set<string> }>({ keys: new Set() });
  if (seenBefore.current.fid !== fid) {
    let keys: string[] = [];
    try {
      keys = JSON.parse(localStorage.getItem(seenKey) ?? '[]');
    } catch {
      /* storage unavailable: everything counts as new */
    }
    seenBefore.current = { fid, keys: new Set(Array.isArray(keys) ? keys : []) };
  }
  const treatKey = (t: ReceivedTreat) => `t:${t.hash ?? t.ts}`;
  const [unpinned, setUnpinned] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!fid || !treats.length || background) return;
    try {
      localStorage.setItem(seenKey, JSON.stringify(treats.map(treatKey).slice(0, 100)));
    } catch {
      /* ignore */
    }
  }, [treats, fid, seenKey]);
  const items = useMemo(() => {
    if (!fid || !backlog) return [];
    const isMuted = (f: number) => muted.has(`farcaster:${f}`) || muted.has(`hypersnap:${f}`);
    const onNet = (c: Cast) => source === 'combined' || (c.on ?? [c.network]).includes(source as Network);

    // Likes and recasts, grouped on the cast they're about; each person counted once
    const reactions: Reaction[] = [...backlog.reactions, ...liveActions.filter((a) => a.kind !== 'follow').map((a) => ({ ...a, kind: a.kind as 'like' | 'recast', target: a.target! }))];
    const groups = new Map<string, Extract<Item, { type: 'reactions' }>>();
    const counted = new Set<string>();
    for (const r of reactions.sort((a, b) => b.ts - a.ts)) {
      if (isMuted(r.fid) || fh.removed.has(r.target.hash)) continue;
      const once = `${r.kind}:${r.fid}:${r.target.hash}`;
      if (counted.has(once)) continue;
      counted.add(once);
      let g = groups.get(r.target.hash);
      if (!g) {
        g = { type: 'reactions', key: `r:${r.target.hash}`, ts: r.ts, target: r.target, cast: ownByHash.get(r.target.hash) ?? extra.get(r.target.hash), likes: [], recasts: [] };
        groups.set(r.target.hash, g);
      }
      (r.kind === 'like' ? g.likes : g.recasts).push(r);
    }

    // Replies, quotes and mentions
    const castItems = new Map<string, Item>();
    // Replies to you so far (older and live), so a follow-up under one of them is recognized
    const replies = new Set(backlog.casts.filter((x) => x.why === 'reply' || x.why === 'followup').map((x) => x.cast.hash));
    for (const c of fh.casts) if (whyFor(c, fid) === 'reply') replies.add(c.hash);
    // Threads you started: your casts and everything found under them, growing as replies arrive
    // (oldest first, so a reply to a reply to a reply is still recognised)
    const thread = threads ? new Set([...backlog.own.map((c) => c.hash), ...backlog.casts.filter((x) => x.why !== 'quote' && x.why !== 'mention').map((x) => x.cast.hash)]) : undefined;
    const liveCasts = [...fh.casts].reverse().flatMap((c) => {
      if (thread && c.fid === fid) thread.add(c.hash); // your new casts and replies start or join threads
      const why = whyFor(c, fid, replies, thread);
      if (why && why !== 'quote' && why !== 'mention') thread?.add(c.hash);
      return why ? [{ cast: c, why }] : [];
    }).reverse();
    // The same cast often arrives from both networks: keep one, but remember every network it's
    // on, so replying to it reaches the same networks (a Hypersnap-only reply wouldn't show on Farcaster)
    const merged = new Map<string, { cast: Cast; why: Why }>();
    for (const { cast, why } of [...liveCasts, ...(kept.fid === fid ? kept.items : []), ...backlog.casts]) {
      const prev = merged.get(cast.hash);
      const on = [...new Set([...(prev ? prev.cast.on ?? [prev.cast.network] : []), ...(cast.on ?? [cast.network])])];
      merged.set(cast.hash, { cast: { ...(prev?.cast ?? cast), on }, why: prev?.why ?? why });
    }
    for (const { cast, why } of merged.values()) {
      if (isMuted(cast.fid) || fh.removed.has(cast.hash) || !onNet(cast)) continue;
      castItems.set(cast.hash, { type: 'cast', key: `c:${cast.hash}`, ts: cast.ts, cast, why });
    }

    // New followers, one group per day
    const days = new Map<string, Extract<Item, { type: 'follows' }>>();
    const followed = new Set<number>();
    const follows: Actor[] = [...backlog.follows, ...liveActions.filter((a) => a.kind === 'follow')];
    for (const f of follows.sort((a, b) => b.ts - a.ts)) {
      if (followed.has(f.fid) || isMuted(f.fid)) continue;
      followed.add(f.fid);
      const day = new Date(f.ts).toDateString();
      let g = days.get(day);
      if (!g) days.set(day, (g = { type: 'follows', key: `f:${day}`, ts: f.ts, actors: [] }));
      g.actors.push(f);
    }

    const treatItems: Item[] = treats.filter((t) => !t.from?.fid || !isMuted(t.from.fid)).map((t) => ({ type: 'treat', key: treatKey(t), ts: t.ts, treat: t }));
    const isNew = (it: Item) => !seenBefore.current.keys.has(it.key) && !unpinned.has(it.key);
    const newTreats = treatItems.filter(isNew);
    const oldTreats = treatItems.filter((it) => !isNew(it));
    const stickerItems: Item[] =
      (stickers || justOff) && uses.packs.length ? [{ type: 'stickers', key: 's:today', ts: Math.max(...uses.packs.map((p) => p.t ?? 0)), packs: uses.packs }] : [];
    const rest = [...groups.values(), ...castItems.values(), ...days.values(), ...oldTreats];
    // Today's sticker card sits by its latest use, or on top if the tab is set to keep it there
    return [...newTreats, ...(pinStickers ? [...stickerItems, ...rest.sort((a, b) => b.ts - a.ts)] : [...rest, ...stickerItems].sort((a, b) => b.ts - a.ts))];
  }, [pinStickers, fid, backlog, liveActions, fh.casts, fh.removed, muted, source, ownByHash, extra, treats, unpinned, threads, stickers, justOff, uses.packs, kept]);

  const latestCast = items.reduce((m, it) => (it.type === 'cast' && it.ts > m ? it.ts : m), 0);
  useEffect(() => {
    if (latestCast) onLatest?.(latestCast);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestCast]);

  // Report genuinely new high-signal notifications (replies, quotes, mentions, treats) for the tab
  // badge, Dock/taskbar App Badge, and opt-in desktop alerts. Never alerts on historical backlog.
  useEffect(() => {
    if (!fid || !done) return;
    if (seededAlerts.current.fid !== fid) {
      seededAlerts.current = { fid, done: false, keys: new Set() };
    }
    const highSignal = items.filter((it): it is Extract<Item, { type: 'cast' | 'treat' }> => it.type === 'cast' || it.type === 'treat');
    if (!seededAlerts.current.done) {
      for (const it of highSignal) {
        seededAlerts.current.keys.add(it.key);
        // If something arrived strictly after this tab opened (while backlog was still loading), alert on it
        if (it.ts > mountedAt.current) {
          if (it.type === 'cast') {
            reportAlert({ key: it.key, boardId: boardId ?? 'main', background, kind: it.why, cast: it.cast, body: it.cast.text });
          } else {
            const amt = it.treat.decimals === null ? tr('A treat') : `+${treatAmount(it.treat)}${it.treat.symbol ? ` ${it.treat.symbol}` : ''}`;
            const who = it.treat.from?.username ? `@${it.treat.from.username}` : it.treat.from?.name ?? undefined;
            reportAlert({ key: it.key, boardId: boardId ?? 'main', background, kind: 'treat', authorName: who, body: it.treat.note ? `${amt} · "${it.treat.note}"` : amt });
          }
        }
      }
      seededAlerts.current.done = true;
      return;
    }
    for (const it of highSignal) {
      if (seededAlerts.current.keys.has(it.key)) continue;
      seededAlerts.current.keys.add(it.key);
      // Guard against late-arriving historical items (e.g. initial treats fetch finishing after backlog)
      if (it.ts < mountedAt.current - 5 * 60_000) continue;
      if (it.type === 'cast') {
        reportAlert({ key: it.key, boardId: boardId ?? 'main', background, kind: it.why, cast: it.cast, body: it.cast.text });
      } else {
        const amt = it.treat.decimals === null ? tr('A treat') : `+${treatAmount(it.treat)}${it.treat.symbol ? ` ${it.treat.symbol}` : ''}`;
        const who = it.treat.from?.username ? `@${it.treat.from.username}` : it.treat.from?.name ?? undefined;
        reportAlert({ key: it.key, boardId: boardId ?? 'main', background, kind: 'treat', authorName: who, body: it.treat.note ? `${amt} · "${it.treat.note}"` : amt });
      }
    }
  }, [items, fid, done, boardId, background]);

  const pinnedTreats = useMemo(() => new Set(items.filter((it) => it.type === 'treat' && !seenBefore.current.keys.has(it.key) && !unpinned.has(it.key)).map((it) => it.key)), [items, unpinned]);

  // Per-column "new since last visit" tracking for the Notifications column
  const newestItemTs = useMemo(
    () => items.reduce((m, it) => (it.type !== 'stickers' && it.ts > m ? it.ts : m), 0),
    [items],
  );
  const unreadCount = useMemo(() => {
    if (!since || background) return 0;
    return items.filter((it) => it.type !== 'stickers' && (pinnedTreats.has(it.key) || it.ts > since)).length;
  }, [items, since, background, pinnedTreats]);
  const catchupIndex = useMemo(() => {
    if (!since || background || unreadCount === 0) return -1;
    const idx = items.findIndex((it) => it.type !== 'stickers' && !pinnedTreats.has(it.key) && it.ts <= since);
    return idx > 0 ? idx : -1;
  }, [items, since, background, unreadCount, pinnedTreats]);

  useEffect(() => {
    if (background || !done) return;
    onUnread?.(unreadCount, newestItemTs);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadCount, newestItemTs, done, background]);

  if (error) return <div className="empty error">{error}</div>;
  if (!backlog || (!done && !items.length)) return <div className="empty">{t("Sniffing out who's been talking to you…")}</div>;
  if (!items.length) return <div className="empty">{t('All quiet. Replies, likes, recasts, quotes and new followers will show up here.')}</div>;
  return (
    <>
      {items.slice(0, limit).map((it, i) => (
        <Fragment key={it.key}>
          {i === catchupIndex && since && (
            <div className="feed-section catchup-line" ref={catchupRef}>
              <span>{sinceLabel(since)}</span>
              {onDismissCatchup && (
                <button className="catchup-dismiss" title={t('Mark caught up')} aria-label={t('Mark caught up')} onClick={onDismissCatchup}>
                  ✓
                </button>
              )}
            </div>
          )}
          <CastBoundary>
            {it.type === 'reactions' ? (
              <ReactionsItem item={it} />
            ) : it.type === 'follows' ? (
              <FollowsItem item={it} />
            ) : it.type === 'stickers' ? (
              <StickersItem
                packs={it.packs}
                off={!stickers}
                pinned={pinStickers}
                onPin={onPinStickers}
                onOff={() => {
                  setJustOff(true);
                  onStickers?.(false);
                }}
              />
            ) : it.type === 'treat' ? (
              <TreatItem treat={it.treat} fid={fid!} onUnpin={pinnedTreats.has(it.key) ? () => setUnpinned((u) => new Set(u).add(it.key)) : undefined} />
            ) : (
              <div className="notif-cast">
                <div className="notif-why">{whyLabel(it.why)}</div>
                <CastCard cast={it.cast} onMute={onMute} />
              </div>
            )}
          </CastBoundary>
        </Fragment>
      ))}
      {items.length > limit && (
        <button className="btn-quiet more" onClick={() => setLimit(limit + PAGE)}>
          {t('Show more')}
        </button>
      )}
      <div className="note">{done ? t('Likes and replies on your latest {n} casts, plus everything new while TabbyCats is open.', { n: OWN_CASTS }) : t('Still sniffing out the rest…')}</div>
    </>
  );
}
