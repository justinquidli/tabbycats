import { findLinks } from './links';
// Posting to Farcaster and Hypersnap. Both use the same message format.
import { NETWORKS, farcasterNodeReady, farcasterReachable, hypersnapNodeReady } from './api';
import type { CastId, Network } from './api';
import { MessageType, ReactionType, buildMessage, castAddBody, linkBody, reactionBody } from './message';
import { getSigner } from './vault';
import { noteAction } from './stripes';

export interface WriteAccount {
  fid: number;
  signer: string; // public key of the posting key, which lives in this browser's vault
  farcaster?: boolean; // Hypersnap key confirmed active on Farcaster too (pre-Dec 4 self-approved keys)
}

async function signerFor(account: WriteAccount) {
  const s = await getSigner(account.signer);
  if (!s) throw new Error("This browser doesn't hold your posting key anymore. Sign out and sign in again.");
  return s;
}

// Bytes. Up to 320 is a standard cast; longer ones are sent as a long cast (up to 1,024) or a 10K cast.
// Both networks opened 10K casts to every account on 23 Oct 2026 (it used to need Farcaster Pro).
export const CAST_LIMIT = 10_000;
const castType = (bytes: number) => (bytes <= 320 ? 0 : bytes <= 1024 ? 1 : 2);

const hexToBytes = (hex: string) => {
  const h = hex.replace(/^0x/, '');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
};
const bytesToHex = (b: Uint8Array) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

export const castBytes = (text: string) => new TextEncoder().encode(text).length;

async function submit(network: Network, bytes: Uint8Array) {
  // Farcaster's node blocks browser requests, so it goes through our Worker; Hypersnap's allows them.
  const url = network === 'farcaster' ? '/api/submit' : `${NETWORKS.hypersnap.node}/v1/submitMessage`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes,
  });
  if (!res.ok) {
    const text = await res.text();
    let detail = text;
    try {
      const j = JSON.parse(text);
      detail = j.details ?? j.error_detail ?? j.message ?? text;
    } catch {
      /* keep raw */
    }
    const raw = String(detail);
    const tonic = raw.match(/\bmessage:\s*"([^"]+)"/)?.[1];
    const msg = tonic ?? raw;
    if (/invalid signer/i.test(msg)) {
      throw new Error(`${NETWORKS[network].label} rejected it: your posting key isn't active there. Sign out and sign in again.`);
    }
    throw new Error(`${NETWORKS[network].label} rejected it: ${msg.slice(0, 140)}`);
  }
}

