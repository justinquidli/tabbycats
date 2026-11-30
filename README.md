# 🐈 TabbyCats

A simple, column-based reader for **Farcaster** and **Hypersnap**. Line up the feeds you care about side by side, like a board.

- **🌊 Straight from Tap**: every new cast from Farcaster and Hypersnap, live, newest first, without duplicates
- **⛩️ Farcaster / 🫰 Hypersnap**: posts by where they were written. Hypersnap apps sign with keys from Hypersnap's free key system, Farcaster apps with keys registered on Optimism, so each cast lands in exactly one (native Hypersnap accounts always count as Hypersnap)
- **👥 Following**: casts from the accounts someone follows
- **🐈 Cats**: every cast that mentions cats (cat, kitten, meow, 🐈 and friends) or has a cat in a photo, plus /cats and /catwalk. Matches arrive live, since the networks have no search. Photos are checked by the Worker with Cloudflare's resnet-50 image classifier (`worker/catpics.js`); each image once, answers cached for 30 days in Cloudflare's cache (not KV, to stay within its free daily writes)
- **Linkcast** (with Linkcast's icon): links people are sharing on Farcaster, from [Linkcast](https://linkcast.xyz): the last 24 hours ranked by likes and recasts first, then new ones as Linkcast picks them up, checked every 5 minutes while the tab is open (`worker/links.js`, cached so Linkcast sees only a few requests). A starter feed for new boards
- **🔎 Keywords**: casts with words, phrases or hashtags you pick ("gm" also matches #gm; "#gm" only the hashtag). Keyword feeds can be shared like custom feeds (their own copy, or synced with yours). Tap a hashtag in any cast to preview a feed for it. Older matches come from Hypersnap's public cast search (`/v2/farcaster/cast/search` on the Hypersnap node, the same one Quilcast uses), re-checked with the feed's exact matching; emoji and Farcaster-only casts arrive live only. Cats uses the same search for older cat casts
- **📋 Custom feeds**: pick the accounts yourself, and share them as a link. Shared feeds credit whoever first made them ("🐾 Paw-picked by @name"), and the credit stays through edits and re-shares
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

**Treats:** 🐾 Treat on casts and on shared-feed credits sends money with [Quidli Connect](https://connect.quid.li): USDC on Base by default (network fees covered there), or any token you hold on Connect's other chains (Ethereum, OP, Arbitrum, Polygon, Avalanche, World Chain, Celo, Monad, Arc, Robinhood Chain, Solana), where you pay the network fee. Amounts are in dollars, priced with DexScreener, which also hides airdropped spam tokens. You connect your own Connect API key once (with Smart Send on); after that each treat is one tap, from your Connect wallet, with no signing step. The key stays in your browser; the Worker only forwards it to Connect (which doesn't accept calls from other sites) and never stores or logs it (see `worker/tips.js`). TabbyCats enforces a daily limit you pick, since Connect keys have none. On your own casts, the same 🐾 Treat button pays the people who engaged in one go (Connect pays up to 10 people per payment), grouped as replied and quoted (ticked) and recast and liked (unticked); untick anyone you'd rather not, and people you've already treated for that cast start unticked. Accounts made on Hypersnap receive treats only at a Connect wallet they register (Receive treats, at `?treats=receive`); until then senders can Let them know. Recipients are found by fid; accounts made on Hypersnap get treats at the wallet they registered. The Worker keeps only daily totals (opens, sends, dollars).

**Stickers:** the Sticker button in the composer follows the community [sticker pack draft](https://vibeshift.onchain.cooking/miniapps/vibeshift/stickers/INTEGRATION.md) (format `farcaster-sticker-pack` v1, with the draft 0.2 `#sticker=v1` marker). A sticker is an ordinary image embed, so every app shows it; TabbyCats shows marked ones small and frameless. Only TabbyCats's own pack comes installed (six cat stickers, `public/stickers/tabbycats/pack.json`, cat faces from Noto Emoji, free for any app to use and mirror); Browse packs lists the public directory in its own order, and any pack can be added by link (saved on this device only). Stickers a pack labels as charges (like the Network Code pack's accusations) are grouped under **NSFNS**, not safe for Network School. Quilcast's own sticker packs work too: their stickers (`quilcast.com/st/<pack>/<sticker>.webp`) show as stickers, tapping one offers its pack, and Quilcast packs from the directory are listed in Browse packs (read through an adapter in `worker/stickers.js`). Packs can be shared: Share in the picker copies `tabbycats.party/?stickers=<pack link>`, which opens an Add pack pop-up, and tapping a sticker in a cast opens its pack the same way. The Worker fetches packs for the page with size and format checks (`worker/stickers.js`).

**Posting (Farcaster):** sign in with Farcaster by scanning a QR code and approving TabbyCats in the Farcaster app. TabbyCats then holds a posting key in your browser that can cast, reply, like and recast, but can't move your account. Remove it any time in Farcaster's settings under Connected apps. 

**Posting (Hypersnap):** unlock with your account's recovery phrase. The phrase is used once, in your browser, to sign a 90-day posting key, and is never saved or sent anywhere (see `src/hypersnap.ts`). Once the key is confirmed, the page tells the Worker the account's fid so sign-ins can be counted (Farcaster ones are already counted onchain). The Worker checks the key exists, then stores only the fid and the first and last sign-in dates: no IP or browser details (see `worker/signins.js`). Works for accounts created before the Nov 12, 2026 split and for native Hypersnap accounts.

The app's own accounts are [@tabbycats](https://farcaster.xyz/tabbycats) on Farcaster (FID 3359500) and [TabbyCats](https://quilcast.com/u/4294967372) on Hypersnap (FID 4294967372). Its keys live outside the repo; `scripts/update-profile.mjs` updates its profile.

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
