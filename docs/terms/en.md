# What happens to your stuff

*Last updated 27 December 2026*

TabbyCats is an app for reading and writing on Farcaster and Hypersnap. It doesn't own those networks, and it doesn't host your casts, photos or videos. This page says plainly where everything goes.

## The short version

- **Casts are public and permanent.** Anyone can read them, in any app. Deleting one asks the network to remove it, but copies may already exist elsewhere.
- **Photos and videos go to free public hosts that TabbyCats doesn't run.** They're uploaded the moment you add them, even if you never send the cast, and TabbyCats can't delete them.
- **Location and camera details are removed from photos and from MP4 and MOV videos before upload.**
- **Your posting keys and recovery phrase stay on your device.** TabbyCats never sees them and can't post as you.
- **TabbyCats keeps little, and mostly what's already public:** which accounts signed in and when, and which accounts cast from TabbyCats. No IP addresses, no browsing history, no ads, nothing sold.

## Your casts

When you cast, your browser signs it with your key and sends it to Farcaster, Hypersnap or both. The composer tells you which ("Casting to … as @you"). Farcaster casts pass through the TabbyCats server on their way to the network. They can be read there, just as anyone can read them a moment later, but they can't be changed: any change would break the signature.

Farcaster and Hypersnap are separate networks with their own rules. A cast can be on one and not the other.

**Deleting:** deleting a cast sends a removal message to the network. Apps and nodes that follow the network should drop it, but there's no guarantee that every copy everywhere is gone.

## Photos and videos

- **Where they go.** Each file goes to the first of these free public hosts that accepts it: blossom.primal.net or blossom.band. Each upload uses a one-time key that isn't linked to your account.
- **Who can see them.** Anyone who has the link can see the file. That includes files you added and then removed before casting, because the upload has already happened.
- **They can't be deleted by TabbyCats.** TabbyCats doesn't run these hosts, and their own terms and policies apply. To ask for something to be taken down, contact the host directly.
- **What's stripped first.**
  - Photos are redrawn before upload. That removes location, camera model and other hidden details, and resizes them to at most 2048 pixels.
  - MP4 and MOV videos have their location, device and recording-time details removed.
  - GIFs and WebM videos are uploaded as they are.
- **Size limits.** Up to 4 photos or videos per cast. Videos can be up to 100 MB, GIFs up to 10 MB.

GIFs from the GIF picker are Tenor GIFs. GIF searches go through the TabbyCats server to a free copy of Tenor's search run by someone else (tenor.bhopp.ing), so neither Tenor nor that service sees you.

## Your keys and recovery phrase

Signing in creates a posting key inside your browser. It's stored so that it can't be exported, even by TabbyCats, and it's never sent anywhere. Signing out deletes it from your device.

If you sign in to Hypersnap with a connected wallet (browser wallet or WalletConnect), your wallet signs an approval for the new posting key; TabbyCats never sees your wallet's private keys. If you sign in with your recovery phrase instead, the phrase is used only inside your browser to approve the new key and is never sent anywhere or stored. In either case, only the new key's public half goes to the TabbyCats server, so TabbyCats can vouch for it as the app that asked.

Hypersnap keys made by TabbyCats expire after 90 days. Farcaster keys last until you remove them, which you can do in the Farcaster app under Settings → Connected apps.

## What the TabbyCats server does

TabbyCats runs on Cloudflare. Its server handles these things:

- **Passing on Farcaster casts**, as described above.
- **Link previews.** The server reads the page, so that site sees the TabbyCats server and not you. X (Twitter) links are fetched through FxTwitter's public API (api.fxtwitter.com), and YouTube links through YouTube's oEmbed service. The preview's picture then loads straight from the site, like any picture in a cast.
- **Translations, when you tap Translate.** In browsers without a built-in translator, the cast's text is sent to Cloudflare's AI service and the translated text is cached at Cloudflare's edge for 7 days.
- **Finding cat photos.** Public pictures in casts are checked by an AI model. Matching cat casts are kept for up to 24 hours (latest 300 max) for the cat feeds.
- **The TabbyCats paw.** Accounts that cast from TabbyCats in the last 7 days get a small paw beside their name, shown only in TabbyCats. You can hide yours.
- **Weekly rewards.** Every Monday, accounts that used TabbyCats on all 7 days of the past week get a small USDC reward (up to 50 accounts a week, most active first). This is worked out from public network activity, not from tracking you in the app.
- **Push notifications (optional).** If you turn on push alerts in Settings or Notifications, the server scans public network events every 2 minutes for replies, quotes and mentions (plus likes, recasts and follows if you opt in), and pushes treats right away. Each alert is encrypted and sent through your browser's push service (Apple, Google or Mozilla).
- **GIF search**, as described above.
- **Treats (tips)**, if you set them up. Treats go through Quidli Connect using your own Connect key, which is passed along with each treat and never stored. Treats are sent from your own Connect wallet. TabbyCats never holds your money.

## What's stored

