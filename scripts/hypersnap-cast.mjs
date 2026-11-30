// Post a cast as TabbyCats on Hypersnap (FID 4294967372), using the posting key in
// ~/.tabbycats/hypersnap-signer.json (made by hypersnap-account.mjs; re-run that to renew it).
//
//   node scripts/hypersnap-cast.mjs "text" [link to attach]
//
// Message format follows Quilcast's client, like hypersnap-account.mjs.
import fs from 'node:fs';
import { ed25519 } from '@noble/curves/ed25519';
import { blake3 } from '@noble/hashes/blake3';

const NODE = process.env.HYPERSNAP_NODE ?? 'https://haatz.quilibrium.com';
const FARCASTER_EPOCH = 1609459200;
const [text, link] = process.argv.slice(2);
if (!text) {
  console.log('Usage: node scripts/hypersnap-cast.mjs "text" [link]');
  process.exit(1);
}

const utf8 = (s) => new TextEncoder().encode(s);
const hex = (h) => Uint8Array.from(Buffer.from(h.replace(/^0x/, ''), 'hex'));
const toHex = (b) => '0x' + Buffer.from(b).toString('hex');
const cat = (...parts) => Uint8Array.from(Buffer.concat(parts.map((p) => Buffer.from(p))));
const varint = (n) => {
  let v = BigInt(n);
  const out = [];
  while (v >= 128n) {
    out.push(Number((v & 127n) | 128n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
};
const proto = (...fields) =>
  cat(
    ...fields.flatMap(([f, v]) => {
      if (v === undefined || v === '') return [];
      if (typeof v === 'number' || typeof v === 'bigint') return [varint(f << 3), varint(v)];
      const b = typeof v === 'string' ? utf8(v) : v;
      return [varint((f << 3) | 2), varint(b.length), b];
    }),
  );

const key = JSON.parse(fs.readFileSync(`${process.env.HOME}/.tabbycats/hypersnap-signer.json`, 'utf8'));
if (key.expiresAt < Date.now()) throw new Error('The posting key has expired: run scripts/hypersnap-account.mjs to renew it');
const priv = hex(key.privateKey);
const pub = ed25519.getPublicKey(priv);

// CastAddBody: text (4), embeds (6: Embed{url: 1})
const body = proto([4, text], [6, link ? proto([1, link]) : undefined]);
const data = proto([1, 1], [2, key.fid], [3, Math.floor(Date.now() / 1000) - FARCASTER_EPOCH], [4, 1], [5, body]);
const hash = blake3(data, { dkLen: 20 });
const res = await fetch(`${NODE}/v1/submitMessage`, {
  method: 'POST',
  headers: { 'content-type': 'application/octet-stream' },
  body: proto([1, data], [2, hash], [3, 1], [4, ed25519.sign(hash, priv)], [5, 1], [6, pub], [7, data]),
});
console.log(res.ok ? `posted ${toHex(hash)}` : `${res.status} ${(await res.text()).slice(0, 300)}`);
