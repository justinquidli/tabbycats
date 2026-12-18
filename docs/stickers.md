# Stickers & usage counts

## Sticker packs

TabbyCats supports the community [sticker pack draft](https://vibeshift.onchain.cooking/miniapps/vibeshift/stickers/INTEGRATION.md) (`farcaster-sticker-pack` v1 with the `#sticker=v1` marker) as well as Quilcast sticker packs (`quilcast.com/st/<pack>/<sticker>.webp` and `stickers.quilcast.com/<id>`).

- Stickers are standard image embeds, so any client displays them; marked ones render small and frameless in TabbyCats.
- TabbyCats ships with its own 13-sticker cat pack (`public/stickers/tabbycats/pack.json`, built from Noto Emoji, free for any app to use or mirror).
- Additional packs can be browsed from the public directory, added by URL, or shared via `https://tabbycats.party/?stickers=<pack link>`.

## Public sticker counts API

Every 2 minutes, the Worker scans new casts across Farcaster and Hypersnap and tallies sticker usage (`worker/stickeruse.js`). Only aggregate counts are stored: never who used a sticker or in which cast.

Any app can query these counts with no API key (cached 5 minutes):

```http
GET https://tabbycats.party/api/stickers/uses?pack=<pack link>
```

```json
{
  "pack": "…",
  "today": 4,
  "week": 21,
  "days": { "2026-12-03": 4 },
  "stickers": { "<sticker image link>": 7 },
  "apps": { "Quilcast": 9, "TabbyCats": 6 }
}
```

```http
GET https://tabbycats.party/api/stickers/uses
```

```json
{
  "packs": {
    "<pack link>": { "today": 4, "week": 21 }
  }
}
```

Use the pack URL exactly as published (its `.json` URL, or `https://quilcast.com/api/stickers/pack/<id>` for Quilcast packs).

### Counting rules

- **What counts:** an image embed with `#sticker=v1`, a Quilcast or TabbyCats sticker URL, or an image from a pack in the public directory.
- **Pack & maker attribution:** matched via `pack=` in the marker or by sticker image URL. Makers using their own stickers are excluded.
- **App attribution:** inferred from the cast's signing key (`TabbyCats`, `Quilcast`, other registered apps, or `Other`).
- **Deduplication & timezone:** days are UTC; a cast appearing on both networks is counted once.
