// ---- Link-preview pictures: tabbycats.party/og/<kind>/<id>.png ----
// Some apps (the Farcaster app among them) ignore the "small thumbnail" card type and stretch any
// preview picture across the full card, so a 72px emoji or a small avatar came out as a blurry blow-up.
// Every preview picture is now a full-size card: the list's emoji, or the channel's picture or the
// account's avatar, on a cream tile in the middle of the TabbyCats yellow. Drawn once per picture, then
// kept a week in Cloudflare's cache (not KV).
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import wasm from '@resvg/resvg-wasm/index_bg.wasm';

const W = 800;
const H = 419; // 1.91:1, the shape every app crops to
const TILE = 250;
const MAX_PICTURE = 1_500_000; // bytes; a bigger avatar gets the plain card instead of a slow draw

let ready;
const init = () => (ready ??= initWasm(wasm));

export const emojiName = (e) => {
  const cps = [...String(e ?? '')].map((ch) => ch.codePointAt(0).toString(16));
  if (!cps.length || cps.length > 8) return '';
  const name = (cps.includes('200d') ? cps : cps.filter((c) => c !== 'fe0f')).join('-');
  return /^[0-9a-f-]+$/.test(name) ? name : '';
};

const frame = (inner) =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
  `<rect width="${W}" height="${H}" fill="#FFC000"/>` +
  `<rect x="${(W - TILE) / 2}" y="${(H - TILE) / 2}" width="${TILE}" height="${TILE}" rx="56" fill="#FFF6E5"/>` +
  inner +
  `</svg>`;

async function emojiSvg(name) {
  const r = await fetch(`https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/${name}.svg`, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return '';
  const src = await r.text();
  const view = src.match(/viewBox="([^"]+)"/)?.[1] ?? '0 0 36 36';
  const body = src.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  const s = 160;
  return `<svg x="${(W - s) / 2}" y="${(H - s) / 2}" width="${s}" height="${s}" viewBox="${view}">${body}</svg>`;
}

async function pictureSvg(url) {
  if (!/^https:\/\//.test(url ?? '')) return '';
  const r = await fetch(url, { signal: AbortSignal.timeout(4000), headers: { accept: 'image/png,image/jpeg,image/gif' } }); // the drawer can't read WebP; hosts that convert send one of these
  const type = (r.headers.get('content-type') ?? '').split(';')[0].trim();
  if (!r.ok || !/^image\/(png|jpeg|gif)$/.test(type) || Number(r.headers.get('content-length') ?? 0) > MAX_PICTURE) return '';
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (bytes.length > MAX_PICTURE) return '';
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const s = 200;
  const x = (W - s) / 2;
  const y = (H - s) / 2;
  return `<clipPath id="c"><rect x="${x}" y="${y}" width="${s}" height="${s}" rx="40"/></clipPath>` +
    `<image x="${x}" y="${y}" width="${s}" height="${s}" preserveAspectRatio="xMidYMid slice" clip-path="url(#c)" xlink:href="data:${type};base64,${btoa(bin)}"/>`;
}

// kind 'emoji' takes an emoji name (emojiName); 'picture' takes an https image URL
export async function ogPng(request, ctx, kind, value) {
  const key = new Request(new URL(request.url).origin + `/og-cache/v2/${kind}/${encodeURIComponent(value)}`);
  const hit = await caches.default.match(key);
  if (hit) return hit;
  let inner = '';
  try {
    inner = kind === 'emoji' ? await emojiSvg(value) : await pictureSvg(value);
  } catch (e) {
    console.log('og picture failed', kind, String(e)); // the plain card
  }
  let png;
  try {
    await init();
    png = new Resvg(frame(inner), { fitTo: { mode: 'original' } }).render().asPng();
  } catch (e) {
    console.log('og draw failed', kind, String(e));
    if (!inner) return Response.redirect(new URL('/icon-512.png', request.url).href, 302);
    png = new Resvg(frame(''), { fitTo: { mode: 'original' } }).render().asPng();
  }
  // a card whose picture failed to load is kept an hour, so it's tried again soon
  const res = new Response(png, { headers: { 'content-type': 'image/png', 'cache-control': `public, max-age=${inner ? 604800 : 3600}` } });
  ctx.waitUntil(caches.default.put(key, res.clone()));
  return res;
}
