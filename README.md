# 🐈 TabbyCats

A simple, column-based reader for **Farcaster** and **Hypersnap**. Line up the feeds you care about side by side, like a board.

- **🌊 Straight from Tap**: every new cast from Farcaster and Hypersnap, live, newest first, without duplicates
- **⛩️ Farcaster / 🫰 Hypersnap**: posts by where they were written. Hypersnap apps sign with keys from Hypersnap's free key system, Farcaster apps with keys registered on Optimism, so each cast lands in exactly one (native Hypersnap accounts always count as Hypersnap)
- **👥 Following**: casts from the accounts someone follows
- **🐈 Cats**: every cast that mentions cats (cat, kitten, meow, 🐈 and friends, in many languages), carries a sticker from a cat pack (TabbyCats, Stabby Cats, Le Chat: any pack whose link says cat), has a cat in a photo, or is a picture people reply to or quote about cats (drawings the photo check misses), plus /cats and /catwalk. Every 2 minutes the Worker checks the photos posted on both networks with Cloudflare's resnet-50 image classifier and keeps the cat ones for a day (`worker/cats.js`, `worker/catpics.js`; answers cached in Cloudflare's cache, not KV); older cat-word casts come from Hypersnap's cast search
- **Linkcast** (with Linkcast's icon): links being shared, from [Linkcast](https://linkcast.xyz). Top comes from Linkcast's Top 24h API (`/api/v1/top/24h`, which Linkcast pointed us to): the last 24 hours' top links across Farcaster in Linkcast's own order. If it doesn't answer, its Top 24h page, then its daily Top RSS digest. New links from Linkcast's trusted sharers come from its Latest RSS, checked every 5 minutes while the tab is open (those casts are found on the Hypersnap node by their hash). All cached in `worker/links.js`, so Linkcast sees only a few requests. A starter feed for new boards
- **🐈‍⬛ Strays**: new faces each day. About 15 accounts you don't follow yet, mostly ones the accounts you follow have liked lately (topped up with accounts posting right now when that's thin), never one already in your tabs or the ~20 accounts that dominate your board, and only accounts with a real profile, some followers, a post this week and a human posting pace. Their own casts (replies hidden to start), at most 3 each. 🧶 reshuffles, and it remembers who it has shown you on this device (`src/strays.ts`)
- **🔎 Keywords**: casts with words, phrases, #hashtags or $tickers you pick ("gm" also matches #gm, and "eth" matches $ETH; "#gm" and "$eth" match only themselves). A minus in front hides casts with a word (`-airdrop`); a tab with only minus words shows everything else, and Straight from Tap's settings offer one as "Make a filtered tab". Japanese, Chinese and Korean words match anywhere in a cast. Keyword feeds can be shared like lists. Tap a hashtag or $ticker in any cast to preview a feed for it. Older matches come from Hypersnap's public cast search (`/v2/farcaster/cast/search` on the Hypersnap node, the same one Quilcast uses), re-checked with the feed's exact matching; emoji and Farcaster-only casts arrive live only. Cats uses the same search for older cat casts
- **📋 List**: accounts you pick, optionally only their casts with certain words. Share it as a link: synced by default (everyone who adds it gets your later changes), or as a copy they can tailor. A list you follow credits its curator ("🐾 Paw-picked by @name", with a 🐟 Treat, and a one-time "Enjoying their picks?" after a few days), and carries their view settings (hide replies, hidden apps, languages), yours to change. Forking it makes it your own list, credited to you, with "🍴 from @name" for where it came from. Lists are portable: any app can read, host and add them, and they prove who made them (see [Portable lists](#portable-lists-for-any-app))
- **🔔 Notifications**: replies, quotes, mentions, likes, recasts, follows and treats, including replies on older casts (from the node's notifications) and, if you like, replies anywhere in threads you started. Sticker pack makers get a daily count of their stickers used (pinned, or not; see [Sticker counts](#sticker-counts-open-to-any-app))
- **Tap any cast** to open its thread, the whole conversation: where it started, every reply down to that cast, and the replies to it, each full size to reply, like or treat. A reply with replies of its own shows "Show N replies ›" to follow that branch; Back steps out. Under the cast a thread is about, "12 likes · 3 recasts" opens who liked and who recast it, from both networks (`src/ThreadView.tsx`, `src/reactors.tsx`)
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

**Photos and videos:** attach up to 4 per cast (button, paste or drag). Photos are redrawn in the browser first (max 2048px, no location or camera data; GIFs are kept as they are) and MP4/MOV videos have their location, device and filming-time metadata blanked, then they're uploaded straight from the browser to a free public [Blossom](https://github.com/hzrd149/blossom) host: blossom.primal.net, falling back to blossom.band (up to 20 MB). Each upload is signed with a throwaway key. TabbyCats never stores photos, and those hosts make no promise to keep them forever (see `src/upload.ts`).

**GIFs:** the GIF button searches Tenor through the Worker (`/api/gifs`, using the keyless Tenor mirror from [Kite](https://github.com/sah-ban/kite)), so browsers never contact the GIF source directly. A picked GIF is attached by its `media.tenor.com` link; nothing is uploaded (see `worker/gifs.js`).

**Treats:** 🐟 Treat sends tokens to anyone on your feed; see [Treats, powered by Quidli Connect](#treats-powered-by-quidli-connect).

**Stickers:** the Sticker button in the composer follows the community [sticker pack draft](https://vibeshift.onchain.cooking/miniapps/vibeshift/stickers/INTEGRATION.md) (format `farcaster-sticker-pack` v1, with the draft 0.2 `#sticker=v1` marker). A sticker is an ordinary image embed, so every app shows it; TabbyCats shows marked ones small and frameless. Only TabbyCats's own pack comes installed (thirteen cat stickers at 200×200, `public/stickers/tabbycats/pack.json`, made with `scripts/make-stickers.mjs`, cat faces from Noto Emoji, free for any app to use and mirror); Browse packs lists the public directory in its own order, and any pack can be added by link (saved on this device only). Stickers a pack labels as charges (like the Network Code pack's accusations) are grouped under **NSFNS**, not safe for Network School. Quilcast's own sticker packs work too: their stickers (`quilcast.com/st/<pack>/<sticker>.webp`) show as stickers, tapping one offers its pack, Quilcast's pack links (`stickers.quilcast.com/<id>`) open the same Add pack pop-up, and Quilcast packs from the directory are listed in Browse packs (read through an adapter in `worker/stickers.js`). Packs can be shared: Share in the picker copies `tabbycats.party/?stickers=<pack link>`, which opens an Add pack pop-up, and tapping a sticker in a cast opens its pack the same way. The Worker fetches packs for the page with size and format checks (`worker/stickers.js`).

**Posting (Farcaster):** sign in with Farcaster by scanning a QR code and approving TabbyCats in the Farcaster app. TabbyCats then holds a posting key in your browser that can cast, reply, like, recast and follow, but can't move your account. Remove it any time in Farcaster's settings under Connected apps. 

**Posting (Hypersnap):** connect the wallet that holds your account (Rabby, MetaMask, a wallet app's browser) and approve two signatures, or unlock with your account's recovery phrase. Either way your account's custody wallet signs a 90-day posting key that goes straight to a Hypersnap node, with no gas and no Farcaster step. The phrase is used once, in your browser, and is never saved or sent anywhere (see `src/hypersnap.ts`). Once the key is confirmed, the page tells the Worker the account's fid so sign-ins can be counted (Farcaster ones are already counted onchain). The Worker checks the key exists, then stores only the fid, the first and last sign-in dates, and the public posting key (so posts made with it can be counted, as Farcaster's onchain keys allow): no IP or browser details (see `worker/signins.js`). Works for accounts created before the Nov 12, 2026 split and for native Hypersnap accounts.

The app's own accounts are [@tabbycats](https://farcaster.xyz/tabbycats) on Farcaster (FID 3359500) and [TabbyCats](https://quilcast.com/u/4294967372) on Hypersnap (FID 4294967372). Its keys live outside the repo; `scripts/update-profile.mjs` updates its profile.

## Treats, powered by Quidli Connect

Treat anyone on your feed with tokens, whether they're on Farcaster or Hypersnap, right from the cast, without leaving TabbyCats or switching wallets.

- **One button.** 🐟 Treat on a cast (or a profile card, or a shared feed's "Paw-picked by" credit) sends that account a treat. On your own casts, the same button treats everyone who engaged in one go: replied and quoted start ticked, recast and liked start unticked, and you set one amount per person.
- **Your spending wallet, not your account's.** Treats come from your [Quidli Connect](https://connect.quidli.xyz) Agent wallet, never the wallet that owns your Farcaster or Hypersnap account. Keep in it only what you want to spend.
- **Amounts in the token.** You type how much of the token to send ("0.5 USDC", "250 DEGEN"), with a dollar estimate underneath where there's a price.
- **A daily limit you set.** TabbyCats won't send more than your limit (in dollars, by that estimate) in a day.
- **Any token, any Connect chain.** USDC on Base by default, or any token you hold on Connect's other chains. Your Agent wallet also needs a little of the chain's own coin for network fees (a few cents of ETH on Base).
- **Receiving.** Accounts that exist on both networks (everyone from before the Nov 12, 2026 split) receive automatically, wherever they've chosen in Connect. Accounts made on Hypersnap set up receiving once at `tabbycats.party/?treats=receive`. Until they do, senders get a "Let them know" link instead of paying.
- **Treats you get, in Notifications.** "🐟 @x sent you 1 USDC (on Base) via Quidli Connect", with the sender's note if they added one (up to 140 characters), the transaction and the cast it was for. Only treats sent through TabbyCats show; only you can see yours.

**Setting it up:** sign in at [connect.quidli.xyz/agents](https://connect.quidli.xyz/agents), tap Enable API access, turn on Payments, copy your API key, and paste it into TabbyCats the first time you press 🐟 Treat. After that, each treat is one tap, with no signing step.

**Details for developers:**
- **Payments.** Payments use Connect's `/drop` endpoint, sent from your Agent wallet. Amounts are typed in the token and sent exactly as typed; DexScreener prices them for the daily limit and hides airdropped spam tokens (dollar stablecoins count as exactly $1).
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

**The spec lives on one page: [docs/caster-list.md](docs/caster-list.md)** (format, signing, checks, test vectors). It's public domain ([CC0](https://creativecommons.org/publicdomain/zero/1.0/)); feedback: open an issue or reply to [@ahn.eth](https://farcaster.xyz/ahn.eth). Implemented by TabbyCats, [Quilcast](https://quilcast.com), [Vibeshift](https://vibeshift.onchain.cooking) and [Terminus](https://onterminus.com).

How TabbyCats uses it (`worker/lists.js`, `src/share.tsx`):
- **A followed list is its curator's view.** Every version followers get is signed by the curator's posting key: synced lists publish when the curator taps Done, signed; edited while signed out, the changes wait on that device (with a note) and go out once they sign in. Making a new synced list needs sign-in; sharing a copy, or a list you follow, doesn't.
- **The curator's view settings travel with it**, signed: hide replies, apps whose casts are hidden, and languages (standard tags; the languages you read every tab in become the tab's own when you share it). Readers start there and can change any of them; their changes survive the curator's later edits.
- **Lists from other apps' links** only take a new version when its curator signed it; otherwise the tab keeps the last signed one and says so.
- **Forks and copies are yours**: credited to and signed by you, with one quiet "🍴 from @x" line for the list they came from (`forkedFrom`, one level, like a forked repo).
- **Read any list** at its link plus `.json`; an account's lists at `/.well-known/caster-lists?curator=<fid>` (TabbyCats asks Quilcast and Vibeshift the same when you sign in, for **Your lists**).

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