// Turn "@name" into real mentions where the name exists; leave the rest as plain text.
async function extractMentions(network: Network, text: string) {
  // (also right after an opening bracket or quote: "(@kenny, …)")
  const re = /(^|[\s(\[{"'“‘])@([a-z0-9][a-z0-9.-]{0,30}[a-z0-9]|[a-z0-9])(?=$|[\s.,!?:;)\]}"'”’])/gi;
  const found: { start: number; end: number; name: string }[] = [];
  for (const m of text.matchAll(re)) {
    const start = m.index! + m[1].length;
    found.push({ start, end: start + 1 + m[2].length, name: m[2].toLowerCase() });
  }
  await (network === 'farcaster' ? farcasterNodeReady() : hypersnapNodeReady());
  const resolveName = async (name: string): Promise<number | null> => {
    const order: Network[] =
      network === 'farcaster'
        ? farcasterReachable()
          ? ['farcaster', 'hypersnap']
          : ['hypersnap', 'farcaster']
        : ['hypersnap'];
    for (const n of order) {
      await (n === 'hypersnap' ? hypersnapNodeReady() : farcasterNodeReady());
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), n === 'farcaster' && !farcasterReachable() ? 5000 : 8000);
      try {
        const r = await fetch(`${NETWORKS[n].node}/v1/userNameProofByName?name=${encodeURIComponent(name)}`, { signal: ctrl.signal });
        if (r.ok) return ((await r.json())?.fid as number | undefined) ?? null;
        const body = await r.text().catch(() => '');
        if (r.status === 404 || (r.status === 400 && /not\s*found/i.test(body))) return null;
      } catch {
        /* try fallback node */
      } finally {
        clearTimeout(timer);
      }
    }
    return null;
  };
  const fids = await Promise.all(found.map((f) => resolveName(f.name)));
  let out = '';
  let last = 0;
  const mentions: number[] = [];
  const mentionsPositions: number[] = [];
  found.forEach((f, i) => {
    if (fids[i] === null || mentions.length >= 10) return;
    out += text.slice(last, f.start);
    mentions.push(fids[i]!);
    mentionsPositions.push(castBytes(out));
    last = f.end;
  });
  out += text.slice(last);
  return { text: out, mentions, mentionsPositions };
}

// Both networks take 4 per cast since Aug 2026 (engine V20, IncreaseEmbedLimitForAllUsers)
export const MAX_EMBEDS = 4;

/** Links typed in the text, so other apps can show a preview card (photos come first and share the 4 slots). */
export const linksIn = (text: string): string[] => [...new Set(findLinks(text).map((l) => l.href))];

/** What a cast will carry: photos first, then links from the text (minus any you removed), 4 at most. */
export const castEmbeds = (text: string, photos: string[], removed: Set<string> = new Set()) =>
  [...new Set([...photos, ...linksIn(text).filter((u) => !removed.has(u))])].slice(0, MAX_EMBEDS);

export interface Target {
  account: WriteAccount;
  network: Network;
}

/** Which of your sign-ins should a post or reaction go to? When both sign-ins are the same account
 * (accounts from before the split), it goes to every network that can take it, as one identical
 * message: same content and timestamp give the same cast ID, so nobody ever sees it twice. */
// Which key can write to a network. A Hypersnap key (the recovery-phrase sign-in) also works on
// Farcaster for accounts from before the split: Farcaster nodes list those keys too. A Farcaster
// sign-in key (registered on Optimism after the split) works on Farcaster only.
// Signed in to both networks as the same account from before the split: the account can choose which
// key signs everything. Farcaster accepts its Hypersnap key too, so "Hypersnap" signs both copies with
// it (casts then show 🫰); "Farcaster" (the default) signs each copy with its own network's key.
const SIGN_AS = 'tabbycats:sign-as';
export type SignAs = 'farcaster' | 'hypersnap';
export const getSignAs = (): SignAs => (localStorage.getItem(SIGN_AS) === 'hypersnap' ? 'hypersnap' : 'farcaster');
export const setSignAs = (v: SignAs) => {
  try {
    localStorage.setItem(SIGN_AS, v);
  } catch {
    /* fine: this visit only */
  }
};
export const canChooseSigner = (accounts: Partial<Record<Network, WriteAccount>>) =>
  !!accounts.farcaster &&
  !!accounts.hypersnap &&
  accounts.farcaster.fid === accounts.hypersnap.fid &&
  accounts.farcaster.signer !== accounts.hypersnap.signer &&
  accounts.hypersnap.fid < 2 ** 32 &&
  accounts.hypersnap.farcaster === true;

export function writerFor<A extends WriteAccount>(accounts: Partial<Record<Network, A>>, network: Network): A | undefined {
  if (network === 'farcaster' && getSignAs() === 'hypersnap' && canChooseSigner(accounts)) return accounts.hypersnap;
  if (accounts[network]) return accounts[network];
  const hs = accounts.hypersnap;
  return network === 'farcaster' && hs && hs.fid < 2 ** 32 && hs.farcaster === true ? hs : undefined;
}

export function targetsFor(accounts: Partial<Record<Network, WriteAccount>>, networks: Network[], primary?: Network): Target[] {
  const signed = networks.filter((n) => writerFor(accounts, n));
  const first = primary && signed.includes(primary) ? primary : signed[0];
  if (!first) return [];
  const fid = writerFor(accounts, first)!.fid;
  return [first, ...signed.filter((n) => n !== first && writerFor(accounts, n)!.fid === fid)].map((network) => ({ account: writerFor(accounts, network)!, network }));
}

export interface Sent {
  hash: string;
  posted: Network[];
  failed: { network: Network; error: string }[];
}

// Sign the same message with each target's key and send each copy to its own network.
async function sendEverywhere(
  targets: Target[],
  type: number,
  bodyField: 5 | 7 | 14,
  body: (network: Network) => Promise<ReturnType<typeof castAddBody>> | ReturnType<typeof castAddBody>,
): Promise<Sent> {
  const timestamp = Math.floor(Date.now() / 1000) - 1609459200; // shared, so every copy has the same ID
  // The first target must work; an extra copy that can't be made (e.g. its key is gone) is just skipped
  const built = (
    await Promise.allSettled(
      targets.map(async (t) => ({ t, msg: await buildMessage(type, t.account.fid, bodyField, await body(t.network), await signerFor(t.account), timestamp) })),
    )
  ).flatMap((r, i) => {
    if (r.status === 'fulfilled') return [r.value];
    if (i === 0) throw r.reason;
    return [];
  });
  const hash = bytesToHex(built[0].msg.hash);
  // Any copy that would come out different (e.g. a mention that means someone else there) stays home
  const same = built.filter((b, i) => i === 0 || bytesToHex(b.msg.hash) === hash);
  const results = await Promise.allSettled(same.map((b) => submit(b.t.network, b.msg.bytes)));
  const posted: Network[] = [];
  const failed: Sent['failed'] = [];
  results.forEach((r, i) => (r.status === 'fulfilled' ? posted.push(same[i].t.network) : failed.push({ network: same[i].t.network, error: (r.reason as Error).message })));
  if (!posted.length) throw new Error(failed[0].error);
  noteAction();
  return { hash, posted, failed };
}

export async function postCast(targets: Target[], rawText: string, parent?: CastId, embeds: (string | CastId)[] = [], channelUrl?: string): Promise<Sent> {
  const text = rawText.trim();
  if (!text && !embeds.length) throw new Error('Write something first');
  if (castBytes(text) > CAST_LIMIT) throw new Error('Too long');
  if (!targets.length) throw new Error('Sign in first');
  return sendEverywhere(targets, MessageType.CAST_ADD, 5, async (network) => {
    const m = await extractMentions(network, text); // the type follows the length once mentions are taken out
    return castAddBody({
      ...m,
      type: castType(castBytes(m.text)),
      embeds: embeds.map((e) => (typeof e === 'string' ? e : { fid: e.fid, hash: hexToBytes(e.hash) })), // links, or a quoted cast
      parentCastId: parent ? { fid: parent.fid, hash: hexToBytes(parent.hash) } : undefined,
      parentUrl: parent ? undefined : channelUrl,
    });
  });
}

export async function react(targets: Target[], kind: 'like' | 'recast', target: CastId): Promise<Sent> {
  if (!targets.length) throw new Error('Sign in first');
  return sendEverywhere(targets, MessageType.REACTION_ADD, 7, () =>
    reactionBody(kind === 'like' ? ReactionType.LIKE : ReactionType.RECAST, { fid: target.fid, hash: hexToBytes(target.hash) }),
  );
}

/** Follow (or unfollow) an account, from each network you're signed in to as that account */
export async function follow(targets: Target[], targetFid: number, on: boolean): Promise<Sent> {
  if (!targets.length) throw new Error('Sign in first');
  return sendEverywhere(targets, on ? MessageType.LINK_ADD : MessageType.LINK_REMOVE, 14, () => linkBody(targetFid));
}

// ── Your own cast that's on Farcaster but missing on Hypersnap ──
// Casts sent from the Farcaster app after its key changed (keys registered on Optimism after the 12 Nov
// split) never reach Hypersnap, which doesn't know those keys; replies under them then hang below
// "earlier post unavailable" there. The same cast signed with your Hypersnap key has the same ID (the ID
// covers the content and time, not the key), so sending that fills the gap for every Hypersnap app.
// Rebuilt from Farcaster's copy and sent only if the ID comes out identical: never a second, different cast.
const CAST_TYPES: Record<string, number> = { CAST: 0, LONG_CAST: 1, TEN_K_CAST: 2 };
const isHash = (h: unknown): h is string => typeof h === 'string' && /^0x[0-9a-f]{40}$/i.test(h);
export async function copyToHypersnap(account: WriteAccount, cast: CastId): Promise<void> {
  const r = await fetch(`${NETWORKS.farcaster.node}/v1/castById?fid=${cast.fid}&hash=${cast.hash}`);
  if (!r.ok) throw new Error("Couldn't load this cast from Farcaster");
  const m = await r.json();
  const b = m?.data?.castAddBody;
  if (!b || m.data.fid !== account.fid || m.hash?.toLowerCase() !== cast.hash.toLowerCase()) throw new Error('Only your own casts can be sent');
  const castIdOf = (c: any) => {
    if (!Number.isSafeInteger(c?.fid) || !isHash(c?.hash)) throw new Error("This cast can't be copied exactly");
    return { fid: c.fid, hash: hexToBytes(c.hash) };
  };
  if (!(b.type in CAST_TYPES) || b.embedsDeprecated?.length) throw new Error("This cast can't be copied exactly");
  const body = castAddBody({
    text: String(b.text ?? ''),
    mentions: b.mentions ?? [],
    mentionsPositions: b.mentionsPositions ?? [],
    parentCastId: b.parentCastId ? castIdOf(b.parentCastId) : undefined,
    parentUrl: typeof b.parentUrl === 'string' ? b.parentUrl : undefined,
    embeds: (b.embeds ?? []).map((e: any) => (typeof e?.url === 'string' ? e.url : castIdOf(e?.castId))),
    type: CAST_TYPES[b.type],
  });
  // The ID first, without your key: a cast that wouldn't come out identical is refused before anything is signed
  const unsigned = { sign: async () => new Uint8Array(64), pub: new Uint8Array(32) } as unknown as Awaited<ReturnType<typeof signerFor>>;
  const check = await buildMessage(MessageType.CAST_ADD, account.fid, 5, body, unsigned, m.data.timestamp);
  if (bytesToHex(check.hash) !== cast.hash.toLowerCase()) throw new Error("This cast can't be copied exactly, so it wasn't sent");
  const msg = await buildMessage(MessageType.CAST_ADD, account.fid, 5, body, await signerFor(account), m.data.timestamp);
  await submit('hypersnap', msg.bytes);
}
