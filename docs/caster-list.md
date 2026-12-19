# caster-list v1: portable lists for Farcaster and Hypersnap

A shared, public-domain ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)) JSON format for lists of accounts or words. Any Farcaster or Hypersnap app can read, host, and add a list with no API key or sign-up, and each list can carry its curator's signature so anyone can verify who made it.

- **Status:** v1. Additive changes stay optional; breaking changes get a new version number.
- **Implementations:** [TabbyCats](https://tabbycats.party) (reference), [Quilcast](https://quilcast.com), [Vibeshift](https://vibeshift.onchain.cooking), [Terminus](https://onterminus.com).
- **Feedback:** open an issue on this repo or reply to [@ahn.eth](https://farcaster.xyz/ahn.eth).

> **For implementers in a hurry:** to read a list, fetch its JSON and take `accounts` (fids) or `words`. Everything else (view settings, sync, verification, hosting) is optional.

## Format

Serve the list as JSON with `Content-Type: application/caster-list+json; charset=utf-8` and `Access-Control-Allow-Origin: *`.

```jsonc
{
  "format": "caster-list",
  "version": 1,
  "id": "3f1c2a4e-8b7d-4c1a-9e2f-6d5b4a3c2b1a",
  "revision": 4,
  "name": "Builders",
  "emoji": "🛠️",
  "description": "People shipping on Farcaster & Hypersnap",
  "network": "combined",
  "accounts": [8004, 4167],
  "only": ["base", "-airdrop"],
  "hideReplies": true,
  "hideApps": [{ "fid": 9152, "name": "Some app" }],
  "languages": ["en", "ja"],
  "curator": { "network": "farcaster", "fid": 8004, "username": "ahn.eth" },
  "synced": true,
  "url": "https://tabbycats.party/f/<id>",
  "verified": true,
  "proof": { "...": "..." }
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `format` | Yes | Must be `"caster-list"`. |
| `version` | Yes | Must be `1`. |
| `name` | Yes | Display name (max 60 chars). |
| `accounts` | Account lists | Positive integer fids (max 1,000). Word lists omit `accounts` or set `[]`. |
| `words` | Word lists | Lowercase word entries (max 10 plain + 10 minus words, each max 40 chars). |
| `only` | No | Optional word filter on an account list; same syntax and limits as `words`. |
| `network` | Signed lists | `"farcaster"`, `"hypersnap"`, or `"combined"`. Readers default to `"combined"` if omitted. |
| `id` | Signed lists | Permanent lowercase UUID; stays the same across edits and mirrors. Lists signed before ids existed have none. |
| `revision` | With `id` | Positive integer starting at `1`; increment on every content change. |
| `description` | No | Short description (max 200 chars). |
| `emoji` | No | Icon string (max 8 chars). |
| `hideReplies` | No | View setting: `true` hides replies. |
| `hideApps` | No | View setting: array of `{ "fid": number, "name": string }` (max 20; `name` max 40 chars). |
| `languages` | No | View setting: array of [BCP 47](https://www.rfc-editor.org/info/bcp47) tags (max 12). |
| `curator` | Signed lists | `{ "network": "farcaster" \| "hypersnap", "fid": number, "username"?: string }`. |
| `forkedFrom` | No | `{ "curator": { "network", "fid" }, "url"?: string, "revision"?: number }`. Not signed. |
| `synced` | No | `true` if this URL always serves the curator's latest version. |
| `url` | No | Canonical page URL for the list. |
| `proof` | No | Curator signature object (see [Verification](#verification)). |
| `verified` | No | Informational hint from the host. **Never trust it without verifying `proof`.** |

Ignore unknown fields so future optional additions keep working.

### Minus words and matching

An entry in `words` or `only` starting with `-` (such as `"-airdrop"`) hides casts containing that word instead of matching them.

- Show a cast when it matches **any** plain word and **no** minus word.
- If a list has only minus words (in `words` or `only`), match every cast except those.
- Match whole words (`"gm"` matches `gm!` and `#gm`, not `gmx`), except Japanese, Chinese, and Korean, which match as substrings because those scripts do not space-delimit words.
- Apps that do not support minus words should skip entries starting with `-` rather than search for them.

### View settings

`hideReplies`, `hideApps`, and `languages` are optional and only included when set by the curator. They represent the curator's starting view:

- `hideReplies: true` shows only top-level casts.
- `hideApps` hides casts posted via those apps, identified by the `requestFid` in the posting key's metadata (`name` is a display label).
- `languages` restricts casts to the listed BCP 47 tags: a language code (`en`, `ja`) or `und-` plus a script (`und-Latn`, `und-Cyrl`). Match tags you support and ignore the rest. (TabbyCats distinguishes `en`, `vi`, `ko`, `ja`, `zh`, `ar`, `th`, `hi`, `he`, `el`, `und-Latn`, and `und-Cyrl`.)

View settings are defaults, not locks: a reader's own overrides should survive later curator edits. Apps that do not render a view setting can ignore it, **but must keep the published values intact when verifying `proof`**.

### Forks

A forked or copied list belongs to the person who forked it: they become its `curator` and sign it. It may record origin with:

```json
"forkedFrom": {
  "curator": { "network": "farcaster", "fid": 8004 },
  "url": "https://tabbycats.party/f/<id>",
  "revision": 4
}
```

`forkedFrom` is excluded from the content hash (the original carries its own curator's proof). Showing it is optional.

### Limits

- Max JSON payload: 256 KB.
- `name`: 60 chars; `description`: 200 chars; `emoji`: 8 chars.
- `accounts`: 1,000 unique positive integer fids.
- `words` / `only`: up to 10 plain words plus 10 minus words (20 total), lowercase, each up to 40 chars.
- `hideApps`: 20 entries (`name` up to 40 chars); `languages`: 12 tags.
- Text fields must not contain control characters (`U+0000` to `U+001F`, `U+007F`).

## Discovery and hosting

### Hosting a list

Serve the JSON anywhere over HTTPS and include one `<link>` tag in the list's HTML page so the link people share is the list:

```html
<link rel="alternate" type="application/caster-list+json" href="https://your.app/lists/abc.json">
```

### Following updates

To stay in sync, re-fetch the list URL.

- Store `id` and the highest accepted `revision`, and reject any lower revision. An older copy on a mirror still has a valid signature for its old contents, so `revision` prevents rollback attacks.
- For a followed signed list, replace your stored copy only when the new version's signature verifies. Until it does, keep the last verified version and indicate that verification failed. Apps doing a one-time import can skip this.

<a id="every-app-the-same-address"></a>
### Lists by curator

So a user's lists follow them across clients, any app that hosts lists can expose one well-known endpoint:

```
GET https://<app>/.well-known/caster-lists?curator=<fid>
-> { "curator": 8004, "lists": [ { "format": "caster-list", "url": "https://<app>/...", "proof": { ... }, ... } ] }
```

- Return each list in full, including `url` and `proof`.
- Return only lists that account curates and chose to make public.
- Set `Access-Control-Allow-Origin: *`.
- Return `{ "curator": <fid>, "lists": [] }` (or HTTP `404`) if none exist.

Clients reading this endpoint must keep only lists whose `proof` verifies for that `fid`, and treat the same `id` returned by multiple apps as one list (highest `revision` wins).

#### Curator index

To find every list an app hosts without asking about every account, an app can also answer the same endpoint without `curator`:

```
GET https://<app>/.well-known/caster-lists
-> { "curators": [ 8004, 191503 ], "updated": "2026-12-19T10:00:00Z" }
```

- List the fids with at least one public list on this app, sorted ascending.
- Set `Access-Control-Allow-Origin: *`; caching it for a few minutes is fine.
- Apps discovering lists should fetch the index first, then ask `?curator=<fid>` only for those fids. If an app returns `400` or `404` here, it has no index: fall back to asking per account.

## Verification

A signed list is content-addressed and self-verifying, so it can be mirrored anywhere (IPFS, GitHub, any host) without trusting the host. Quick browser check: [tabbycats.party/verify](https://tabbycats.party/verify).

```json
"proof": {
  "alg": "ed25519",
  "fid": 8004,
  "signer": "0x5f12...",
  "keyOn": "farcaster",
  "signedAt": "2026-12-03T15:00:00Z",
  "contentHash": "sha256:9c1e...",
  "message": "caster-list v1\ncurator fid: 8004\ncontent: sha256:9c1e...\nsigned at: 2026-12-03T15:00:00Z",
  "signature": "0x..."
}
```

- `alg`: `"ed25519"` (defaults to `"ed25519"` if omitted; see [Planned extensions](#planned-extensions)).
- `signer`: 32-byte Ed25519 public key as `0x` + 64 hex chars (lowercase recommended).
- `signature`: 64-byte signature as `0x` + 128 hex chars.
- `signedAt`: ISO 8601 UTC timestamp.
- `keyOn`: optional host hint (`"farcaster"` or `"hypersnap"`).
- `message`: human-readable copy of the signed payload. Verifiers always reconstruct the expected message in step 2; if `proof.message` is present, it should match.

**Always hash the raw published JSON values before normalizing or applying limits.**

1. **Hash the contents.**
   Build this array using `""` for a missing `description` or `emoji` and `[]` for missing `accounts`, `words`, or `only` (`network` must be present on signed lists):

   ```json
   ["caster-list", 1, id, revision, name, description, emoji, network, accounts, words, only]
   ```

   If the list has any view settings (`hideReplies === true`, or `hideApps` or `languages` is non-empty), append three elements:
   - `hideReplies === true` (boolean)
   - `hideAppFids`: `hideApps.map(a => Number(a.fid))` in order (numbers only, no names; `[]` if `hideApps` is not an array)
   - `languages` (`[]` if missing)

   ```json
   ["caster-list", 1, id, revision, name, description, emoji, network, accounts, words, only, hideReplies, hideAppFids, languages]
   ```

   Legacy lists signed before `id` existed omit `id` and `revision` from the array.

   Serialize as compact UTF-8 JSON (no whitespace; non-ASCII characters written directly in UTF-8; only `"` and `\` escaped), matching JavaScript's `JSON.stringify` or Python's `json.dumps(x, separators=(",", ":"), ensure_ascii=False)`. Hash the UTF-8 bytes with SHA-256 (lowercase hex). The result must equal `proof.contentHash` after `sha256:`. Array element order counts for every array (`accounts`, `words`, `only`, `hideApps`, `languages`).

2. **Verify the signature.**
   Reconstruct the exact message:

   ```
   caster-list v1
   curator fid: <fid>
   content: sha256:<hash>
   signed at: <signedAt>
   ```

   Verify strict Ed25519 (RFC 8032, rejecting small-order keys, e.g. `{ zip215: false }` in `@noble/curves`) over the UTF-8 bytes of that message using `proof.signer`.

3. **Verify key ownership.**
   Confirm `proof.fid === curator.fid`, and confirm `proof.signer` is an active posting key for that fid on a public node:
   - **Farcaster** (any Snapchain or hub node, e.g. `GET https://snap.farcaster.xyz:3381/v1/onChainSignersByFid?fid=<fid>`): the latest event for that key has `eventType === "SIGNER_EVENT_TYPE_ADD"`.
   - **Hypersnap** (e.g. `GET https://haatz.quilibrium.com/v1/signer?fid=<fid>&signer=<key>`): returns HTTP `200`.

   If the curator later revokes that key, the proof stops verifying until the list is re-signed with an active key.

## Test vectors

**Content hash (no view settings):**

```
["caster-list",1,"3f1c2a4e-8b7d-4c1a-9e2f-6d5b4a3c2b1a",4,"Builders","People shipping on Farcaster & Hypersnap 🛠️","🛠️","combined",[8004,4167,3356316],[],["base","\"quotes\""]]
-> sha256:dda02d92493ae7e8f955b3c7d2deacf6488ab3ea827a54ce4ed90d63ae7b2025
```

**Content hash (with view settings: `hideReplies: true`, `hideApps: [{ "fid": 9152, "name": "Some app" }]`, `languages: ["en", "ja"]`, revision `5`):**

```
["caster-list",1,"3f1c2a4e-8b7d-4c1a-9e2f-6d5b4a3c2b1a",5,"Builders","People shipping on Farcaster & Hypersnap 🛠️","🛠️","combined",[8004,4167,3356316],[],["base","\"quotes\""],true,[9152],["en","ja"]]
-> sha256:c3f70cc1dfa9aa401281093f51ceadfa9f280574e29bb4ead7e0f21bf53c4976
```

**Ed25519 signature (using the first hash above):**

```
seed (test only): 0x000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f
signer (pubkey):  0x03a107bff3ce10be1d70dd18e74bc09967e4d6309ba50d5f1ddc8664125531b8
signedAt:         2026-12-03T15:00:00Z
message:
caster-list v1
curator fid: 8004
content: sha256:dda02d92493ae7e8f955b3c7d2deacf6488ab3ea827a54ce4ed90d63ae7b2025
signed at: 2026-12-03T15:00:00Z
signature:        0x500439ee728d04194baf558a357ad22c9396355b7a968b03a5749b2eb185b42ee21963a98fe17c28ec2d85b932f994e58642ee232a01b1a836d0fb1faeb96407
```

## Publishing and signing

Serve the JSON at a stable HTTPS URL with the `<link rel="alternate">` tag on its page. To make a list verifiable:

1. Assign a permanent lowercase UUID `id` and `revision: 1`; increment `revision` by 1 on every content change.
2. Compute `contentHash` as in step 1 of [Verification](#verification).
3. Sign the UTF-8 bytes of `caster-list v1\ncurator fid: <fid>\ncontent: sha256:<hash>\nsigned at: <signedAt>` with the curator's Ed25519 posting key (`signedAt` in ISO 8601 UTC).
4. Attach `proof: { alg: "ed25519", fid, signer, signedAt, contentHash: "sha256:<hash>", message, signature }` (`keyOn` is optional). Re-sign after every content edit.

## Sample reader (JavaScript)

```js
const TYPE = 'application/caster-list+json';

async function readList(link) {
  let res = await fetch(link, {
    headers: { accept: `${TYPE}, application/json, text/html;q=0.9` },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  if (!/json/i.test(res.headers.get('content-type') ?? '')) {
    const html = await res.text();
    const tag = [...html.matchAll(/<link\b[^>]*>/gi)]
      .map((m) => m[0])
      .find((t) => /rel=["']?alternate\b/i.test(t) && t.includes(TYPE));
    const href = tag?.match(/href=["']([^"']+)["']/i)?.[1]?.replace(/&amp;/g, '&');
    if (!href) throw new Error('No caster-list link found');
    res = await fetch(new URL(href, res.url || link));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  }

  const list = await res.json();
  if (list?.format !== 'caster-list' || list?.version !== 1) {
    throw new Error('Not a caster-list v1');
  }
  return list;
}
```

## Reference implementation (TabbyCats)

- **List JSON:** `GET https://tabbycats.party/f/<id>.json` (`worker/lists.js`).
- **Curator index:** `GET https://tabbycats.party/.well-known/caster-lists` (the fids with public lists here).
- **Curator lists:** `GET https://tabbycats.party/.well-known/caster-lists?curator=<fid>` (also served at `/api/lists?curator=<fid>`). Lists only synced, signed lists with **Show on my profile** enabled (on by default; unshared tabs stay in the browser).
- **Adding a list:** Create a new tab -> List from a link -> paste any TabbyCats link, HTML page with the `<link>` tag, or `.json` URL. Synced lists re-sign automatically when the curator edits them, credit the curator (with a Treat), and **Make it my own** forks a copy.
- **Cross-app discovery:** when signed in, TabbyCats queries other hosts' `/.well-known/caster-lists` endpoints and shows your lists under **Your lists** in Create a new tab.
- **Browser verifier:** [tabbycats.party/verify](https://tabbycats.party/verify).

## Planned extensions

All planned extensions use optional fields so v1 lists keep working:

- **Handover (`history`):** the curator signs a transfer from fid A to fid B, the new curator signs acceptance, and both signatures stay in `history` so followers keep syncing at the same URL while crediting the original curator.
- **Co-curators:** the curator authorizes additional editors; each edit is signed by whoever made it.
- **Post-quantum (`alg: "falcon-512"`):** as Hypersnap adds Falcon-512 posting keys alongside Ed25519, a list can carry a second proof with `"alg": "falcon-512"` over the same message.
