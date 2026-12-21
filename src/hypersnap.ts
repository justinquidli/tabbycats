// Hypersnap sign-in: turn a recovery phrase into a TabbyCats posting key, entirely in the browser.
// The phrase is used once and never stored or sent anywhere; only the new posting key is kept.
// Message formats match Quilcast (quilcast.com), the reference Hypersnap client.
import { HDKey } from '@scure/bip32';
import { countSignin } from './signincount';
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english';
import { secp256k1 } from '@noble/curves/secp256k1';
import { blake3 } from '@noble/hashes/blake3';
import { keccak_256 } from '@noble/hashes/sha3';
import { NETWORKS, hypersnapNodeReady } from './api';
import { createKey, deleteKey, getSigner } from './vault';

const node = () => NETWORKS.hypersnap.node; // read each time: it can switch to a backup node
const FARCASTER_EPOCH = 1609459200;
const KEY_TTL = 7776000; // 90 days, same as Quilcast
const SCOPES = [1, 2, 3, 4, 5, 6]; // only what TabbyCats does: casts, reactions and follows (add/remove)

export interface HypersnapKey {
  fid: number;
  signer: string; // public key; the private half stays in this browser's vault
  expiresAt: number; // ms
  follow?: true; // made with follow permission
  farcaster?: boolean; // false when vouched by TabbyCats' native Hypersnap fid (unknown to Farcaster)
}

