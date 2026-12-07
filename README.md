# 🐈 TabbyCats

A simple, column-based reader for **Farcaster** and **Hypersnap**. Line up the feeds you care about side by side, like a board.

- **🌊 Straight from Tap**: every new cast from Farcaster and Hypersnap, live, newest first, without duplicates
- **⛩️ Farcaster / 🫰 Hypersnap**: posts by where they were written. Hypersnap apps sign with keys from Hypersnap's free key system, Farcaster apps with keys registered on Optimism, so each cast lands in exactly one (native Hypersnap accounts always count as Hypersnap)
- **👥 Following**: casts from the accounts someone follows
- **🐈 Cats**: every cast that mentions cats (cat, kitten, meow, 🐈 and friends, in many languages), carries a sticker from a cat pack (TabbyCats, Stabby Cats, Le Chat: any pack whose link says cat), has a cat in a photo, or is a picture people reply to or quote about cats (drawings the photo check misses), plus /cats and /catwalk. Every 2 minutes the Worker checks the photos posted on both networks with Cloudflare's resnet-50 image classifier and keeps the cat ones for a day (`worker/cats.js`, `worker/catpics.js`; answers cached in Cloudflare's cache, not KV); older cat-word casts come from Hypersnap's cast search
- **Linkcast** (with Linkcast's icon): links being shared, from [Linkcast](https://linkcast.xyz). Top comes from Linkcast's Top 24h API (`/api/v1/top/24h`, which Linkcast pointed us to): the last 24 hours' top links across Farcaster in Linkcast's own order. If it doesn't answer, its Top 24h page, then its daily Top RSS digest. New links from Linkcast's trusted sharers come from its Latest RSS, checked every 5 minutes while the tab is open (those casts are found on the Hypersnap node by their hash). All cached in `worker/links.js`, so Linkcast sees only a few requests. A starter feed for new boards
- **🐈‍⬛ Strays**: new faces each day. About 15 accounts you don't follow yet, mostly ones the accounts you follow have liked lately (topped up with accounts posting right now when that's thin), never one already in your tabs or the ~20 accounts that dominate your board, and only accounts with a real profile, some followers, a post this week and a human posting pace. Their own casts (replies hidden to start), at most 3 each. 🧶 reshuffles, and it remembers who it has shown you on this device (`src/strays.ts`)
- **🔎 Keywords**: casts with words, phrases, #hashtags or $tickers you pick ("gm" also matches #gm, and "eth" matches $ETH; "#gm" and "$eth" match only themselves). A minus in front hides casts with a word (`-airdrop`); a tab with only minus words shows everything else, and Straight from Tap's settings offer one as "Make a filtered tab". Japanese, Chinese and Korean words match anywhere in a cast. Keyword feeds can be shared like lists. Tap a hashtag or $ticker in any cast to preview a feed for it. Older matches come from Hypersnap's public cast search (`/v2/farcaster/cast/search` on the Hypersnap node, the same one Quilcast uses), re-checked with the feed's exact matching; emoji and Farcaster-only casts arrive live only. Cats uses the same search for older cat casts
- **📋 List**: accounts you pick, optionally only their casts with certain words. Share it as a link: synced by default (everyone who adds it gets your later changes), or as a copy they can tailor. Shared lists credit whoever first made them ("🐾 Paw-picked by @name", with a 🐟 Treat, and a one-time "Enjoying their picks?" after a few days), and the credit stays through edits and re-shares. "Make it my own" turns a synced list into your own copy. Lists are portable: any app can read, host and add them, and they prove who made them (see [Portable lists](#portable-lists-for-any-app))
- **🔔 Notifications**: replies, quotes, mentions, likes, recasts, follows and treats, including replies on older casts (from the node's notifications) and, if you like, replies anywhere in threads you started. Sticker pack makers get a daily count of their stickers used (pinned, or not; see [Sticker counts](#sticker-counts-open-to-any-app))
- **Thread** on any cast opens the whole conversation: where it started, every reply down to that cast, and the replies to it, each full size to reply, like or treat. A reply with replies of its own shows "Show N replies ›" to follow that branch; Back steps out (`src/ThreadView.tsx`)
- **Counts and your reactions**: each cast shows its replies, recasts and likes, and whether you've already liked or recast it (from any app). Loaded for casts near the screen, 25 at a time, from the Hypersnap node's cast lookup, and bumped live as likes, recasts and replies stream in (`src/counts.ts`)
- **X posts** linked in casts show as a post (avatar, name, full text, photos or video, date and counts), drawn by TabbyCats from FxTwitter's public API; nothing from X runs on the page
- **Cast links**: Copy link copies `tabbycats.party/c/<hash>`, which opens that cast's thread in TabbyCats (for anyone, signed in or not). Its link preview shows the author, the text and the cast's first picture (`castPage` in `worker/index.js`). Casts in the Linkcast tab copy their Linkcast link
- New feeds are set up in one dialog: what's in it, name, icon, network and replies on the left, a live preview on the right
- Rename columns, give them an emoji, reorder, hide replies, pause, remove
- Mute accounts across every column
- Open any cast in another client: Farcaster, Quilcast, Firefly and more (list adapted from [Forkcaster](https://github.com/artlu99/forkcaster_xyz), MIT)

Everything is saved in your browser. Posting keys are created by the browser as non-exportable keys and kept in IndexedDB (like Quilcast): TabbyCats can sign with them, but no script can read them out. There is no backend and no account; TabbyCats reads straight from public nodes:

| Network | Node |
|---|---|
| Farcaster | `https://snap.farcaster.xyz:3381` |
| Hypersnap | `https://haatz.quilibrium.com` or `https://hypersnap.rainonmeproductions.com` (switch in About) |

**Videos:** video links in casts play inline. Farcaster's streams (`.m3u8`) play natively in Safari; elsewhere a stream player (hls.js) loads the first time you press play.

**Another device:** About → Move to another device makes a one-time link (and QR code) holding your feeds, their order and your mutes. It works once, within an hour. Sign-ins don't move: each device makes its own key.

**Photos:** attach up to 2 per cast (button, paste or drag). They're redrawn in the browser first (max 2048px, no location or camera data; GIFs are kept as they are), then uploaded straight from the browser to a free public [Blossom](https://github.com/hzrd149/blossom) host: blossom.primal.net, falling back to nostr.download and blossom.band. Each upload is signed with a throwaway key. TabbyCats never stores photos, and those hosts make no promise to keep them forever (see `src/upload.ts`).

**GIFs:** the GIF button searches Tenor through the Worker (`/api/gifs`, using the keyless Tenor mirror from [Kite](https://github.com/sah-ban/kite)), so browsers never contact the GIF source directly. A picked GIF is attached by its `media.tenor.com` link; nothing is uploaded (see `worker/gifs.js`).

**Treats:** 🐟 Treat sends tokens to anyone on your feed; see [Treats, powered by Quidli Connect](#treats-powered-by-quidli-connect).

**Stickers:** the Sticker button in the composer follows the community [sticker pack draft](https://vibeshift.onchain.cooking/miniapps/vibeshift/stickers/INTEGRATION.md) (format `farcaster-sticker-pack` v1, with the draft 0.2 `#sticker=v1` marker). A sticker is an ordinary image embed, so every app shows it; TabbyCats shows marked ones small and frameless. Only TabbyCats's own pack comes installed (thirteen cat stickers at 200×200, `public/stickers/tabbycats/pack.json`, made with `scripts/make-stickers.mjs`, cat faces from Noto Emoji, free for any app to use and mirror); Browse packs lists the public directory in its own order, and any pack can be added by link (saved on this device only). Stickers a pack labels as charges (like the Network Code pack's accusations) are grouped under **NSFNS**, not safe for Network School. Quilcast's own sticker packs work too: their stickers (`quilcast.com/st/<pack>/<sticker>.webp`) show as stickers, tapping one offers its pack, Quilcast's pack links (`stickers.quilcast.com/<id>`) open the same Add pack pop-up, and Quilcast packs from the directory are listed in Browse packs (read through an adapter in `worker/stickers.js`). Packs can be shared: Share in the picker copies `tabbycats.party/?stickers=<pack link>`, which opens an Add pack pop-up, and tapping a sticker in a cast opens its pack the same way. The Worker fetches packs for the page with size and format checks (`worker/stickers.js`).

**Posting (Farcaster):** sign in with Farcaster by scanning a QR code and approving TabbyCats in the Farcaster app. TabbyCats then holds a posting key in your browser that can cast, reply, like, recast and follow, but can't move your account. Remove it any time in Farcaster's settings under Connected apps. 

**Posting (Hypersnap):** connect the wallet that holds your account (Rabby, MetaMask, a wallet app's browser) and approve two signatures, or unlock with your account's recovery phrase. Either way your account's custody wallet signs a 90-day posting key that goes straight to a Hypersnap node, with no gas and no Farcaster step. The phrase is used once, in your browser, and is never saved or sent anywhere (see `src/hypersnap.ts`). Once the key is confirmed, the page tells the Worker the account's fid so sign-ins can be counted (Farcaster ones are already counted onchain). The Worker checks the key exists, then stores only the fid, the first and last sign-in dates, and the public posting key (so posts made with it can be counted, as Farcaster's onchain keys allow): no IP or browser details (see `worker/signins.js`). Works for accounts created before the Nov 12, 2026 split and for native Hypersnap accounts.

The app's own accounts are [@tabbycats](https://farcaster.xyz/tabbycats) on Farcaster (FID 3359500) and [TabbyCats](https://quilcast.com/u/4294967372) on Hypersnap (FID 4294967372). Its keys live outside the repo; `scripts/update-profile.mjs` updates its profile.

## Treats, powered by Quidli Connect

Treat anyone on your feed with tokens, whether they're on Farcaster or Hypersnap, right from the cast, without leaving TabbyCats or switching wallets.

- **One button.** 🐟 Treat on a cast (or a profile card, or a shared feed's "Paw-picked by" credit) sends that account a treat. On your own casts, the same button treats everyone who engaged in one go: replied and quoted start ticked, recast and liked start unticked, and you set one amount per person.
- **Your spending wallet, not your account's.** Treats come from your [Quidli Connect](https://connect.quid.li) wallet, never the wallet that owns your Farcaster or Hypersnap account. Keep in it only what you want to spend.
- **Amounts in the token.** You type how much of the token to send ("0.5 USDC", "250 DEGEN"), with a dollar estimate underneath where there's a price.
- **A daily limit you set.** TabbyCats won't send more than your limit (in dollars, by that estimate) in a day.
- **Any token, any Connect chain.** USDC on Base by default, or any token you hold on Connect's other chains. Your Connect wallet also needs a little of the chain's own coin for network fees (a few cents of ETH on Base).
- **Receiving.** Accounts that exist on both networks (everyone from before the Nov 12, 2026 split) receive automatically, wherever they've chosen in Connect. Accounts made on Hypersnap set up receiving once at `tabbycats.party/?treats=receive`. Until they do, senders get a "Let them know" link instead of paying.
- **Treats you get, in Notifications.** "🐟 @x sent you 1 USDC (on Base) via Quidli Connect", with the sender's note if they added one (up to 140 characters), the transaction and the cast it was for. Only treats sent through TabbyCats show; only you can see yours.

**Setting it up:** sign in at [connect.quid.li](https://connect.quid.li), turn on Smart Send, copy your API key, and paste it into TabbyCats the first time you press 🐟 Treat. After that, each treat is one tap, with no signing step.

**Details for developers:**
- **Payments.** Payments use Connect's Smart Send (`/drop`). Amounts are typed in the token and sent exactly as typed; DexScreener prices them for the daily limit and hides airdropped spam tokens (dollar stablecoins count as exactly $1).
- **Paying several accounts.** Treating every account that engaged pays up to 10 accounts per payment.
- **No double payments.** Every payment has an idempotency key, so a retry after an unclear outcome never pays twice.
- **The key.** Your Connect API key stays in your browser. The Worker only forwards it to Connect, which doesn't accept calls from other sites, and never stores or logs it (see `worker/tips.js`). Connect keys have no spending limits of their own, which is why TabbyCats enforces the daily limit.
- **Hypersnap-made accounts.** They register their receiving wallet with a signature from their Hypersnap posting key. The signature is tied to their Connect key, and TabbyCats only ever pays them at that wallet.
- **What the Worker keeps.** Daily totals (sends and dollars), and for each treat, a note for each recipient: the sender's account (checked from the sender's own Connect account), their note, the amount, token, chain, transaction and cast. Kept 30 days. A recipient's list is only given to a request signed with one of that account's posting keys (`receivedTreats` in `worker/tips.js`).

## Sticker counts, open to any app

Every 2 minutes the Worker reads the new casts on both networks and counts the stickers in them (`worker/stickeruse.js`). Counts only: it never keeps who used a sticker or in which cast.
- **What's a sticker:** an image embed with the `#sticker=v1` marker, a Quilcast sticker link (`quilcast.com/st/…`), a TabbyCats sticker link, or an image from a pack in the public directory.
- **Which pack:** the `pack=` in the marker, else the pack whose stickers include that image (packs are learned from the directory and from pack links cast on the networks).
- **Who made it:** the fid the pack names (Quilcast packs), else its author's @handle, else the first account seen casting the pack's link. A maker using their own stickers isn't counted. Makers see a daily card in TabbyCats' Notifications.
- **Which app:** from the key the cast was signed with (the app that added it, like cast cards' app tag). Keys an account approved for itself are named when the app is recognizable: TabbyCats' Hypersnap keys, and Quilcast's (90 days, its 7 permissions). Anything else is "Other".
- **Days are UTC.** A cast that reaches both networks counts once.

Any app can read the counts, no key needed (cached 5 minutes):

```
GET https://tabbycats.party/api/stickers/uses?pack=<pack link>
→ { "pack": "…", "today": 4, "week": 21, "days": { "2026-12-03": 4, … },
    "stickers": { "<sticker image link>": 7, … }, "apps": { "Quilcast": 9, "TabbyCats": 6, … } }

GET https://tabbycats.party/api/stickers/uses
→ { "packs": { "<pack link>": { "today": 4, "week": 21 }, … } }
```

Use the pack link exactly as the pack is published (its `.json`, or for Quilcast packs `https://quilcast.com/api/stickers/pack/<id>`).

## Portable lists, for any app

The spec on its own page, for implementers (and their agents): [docs/caster-list.md](docs/caster-list.md).

**Status: community draft (caster-list v1).** Comments and changes welcome before other apps ship it; once they do, breaking changes get a new version number. **Feedback:** open an issue on this repo or reply to [@ahn.eth](https://farcaster.xyz/ahn.eth). **The format itself is public domain ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)):** use it, extend it, no attribution needed.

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
  "curator": { "network": "farcaster", "fid": 8004, "username": "ahn.eth" },
  "synced": true,                     // this address always has the curator's latest version
  "url": "https://tabbycats.party/f/<id>",
  "verified": true,                   // the curator signed these exact contents (see below)
  "proof": { … }
}
```

Only `format`, `version`, `name` and `accounts` are needed; ignore anything you don't use. A word list has `words` instead of `accounts`. To stay in sync, fetch it again.

**Minus words.** An entry in `words` or `only` that starts with `-` (like `"-airdrop"`) means *hide* casts with that word, not look for it. Show a cast when it has any plain word and no minus word; a `words` list with only minus words means every cast except those, and the same goes for `only`. Words match whole words (`"gm"` matches `gm!` and `#gm`, not `gmx`), except words in Japanese, Chinese or Korean, which match anywhere in the text since those languages don't put spaces between words. An app that doesn't handle minus words should skip entries starting with `-` rather than search for them.

**Limits:** `name` up to 60 characters, `description` 200, `emoji` 8; up to 1,000 `accounts`, and in `words` / `only` up to 10 plain words plus 10 minus words (each up to 40 characters, lowercase). Text has no control characters (U+0000 to U+001F).

**Hosting your own.** Serve the same JSON anywhere, and put one tag on the list's page so any app can find it from the link people share:

```html
<link rel="alternate" type="application/caster-list+json" href="https://your.app/lists/abc.json">
```

**Adding one in TabbyCats.** Create a new tab → List from a link → paste any list link: a TabbyCats one, another app's page with the tag, or the `.json` itself. The list stays in step with its link, credits its curator (with a Treat), and "Make it my own" turns it into your own copy.

**Following a list.** Keep the `id` and the highest `revision` you've accepted, and never replace it with a lower one: an old copy served by a mirror (or anyone) still carries a valid signature for its old contents, and the revision is how you tell it's old. Apps that only want the accounts can skip this.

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
   (Lists signed before ids existed have no `id`: for those, leave `id` and `revision` out of the array.)
   Serialize it as compact JSON (no spaces; non-ASCII characters written as themselves, in UTF-8; only `"` and `\` escaped), exactly what JavaScript's `JSON.stringify` produces (in Python: `json.dumps(x, separators=(",", ":"), ensure_ascii=False)`). SHA-256 the UTF-8 bytes, lowercase hex. It must equal `contentHash` (after its `sha256:` prefix). The order of `accounts` counts.
2. **Check the signature.** Ed25519, strict (reject small-order keys), over the UTF-8 bytes of `message`, which must read exactly `caster-list v1\ncurator fid: <fid>\ncontent: sha256:<hash>\nsigned at: <signedAt>` with the hash from step 1.
3. **Check who signed.** `proof.fid` must equal `curator.fid`, and `proof.signer` must be an active key of that fid on a public node: `GET https://snap.farcaster.xyz:3381/v1/onChainSignersByFid?fid=<fid>` (Farcaster's onchain key registry, its latest event for the key is an add) or `GET https://haatz.quilibrium.com/v1/signer?fid=<fid>&signer=<key>` (Hypersnap). If the curator later removes that key, the proof stops checking out until they sign again (TabbyCats re-signs when they share or edit it).

**Test vector** (check your hashing):

```
["caster-list",1,"3f1c2a4e-8b7d-4c1a-9e2f-6d5b4a3c2b1a",4,"Builders","People shipping on Farcaster & Hypersnap 🛠️","🛠️","combined",[8004,4167,3356316],[],["base","\"quotes\""]]
→ sha256: dda02d92493ae7e8f955b3c7d2deacf6488ab3ea827a54ce4ed90d63ae7b2025
```

Change one account, or the description, and the hash no longer matches, so the proof breaks. When a curator edits a synced list, their TabbyCats signs the new version automatically. That makes lists content-addressed and self-verifying, so they can be mirrored anywhere (IPFS, GitHub, your own server) and still prove who made them.

**Planned extensions** (optional fields, so v1 lists keep working; feedback welcome):
- **Handing a list over.** The curator signs "this list, from fid A to fid B", the new curator signs that they accept, and both signatures stay with the list as its `history`, so anyone can check the whole chain. Same link; followers keep syncing; the original curator stays credited ("started by").
- **Co-curators.** The curator adds editors; each edit is signed by whoever made it.
- **Post-quantum.** Ed25519 is elliptic-curve cryptography, which a large quantum computer could break; lists are as safe as the posting keys that sign casts. As Hypersnap adds Falcon-512 signatures next to Ed25519, a list can carry a second proof with `"alg": "falcon-512"` over the same message, alongside the Ed25519 one. A proof without `alg` is Ed25519.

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

## Develop

```sh
npm install
npm run dev     # http://localhost:5173
npm run build   # static site in dist/
```

## License

MIT. The @tabbycats profile picture uses the 🐈 from Google's [Noto Emoji](https://github.com/googlefonts/noto-emoji) (Apache 2.0).

## Deploy

Hosted on Cloudflare Workers (static assets). `worker/index.js` serves the app and redirects `tabbycat.party` and `www.*` to `tabbycats.party`.

```sh
npm run build && npx wrangler deploy
```