| What | Why | How long |
|---|---|---|
| Farcaster sign-ins: account number and first sign-in date | Counting accounts | Until you ask for it to be deleted |
| Hypersnap sign-ins: account number, first and last sign-in dates, number of sign-ins, public posting keys | Counting accounts (Hypersnap sign-ins aren't public otherwise) | Until you ask for it to be deleted |
| The date of your latest cast from TabbyCats | The paw | Until you ask for it to be deleted |
| Your choice to hide the paw | So it stays hidden | Until you show it again |
| Weekly reward records: which accounts qualified and were paid | Paying once per week | About 13 months |
| Treats and rewards you received | Your Notifications | 30 days |
| The wallet a Hypersnap-only account chose for receiving treats | So treats reach you | Until you ask for it to be deleted |
| Shared tabs and lists, and who made each list | So the link works | No set limit. They're public. |
| Push alert subscriptions (account numbers, browser push endpoint, encryption keys, reaction alert choice, muted account numbers) | Sending push alerts when you opt in | Until you turn alerts off or the browser expires the endpoint (up to 500 devices) |
| Recently pushed notification IDs | Avoiding duplicate push alerts | Up to 30 minutes |
| Recent cat casts (account number, cast ID, timestamp) | Cat feeds | Up to 24 hours (latest 300 max) |
| "Your tabs on another device" link | Moving your setup | Up to 1 hour, deleted once opened |
| Anonymous counts of sign-in steps, shares and cross-app list reads | Seeing where people get stuck and list reach | Not linked to any account |
| Daily totals (sticker use, treats sent and their value, translations) and sticker pack maker IDs | Limits, stats and pack-maker notifications | Sticker counts 9 days, translation counts about 1 day, treats about 13 months; pack metadata until removed |
| Error logs | Fixing bugs | 3 days (kept by Cloudflare) |

IP addresses aren't stored. To count each visitor adding a shared tab only once a day, a scrambled code made from the IP address is kept for about a day; it can't be turned back into the address. Cloudflare also briefly sees IP addresses to stop abuse. Your settings, tabs and muted words stay in your browser.

## What your browser loads directly

Pictures, videos, direct audio files and embeds in casts load straight from wherever they're hosted, such as image hosts or YouTube's no-cookie player. Players from YouTube, SoundCloud, Spotify, Apple Music and Vimeo load only when you press play; from then on, that service sees your visit as it would on any site that embeds its player. Your browser also talks directly to the network nodes, to WalletConnect relays when you sign in to Hypersnap with a wallet app, and to DexScreener (api.dexscreener.com) as a fallback for token prices when sending treats. Those sites can see your IP address, as they would in any app.

## Your choices

- Sign out to delete your keys from your device.
- Turn off push alerts in Settings or Notifications to delete your device's push subscription.
- Hide your TabbyCats paw.
- Ask for your records to be deleted: meow@tabbycats.party.
- Don't add a photo or video unless you're happy for it to be public for good.

---

# Terms

*Last updated 27 December 2026. In these terms, "TabbyCats" means both the app and the people who run it.*

## The short version

TabbyCats is free, offered as it is, without promises. What you cast is yours, and you're responsible for it. Don't use TabbyCats to break the law or hurt people. TabbyCats isn't responsible for the networks, the hosts, or other people's casts.

## 1. What TabbyCats is

TabbyCats is a free app for reading and writing on Farcaster and Hypersnap. It doesn't run those networks, the media hosts, Tenor, Quidli Connect or any other service it connects to. Each of those has its own terms, and they apply when you use them through TabbyCats.

## 2. Who can use it

You must meet the age rules of Farcaster or Hypersnap, whichever you use, and of the place where you live.

## 3. Your account and keys

Your account belongs to you, on the network, not to TabbyCats. You're responsible for your device, your wallet and your recovery phrase. If you sign in to Hypersnap with your recovery phrase, it's used only inside your browser and is never sent or stored. TabbyCats will never ask for it any other way: not in a message, a form or a cast. Anyone who does isn't TabbyCats.

## 4. Your content

- **It's yours.** You keep every right to what you cast and upload.
- **TabbyCats gets only what's needed to run the app.** That's permission to display, send and process your content so the app works, for example sending it to the network, showing previews or translating it when asked.
- **It's public.** Casts and uploaded media are public and may be permanent. Don't post anything you don't want public forever.
- **You're responsible for it.** Only post what you have the right to post.

## 5. Don't

- Post anything illegal, including content that sexually exploits children, infringes someone's rights, or threatens or harasses people.
- Use TabbyCats to spam, scrape at scale, attack, overload or get around its limits.
- Pretend to be TabbyCats or someone else in a way that misleads people.

TabbyCats may block anyone who does these things from its own features, such as shared lists, treats or its server. It can't remove anything from Farcaster or Hypersnap. Only those networks can.

## 6. Other people's content

Casts, links, pictures and sticker packs come from other people. TabbyCats doesn't check them in advance and isn't responsible for them. To report something, contact the network or host it's on. For anything TabbyCats itself shows or stores, such as shared lists or cat feeds, write to meow@tabbycats.party.

## 7. Treats and money

Treats are sent through Quidli Connect from your own wallet. Payments on a blockchain can't be undone. Check before you send. Prices and amounts shown are estimates. Nothing in TabbyCats is financial advice.

## 8. Changes and availability

TabbyCats may change, break, pause or stop at any time, with or without notice. If these terms change in a way that matters, the app will say so. If you keep using TabbyCats after that, you accept the new terms.

## 9. No warranty

TabbyCats is provided "as is" and "as available", with no promise that it will work, be accurate, stay secure or be available. This includes whether casts reach a network, whether translations are correct, and whether media stays online.

## 10. Limits on liability

As far as the law allows, TabbyCats isn't liable for:
- indirect or consequential losses,
- lost data, content, funds or profits, or
- anything caused by the networks, hosts or other third-party services.

**Nothing in these terms limits any right you have, or any liability TabbyCats has, that the law doesn't allow to be limited.**

## 11. If you misuse TabbyCats

If someone makes a claim against TabbyCats because of content you posted or because you broke these terms, you agree to cover TabbyCats' reasonable costs of that claim.

## 12. Contact

Questions, reports and deletion requests: meow@tabbycats.party.
