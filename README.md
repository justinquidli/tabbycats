# 🐈 TabbyCats

A column-based client for **Farcaster** and **Hypersnap**, live at **[tabbycats.party](https://tabbycats.party)**. Line up the feeds you care about side by side, like a board.

## Features

- **Straight from Tap:** live, deduplicated stream of casts across Farcaster and Hypersnap.
- **Farcaster / Hypersnap:** filter casts by which network signed them.
- **Following, Favorites & Strays:** accounts you follow, accounts you like most, and daily discovery of new accounts outside your board.
- **Channels, Cats & Linkcast:** Farcaster `/channel` feeds, cat casts (keywords, stickers, and cat-photo detection), and top/latest links from [Linkcast](https://linkcast.xyz).
- **Keywords, Lists & Boards:** custom word, `#hashtag`, `$ticker`, and `-exclude` feeds, shareable curated account lists, and multiple boards to separate sets of tabs.
- **Search:** global search across accounts, channels, and casts.
- **Notifications, alerts & threads:** replies, quotes, mentions, reactions, treats, full conversation threads, per-column catch-up dividers, unread badges, and opt-in desktop / Web Push alerts.
- **Posting, media & translation:** cast, reply, like, recast, follow, attach photos/videos/GIFs/stickers, play direct audio/video embeds inline, translate casts, mute accounts, switch between Tabby Cat / Black Cat themes (EN/JA/KO), and open casts in other clients (client list adapted from [Forkcaster](https://github.com/artlu99/forkcaster_xyz), MIT).
- **Treats:** tip anyone on Farcaster or Hypersnap directly from a cast using [Quidli Connect](https://connect.quidli.xyz).

## Keys, privacy & nodes

Columns, settings, and mutes live in your browser (transferable to another device via a one-time link/QR code in Settings). Posting keys are generated in-browser as non-exportable keys in IndexedDB; TabbyCats never holds your keys or recovery phrase.

| Network | Public nodes |
|---|---|
| Farcaster | `https://snap.farcaster.xyz:3381`, `https://crackle.farcaster.xyz:3381`, `https://rho.farcaster.xyz:3381` |
| Hypersnap | `https://haatz.quilibrium.com`, `https://hypersnap.rainonmeproductions.com`, `https://hypersnap.imgnai.com` |

See [docs/terms/en.md](docs/terms/en.md) for full details on media uploads, GIF search, Web Push alerts, what the Cloudflare Worker proxies/stores, and data deletion.

## Treats, powered by Quidli Connect

Send any token held in your [Quidli Connect](https://connect.quidli.xyz) Agent wallet across Connect's supported chains, directly from a cast, profile, or curated list (or treat everyone who engaged on your own cast in one go).

- **Setup:** sign in at [connect.quidli.xyz](https://connect.quidli.xyz), turn on **Payments** on the Agents page, copy your API key from the Developers page, and paste it into TabbyCats when you tap 🐟 Treat.
- **Safety:** your Connect API key stays in your browser (forwarded through the Worker, never stored or logged), payments use idempotency keys, and TabbyCats enforces a daily dollar limit you set.
- **Receiving:** pre-split accounts receive automatically through Connect (view received treats at [wallet.quidli.xyz](https://wallet.quidli.xyz)). Native Hypersnap accounts register a receiving wallet once at `tabbycats.party/?treats=receive`.

## Portable lists, for any app

TabbyCats lists follow the open, signed **`caster-list`** format (CC0), implemented by TabbyCats, [Quilcast](https://quilcast.com), [Vibeshift](https://vibeshift.onchain.cooking), and [Terminus](https://onterminus.com).

- **Spec & verification:** [docs/caster-list.md](docs/caster-list.md)
- **Endpoints:** read any list at `<list-url>.json` and an account's public lists at `/.well-known/caster-lists?curator=<fid>`.

## Stickers & public counts API

TabbyCats supports `farcaster-sticker-pack` v1 (`#sticker=v1`) and Quilcast sticker packs, and exposes a public, keyless usage counts API (`GET https://tabbycats.party/api/stickers/uses`). See [docs/stickers.md](docs/stickers.md).

## Develop & deploy

```sh
npm install
npm run dev     # http://localhost:5173
npm run build   # static site in dist/ (runs the layout test first)
npm test        # layout test: cast headers at phone widths, in Chrome (scripts/test-layout.mjs)
```

The layout test needs Google Chrome (or `CHROME_PATH`). A failure stops the build and saves a screenshot to `tests/layout/out/`.

Hosted on Cloudflare Workers (`worker/index.js`):

```sh
npm run build && npx wrangler deploy
```

## Links & license

Official accounts: [@tabbycats](https://farcaster.xyz/tabbycats) (Farcaster) and [TabbyCats](https://quilcast.com/u/4294967372) (Hypersnap).

MIT. The `@tabbycats` profile picture and built-in sticker pack use cat emoji from Google's [Noto Emoji](https://github.com/googlefonts/noto-emoji) (Apache 2.0).