// ---- small helpers ----
const utf8 = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const fromHex = (h: string) => {
  const s = h.replace(/^0x/, '');
  return Uint8Array.from(s.match(/../g) ?? [], (b) => parseInt(b, 16));
};
const toHex = (b: Uint8Array) => '0x' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const word = (n: number | bigint) => fromHex(BigInt(n).toString(16).padStart(64, '0'));
const varint = (n: number | bigint) => {
  let v = BigInt(n);
  const out: number[] = [];
  while (v >= 128n) {
    out.push(Number((v & 127n) | 128n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
};
type Field = [number, number | bigint | string | Uint8Array | number[] | undefined];
const proto = (...fields: Field[]) =>
  cat(
    ...fields.flatMap(([f, v]) => {
      if (v === undefined || v === '' || (Array.isArray(v) && !v.length)) return [];
      if (typeof v === 'number' || typeof v === 'bigint') return [varint(f << 3), varint(v)];
      const b = typeof v === 'string' ? utf8(v) : Array.isArray(v) ? cat(...v.map(varint)) : v;
      return [varint((f << 3) | 2), varint(b.length), b];
    }),
  );
const farcasterNow = () => Math.floor(Date.now() / 1000) - FARCASTER_EPOCH;

// ---- EIP-712 (only the types these messages use) ----
type TypedField = { name: string; type: string };
function encodeValue(type: string, value: unknown): Uint8Array {
  if (type.endsWith('[]')) return keccak_256(cat(...(value as unknown[]).map((v) => encodeValue(type.slice(0, -2), v))));
  if (type === 'string') return keccak_256(utf8(value as string));
  if (type === 'bytes') return keccak_256(fromHex(value as string));
  if (type === 'bytes32') return fromHex(value as string);
  return word(BigInt(value as string | number | bigint)); // uint*, address
}
const hashStruct = (name: string, fields: TypedField[], data: Record<string, unknown>) =>
  keccak_256(
    cat(keccak_256(utf8(`${name}(${fields.map((f) => `${f.type} ${f.name}`).join(',')})`)), ...fields.map((f) => encodeValue(f.type, data[f.name]))),
  );
const DOMAIN_FIELDS = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
];

// Who signs the two key approvals: the phrase's wallet key (here, in the page) or a connected wallet.
type Custody = {
  address: string;
  sign: (
    domain: { name: string; version: string; chainId: number },
    primaryType: string,
    fields: TypedField[],
    message: Record<string, unknown>,
  ) => Promise<Uint8Array>;
  wipe: () => void;
  via: 'phrase' | 'wallet';
};

function signTypedData(
  privateKey: Uint8Array,
  domain: { name: string; version: string; chainId: number },
  primaryType: string,
  fields: TypedField[],
  message: Record<string, unknown>,
) {
  const digest = keccak_256(
    cat(Uint8Array.of(0x19, 0x01), hashStruct('EIP712Domain', DOMAIN_FIELDS, domain), hashStruct(primaryType, fields, message)),
  );
  const sig = secp256k1.sign(digest, privateKey);
  return cat(sig.toCompactRawBytes(), Uint8Array.of(27 + sig.recovery));
}

// ---- phrase → custody wallet ----
// Accept the phrase however it was copied: numbered lists ("1. apple"), commas, line breaks, capitals.
export function normalizePhrase(phrase: string) {
  return phrase
    .toLowerCase()
    .replace(/[^a-z]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .join(' ');
}

export function isValidPhrase(phrase: string) {
  return validateMnemonic(normalizePhrase(phrase), wordlist);
}

function custodyFromPhrase(phrase: string) {
  const seed = mnemonicToSeedSync(normalizePhrase(phrase));
  const master = HDKey.fromMasterSeed(seed);
  const child = master.derive("m/44'/60'/0'/0/0");
  const key = Uint8Array.from(child.privateKey!);
  // wipe everything derived along the way; only the one key we need is kept, and it's wiped after signing
  child.wipePrivateData();
  master.wipePrivateData();
  seed.fill(0);
  const pub = secp256k1.getPublicKey(key, false).slice(1);
  const address = toHex(keccak_256(pub).slice(12));
  return {
    address,
    via: 'phrase',
    sign: async (domain, primaryType, fields, message) => signTypedData(key, domain, primaryType, fields, message),
    wipe: () => key.fill(0),
  } satisfies Custody;
}

// ---- connected wallet (Rabby, MetaMask, a wallet app's browser…) → custody ----
type Eip1193 = {
  request: (a: { method: string; params?: unknown[] }) => Promise<unknown>;
};
const injected = () => (window as unknown as { ethereum?: Eip1193 }).ethereum;
export const hasWallet = () => typeof window !== 'undefined' && !!injected();

async function custodyFromWallet(eth: Eip1193 | undefined = injected()): Promise<Custody> {
  if (!eth) throw new Error("No browser wallet found. Install Rabby or MetaMask, or open TabbyCats in your wallet app's browser.");
  const accounts = (await eth.request({
    method: 'eth_requestAccounts',
  })) as string[];
  const address = accounts?.[0]?.toLowerCase();
  if (!address) throw new Error("Your wallet didn't share an address. Try again.");
  return {
    address,
    via: 'wallet',
    wipe: () => {},
    sign: async (domain, primaryType, fields, message) => {
      // Many wallets only sign typed data for the chain they're on, so match the approval's chain first
      const chainHex = '0x' + domain.chainId.toString(16);
      try {
        if ((await eth.request({ method: 'eth_chainId' })) !== chainHex)
          await eth.request({
            method: 'wallet_switchEthereumChain',
            params: [{ chainId: chainHex }],
          });
      } catch {
        /* some wallets sign anyway */
      }
      const typed = {
        types: { EIP712Domain: DOMAIN_FIELDS, [primaryType]: fields },
        domain,
        primaryType,
        // big numbers and byte strings as wallets expect them in JSON
        message: Object.fromEntries(Object.entries(message).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v])),
      };
      let sig: string;
      try {
        sig = (await eth.request({
          method: 'eth_signTypedData_v4',
          params: [address, JSON.stringify(typed)],
        })) as string; // params: [account, JSON string]
      } catch (e) {
        const err = e as { code?: number; message?: string };
        if (err?.code === 4001) throw new Error('You declined in your wallet, so no key was added.');
        throw new Error(`Your wallet couldn't sign: ${String(err?.message ?? e).slice(0, 140)}`);
      }
      const b = fromHex(sig);
      if (b.length !== 65) throw new Error('Your wallet returned an unexpected signature. Try another wallet, or use your recovery phrase.');
      if (b[64] < 27) b[64] += 27; // some wallets return v as 0/1
      return b;
    },
  };
}

async function findFid(address: string): Promise<number> {
  // Accounts from before the Nov 2026 split are known by their Optimism registration, native Hypersnap
  // accounts by their custody address. Asked together: the node takes ~20s to say "none" for the first.
  const signal = AbortSignal.timeout(45000);
  const ask = (path: string) => fetch(`${node()}${path}`, { signal }).then((r) => (r.ok ? r.json() : null)).then((d) => Number(d?.fid) || 0);
  try {
    const [reg, native] = await Promise.all([ask(`/v1/onChainIdRegistryEventByAddress?address=${address}`), ask(`/v1/nativeAccount?custody=${address}`)]);
    return reg || native;
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new Error('The Hypersnap node is slow right now. Try again in a minute.');
    throw e;
  }
}

async function submit(bytes: Uint8Array) {
  const res = await fetch(`${node()}/v1/submitMessage`, {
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
    throw new Error(`Hypersnap rejected it: ${String(detail).slice(0, 160)}`);
  }
}

// `onPhraseUsed` fires as soon as the phrase has been turned into a key, so the page can
// forget it right away (before the network round-trips).
export async function unlockHypersnap(phrase: string, onStep: (msg: string) => void, onPhraseUsed: () => void = () => {}): Promise<HypersnapKey> {
  if (!isValidPhrase(phrase)) throw new Error("That doesn't look like a valid recovery phrase. Check the words and their order.");
  onStep('Finding your account…');
  const custody = custodyFromPhrase(phrase);
  onPhraseUsed();
  return withCustody(custody, onStep);
}

/** Sign in with the wallet that owns the account (its custody address): the wallet signs, the phrase never comes up. */
export async function connectWalletHypersnap(onStep: (msg: string) => void): Promise<HypersnapKey> {
  onStep('Connecting to your wallet…');
  const custody = await custodyFromWallet();
  onStep('Finding your account…');
  return withCustody(custody, onStep);
}

// ---- a wallet app on another device or this phone, through WalletConnect (no browser wallet needed) ----
// The project id only identifies TabbyCats to WalletConnect's relay (it ships in the page; not a secret).
const WALLETCONNECT_PROJECT = '1fb9ccfdb4a1a7f65bf2d0e7762a644c';

/** Sign in with a wallet app through WalletConnect. `onUri` gets the pairing link (QR on a computer, wallet buttons on a phone). */
export async function connectWalletConnectHypersnap(onStep: (msg: string) => void, onUri: (uri: string) => void): Promise<HypersnapKey> {
  onStep('Connecting…');
  const { EthereumProvider } = await import('@walletconnect/ethereum-provider'); // only loaded when someone uses it
  const provider = await EthereumProvider.init({
    projectId: WALLETCONNECT_PROJECT,
    showQrModal: false, // TabbyCats shows its own QR / wallet buttons (no outside scripts)
    optionalChains: [1, 10],
    optionalMethods: ['eth_signTypedData_v4', 'eth_chainId', 'wallet_switchEthereumChain'],
    metadata: { name: 'TabbyCats', description: 'Your feeds as tabs, on Farcaster & Hypersnap', url: 'https://tabbycats.party', icons: ['https://tabbycats.party/icon-192.png'] },
  });
  provider.on('display_uri', onUri);
  try {
    onStep('Waiting for your wallet…');
    await provider.connect();
    onStep('Approve in your wallet app…');
    return await withCustody(await custodyFromWallet(provider as unknown as Eip1193), onStep);
  } finally {
    provider.disconnect().catch(() => {}); // nothing stays connected once the key is added
  }
}

async function withCustody(custody: Custody, onStep: (msg: string) => void): Promise<HypersnapKey> {
  try {
    await hypersnapNodeReady(); // if the usual node is down, use the backup it switched to
    return await addKey(custody, onStep);
  } catch (e) {
    if (e instanceof TypeError) {
      // fetch() failing outright means the node didn't answer, not that the phrase is wrong
      throw new Error("Couldn't reach the Hypersnap node. Try again, or switch nodes in About.");
    }
    throw e;
  } finally {
    custody.wipe(); // whatever happens, the phrase's wallet key doesn't outlive this call
  }
}

// TabbyCats' signature for a new key ("requested by TabbyCats"), or null to fall back to self-approval
async function appVouch(key: string): Promise<{ requestFid: number; requestSigner: string; signature: string; deadline: number } | null> {
  try {
    const r = await fetch('/api/hypersnap-request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }) });
    if (!r.ok) return null;
    const v = await r.json();
    return typeof v?.signature === 'string' && /^0x[0-9a-f]{130}$/i.test(v.signature) && typeof v.requestSigner === 'string' && Number.isSafeInteger(v.requestFid) && Number.isSafeInteger(v.deadline) ? v : null;
  } catch {
    return null;
  }
}

async function addKey(custody: Custody, onStep: (msg: string) => void): Promise<HypersnapKey> {
  const fid = await findFid(custody.address);
  const short = `${custody.address.slice(0, 6)}…${custody.address.slice(-4)}`;
  if (!fid) {
    throw new Error(
      custody.via === 'wallet'
        ? `No Hypersnap account is owned by ${short}. Connect the wallet your account's recovery phrase opens (a Warplet usually isn't it), or use the phrase instead.`
        : `No Hypersnap account is owned by this phrase's wallet (${short}). ` +
            "Make sure it's your Farcaster account's recovery phrase (Farcaster app → Settings → Advanced), not a wallet's. " +
            'Accounts created on Farcaster after Nov 12, 2026 need a separate Hypersnap account.',
    );
  }

  onStep('Creating your posting key…');
  const signerHex = await createKey(); // made non-exportable by the browser, kept in its vault
  const signer = (await getSigner(signerHex))!;
  const pub = signer.pub;
  const domain = { name: 'Farcaster KeyAdd', version: '1', chainId: 1 };
  const deadline = farcasterNow() + 3600;
  const nonce = Math.floor(Date.now() / 1000);
  // TabbyCats vouches for the key (so every app sees "requested by TabbyCats"); if that's unavailable,
  // the account vouches for itself, as before. Either way only the account's owner can approve it.
  const vouch = await appVouch(toHex(pub));
  if (custody.via === 'wallet') onStep(vouch ? 'Approve the signature in your wallet…' : 'Approve 2 signatures in your wallet…');
  let requestSig: Uint8Array | null = null, custodySig: Uint8Array;
  try {
    if (!vouch) requestSig = await custody.sign(
      domain,
      'SignedKeyRequest',
      [
        { name: 'requestFid', type: 'uint256' },
        { name: 'key', type: 'bytes' },
        { name: 'deadline', type: 'uint256' },
      ],
      { requestFid: fid, key: toHex(pub), deadline },
    );
    custodySig = await custody.sign(
      domain,
      'KeyAdd',
      [
        { name: 'fid', type: 'uint256' },
        { name: 'key', type: 'bytes' },
        { name: 'keyType', type: 'uint32' },
        { name: 'scopes', type: 'uint32[]' },
        { name: 'ttl', type: 'uint32' },
        { name: 'nonce', type: 'uint32' },
        { name: 'deadline', type: 'uint256' },
      ],
      {
        fid,
        key: toHex(pub),
        keyType: 1,
        scopes: SCOPES,
        ttl: KEY_TTL,
        nonce,
        deadline,
      },
    );
  } catch (e) {
    await deleteKey(signerHex); // never approved: don't keep it
    throw e;
  }
  custody.wipe(); // done with the phrase's wallet key (also wiped by the caller, in case of errors)
  onStep('Adding your posting key…');

  const metadata = vouch
    ? cat(word(32), word(vouch.requestFid), word(BigInt(vouch.requestSigner)), word(128), word(vouch.deadline), word(65), fromHex(vouch.signature), new Uint8Array(31))
    : cat(word(32), word(fid), word(BigInt(custody.address)), word(128), word(deadline), word(65), requestSig!, new Uint8Array(31));
  const body = proto([1, pub], [2, 1], [3, custodySig], [4, deadline], [5, nonce], [6, metadata], [7, 1], [9, SCOPES], [10, KEY_TTL]);
  const data = proto([1, 16], [2, fid], [3, farcasterNow()], [4, 1], [19, body]);
  const hash = blake3(data, { dkLen: 20 });
  try {
    await submit(proto([1, data], [2, hash], [3, 1], [4, await signer.sign(hash)], [5, 1], [6, pub], [7, data]));
  } catch (e) {
    await deleteKey(signerHex); // never approved: don't keep it
    throw e;
  }

  onStep('Waiting for Hypersnap to confirm…');
  for (let i = 0; i < 15; i++) {
    const r = await fetch(`${node()}/v1/signer?fid=${fid}&signer=${toHex(pub)}`);
    if (r.ok) {
      // counts the sign-in (fid and date only); never holds anything up if it fails
      countSignin('/api/hypersnap-signin', { fid, signer: toHex(pub) });
      // Keys vouched by TabbyCats' native Hypersnap fid (>= 2^32) aren't recognized by Farcaster
      return { fid, signer: signerHex, expiresAt: Date.now() + KEY_TTL * 1000, follow: true as const, ...(vouch ? { farcaster: false } : {}) };
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error("Your key was sent but hasn't shown up yet. Try again in a minute.");
}
