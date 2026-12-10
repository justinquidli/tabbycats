# caster-list: portable lists for Farcaster and Hypersnap

> A shared format for lists of accounts (or words), so a list made in one client works in every other: any app can read, host and add them, and each list can carry its curator's signature so anyone can verify who made it. Implementations: [TabbyCats](https://tabbycats.party) (reference), [Quilcast](https://quilcast.com), [Vibeshift](https://vibeshift.onchain.cooking), [Terminus](https://onterminus.com). This document is the spec; it is public domain (CC0).

**For implementers in a hurry:** to *read* a list, fetch its JSON and take `accounts` (fids). Everything else (sync, verification, hosting your own) is optional and described below.


**Status: caster-list v1, used by TabbyCats, Quilcast, Vibeshift and Terminus.** Additions stay optional so existing lists keep working; a breaking change would get a new version number. **Feedback:** open an issue on this repo or reply to [@ahn.eth](https://farcaster.xyz/ahn.eth). **The format itself is public domain ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)):** use it, extend it, no attribution needed.

A list of accounts (or words) that any Farcaster or Hypersnap app can read, host and add, with no key and no sign-up (`worker/lists.js`). The link people already share is the list.

**Reading one.** Every shared TabbyCats list is also JSON at its link plus `.json`, open to any site:

```
GET https://tabbycats.party/f/<id>.json
{
  "format": "caster-list", "version": 1,
  "id": "3f1c…",                      // permanent: the same across edits and mirrors
  "revision": 4,                      // goes up with every change to the list
  "name": "Builders", "emoji": "🛠️", "description": "…",
  "network": "combined",              // farcaster, hypersnap, or combined (both)
  "accounts": [8004, 4167, …],        // fids
  "only": ["…"],                      // optional: only casts with these words
  "hideReplies": true,                // optional view settings: the curator's taste (see View settings)
  "hideApps": [{ "fid": 9152, "name": "Some app" }],
  "languages": ["ja"],
  "curator": { "network": "farcaster", "fid": 8004, "username": "ahn.eth" },
  "synced": true,                     // this address always has the curator's latest version
  "url": "https://tabbycats.party/f/<id>",
  "verified": true,                   // the curator signed these exact contents (see below)
  "proof": { … }
}
```

Only `format`, `version`, `name` and `accounts` are needed; ignore anything you don't use. A word list has `words` instead of `accounts`. To stay in sync, fetch it again.

**Minus words.** An entry in `words` or `only` that starts with `-` (like `"-airdrop"`) means *hide* casts with that word, not look for it. Show a cast when it has any plain word and no minus word; a `words` list with only minus words means every cast except those, and the same goes for `only`. Words match whole words (`"gm"` matches `gm!` and `#gm`, not `gmx`), except words in Japanese, Chinese or Korean, which match anywhere in the text since those languages don't put spaces between words. An app that doesn't handle minus words should skip entries starting with `-` rather than search for them.

**View settings.** Optional, and only present when the curator set them: how the curator reads their own list, so people who add it start from the same view. `hideReplies: true` shows only casts that aren't replies. `hideApps` hides casts posted with these apps: an app is the account that requested the posting key that signed the cast (the `requestFid` in the key's metadata), with its `name` as a label. `languages` shows only casts in these languages, as standard [BCP 47](https://www.rfc-editor.org/info/bcp47) tags: a language's own code (`ja`, `en`), or `und-` plus a script for "any language in this script" (`und-Latn`, `und-Cyrl`). TabbyCats tells apart `en`, `vi`, `ko`, `ja`, `zh`, `ar`, `th`, `hi`, `he`, `el`, `und-Latn` (Latin-alphabet languages other than English and Vietnamese) and `und-Cyrl`; match the tags you can and skip the rest. They're a starting point, not a lock: whoever adds the list can change them, and their own changes should survive the curator's later edits. Apps that don't support a setting can ignore it, but a signed list's settings are part of what's signed (see the checks below), so keep them when you verify.

**Forks.** A list someone forked or copied from another is theirs: they're its `curator` and sign it. It can say where it came from with `forkedFrom: { "curator": { "network", "fid" }, "url", "revision" }`, the original's curator, link and the revision it was taken from. `forkedFrom` isn't part of what's signed (the original carries its own curator's proof); show it or not, as you like.

**Limits:** `name` up to 60 characters, `description` 200, `emoji` 8; up to 1,000 `accounts`, and in `words` / `only` up to 10 plain words plus 10 minus words (each up to 40 characters, lowercase). Text has no control characters (U+0000 to U+001F).

**Hosting your own.** Serve the same JSON anywhere, and put one tag on the list's page so any app can find it from the link people share:

```html
<link rel="alternate" type="application/caster-list+json" href="https://your.app/lists/abc.json">
```

**Adding one in TabbyCats.** Create a new tab → List from a link → paste any list link: a TabbyCats one, another app's page with the tag, or the `.json` itself. The list stays in step with its link, credits its curator (with a Treat), and "Make it my own" turns it into your own copy.

**Following a list.** Keep the `id` and the highest `revision` you've accepted, and never replace it with a lower one: an old copy served by a mirror (or anyone) still carries a valid signature for its old contents, and the revision is how you tell it's old. A followed list is the curator's view, so a new version should only replace the one you have when the curator's signature checks out for it (see the checks below); until it does, keep the last version they signed and say so. Apps that only want the accounts can skip this.

**An account's lists, in any app.** When you share a list from TabbyCats, your posting key signs its contents to prove it's yours (see below). Synced lists also show on your profile (**Show on my profile**, on unless you turn it off; copies never do), so any app can show your lists when you sign in:

```
GET https://tabbycats.party/api/lists?curator=<fid>
→ { "curator": 8004, "lists": [ { "format": "caster-list", "verified": true, … }, … ] }
```

Only lists the account shared, signed and chose to show are listed (in their current, signed version); tabs you never shared stay in your browser.

<a name="every-app-the-same-address"></a>**Every app, the same address.** So your lists follow you whichever app you made them in, any app that hosts lists can answer at one well-known path on its own domain:

```
GET https://<app>/.well-known/caster-lists?curator=<fid>
→ { "curator": 8004, "lists": [ { "format": "caster-list", "url": "https://<app>/…", "proof": { … }, … }, … ] }
```

- Each list in full, as at its own link, including `url` (its link) and `proof`.
- Only lists that account curates and chose to show; open to any site (`Access-Control-Allow-Origin: *`).
- An empty `lists` (or a 404) means none.

Apps reading it should keep only lists whose proof checks out for that fid (steps 1–3 below), so no app can put lists under someone else's name, and treat the same `id` from two apps as one list (the higher `revision` wins). TabbyCats answers at `tabbycats.party/.well-known/caster-lists` (the same as `/api/lists`), and when you sign in it asks the other apps that host lists, then shows yours under **Your lists** in Create a new tab, one tap to add.

**Check it yourself (no need to trust TabbyCats).** The quick way: [tabbycats.party/verify](https://tabbycats.party/verify) runs the three checks below in your browser, against the public Farcaster and Hypersnap records, for any list link (in TabbyCats, tap the ✓ next to a curator). The thorough way is to do them yourself. A verified list carries its curator's signature over its contents:

```
"proof": {
  "alg": "ed25519",                   // the signature scheme (see "Post-quantum" below)
  "fid": 8004,
  "signer": "0x5f12…",              // an ed25519 posting key (the kind casts are signed with)
  "keyOn": "farcaster",               // where TabbyCats found the key: farcaster (onchain registry) or hypersnap (a node)
  "signedAt": "2026-12-03T15:00:00Z",
  "contentHash": "sha256:9c1e…",
  "message": "caster-list v1\ncurator fid: 8004\ncontent: sha256:9c1e…\nsigned at: 2026-12-03T15:00:00Z",
  "signature": "0x…"
}
```

1. **Hash the contents.** Build this array, with `""` for a missing description or emoji and `[]` for missing lists:
   `["caster-list", 1, id, revision, name, description, emoji, network, accounts, words, only]`
   If the list has any view settings (`hideReplies` is `true`, or `hideApps` or `languages` isn't empty), add three more entries at the end: `hideReplies === true`, the `fid`s of `hideApps` in order (numbers only, no names; `[]` if `hideApps` isn't a list), and `languages` (`[]` for a missing one). A list without view settings hashes exactly as before they existed:
   `["caster-list", 1, id, revision, name, description, emoji, network, accounts, words, only, hideReplies, hideAppFids, languages]`
   (Lists signed before ids existed have no `id`: for those, leave `id` and `revision` out of the array.)
   Serialize it as compact JSON (no spaces; non-ASCII characters written as themselves, in UTF-8; only `"` and `\` escaped), exactly what JavaScript's `JSON.stringify` produces (in Python: `json.dumps(x, separators=(",", ":"), ensure_ascii=False)`). SHA-256 the UTF-8 bytes, lowercase hex. It must equal `contentHash` (after its `sha256:` prefix). The order of `accounts` counts.
2. **Check the signature.** Ed25519, strict (reject small-order keys), over the UTF-8 bytes of `message`, which must read exactly `caster-list v1\ncurator fid: <fid>\ncontent: sha256:<hash>\nsigned at: <signedAt>` with the hash from step 1.
3. **Check who signed.** `proof.fid` must equal `curator.fid`, and `proof.signer` must be an active key of that fid on a public node: `GET https://snap.farcaster.xyz:3381/v1/onChainSignersByFid?fid=<fid>` (Farcaster's onchain key registry, its latest event for the key is an add) or `GET https://haatz.quilibrium.com/v1/signer?fid=<fid>&signer=<key>` (Hypersnap). If the curator later removes that key, the proof stops checking out until they sign again (TabbyCats re-signs when they share or edit it).

**Test vector** (check your hashing):

```
["caster-list",1,"3f1c2a4e-8b7d-4c1a-9e2f-6d5b4a3c2b1a",4,"Builders","People shipping on Farcaster & Hypersnap 🛠️","🛠️","combined",[8004,4167,3356316],[],["base","\"quotes\""]]
→ sha256: dda02d92493ae7e8f955b3c7d2deacf6488ab3ea827a54ce4ed90d63ae7b2025
```

With view settings (`"hideReplies": true, "hideApps": [{ "fid": 9152, "name": "Some app" }], "languages": ["en", "ja"]`, revision 5):

```
["caster-list",1,"3f1c2a4e-8b7d-4c1a-9e2f-6d5b4a3c2b1a",5,"Builders","People shipping on Farcaster & Hypersnap 🛠️","🛠️","combined",[8004,4167,3356316],[],["base","\"quotes\""],true,[9152],["en","ja"]]
→ sha256: c3f70cc1dfa9aa401281093f51ceadfa9f280574e29bb4ead7e0f21bf53c4976
```

Change one account, the description, or a view setting, and the hash no longer matches, so the proof breaks. When a curator edits a synced list, their TabbyCats signs the new version automatically. That makes lists content-addressed and self-verifying, so they can be mirrored anywhere (IPFS, GitHub, your own server) and still prove who made them.

**Planned extensions** (optional fields, so v1 lists keep working; feedback welcome):
- **Handing a list over.** The curator signs "this list, from fid A to fid B", the new curator signs that they accept, and both signatures stay with the list as its `history`, so anyone can check the whole chain. Same link; followers keep syncing; the original curator stays credited ("started by").
- **Co-curators.** The curator adds editors; each edit is signed by whoever made it.
- **Post-quantum.** Ed25519 is elliptic-curve cryptography, which a large quantum computer could break; lists are as safe as the posting keys that sign casts. As Hypersnap adds Falcon-512 signatures next to Ed25519, a list can carry a second proof with `"alg": "falcon-512"` over the same message, alongside the Ed25519 one. A proof without `alg` is Ed25519.

**Publishing and signing your own lists.** Serve the JSON (above) at a stable link with the `<link rel="alternate">` tag on its page. To make a list verifiable:
1. Give it a permanent `id` (a UUID) when it's first published, and `revision: 1`; add 1 to `revision` whenever its contents change.
2. Hash the contents exactly as in step 1 of the checks above.
3. Sign the UTF-8 bytes of `caster-list v1\ncurator fid: <fid>\ncontent: sha256:<hash>\nsigned at: <signedAt>` with the curator's ed25519 posting key (the same kind of key that signs their casts), `signedAt` being an ISO 8601 UTC time.
4. Attach `proof: { alg: "ed25519", fid, signer: "0x<public key>", signedAt, contentHash: "sha256:<hash>", message, signature: "0x<64-byte signature>" }`. `keyOn` is optional (TabbyCats notes where it found the key).

Sign again after every change: a proof only counts while it matches the list's current contents.

**Sample code** (add a list by link in your app):

```js
async function readList(link) {
  let res = await fetch(link, { headers: { accept: 'application/caster-list+json, text/html' } });
  if (!res.headers.get('content-type')?.includes('json')) {
    const html = await res.text();
    const href = html.match(/<link[^>]+type="application\/caster-list\+json"[^>]+href="([^"]+)"/)?.[1];
    res = await fetch(new URL(href, link));
  }
  const list = await res.json();
  if (list.format !== 'caster-list') throw new Error('Not a list');
  return list; // list.name, list.accounts (fids), list.curator…
}
```
