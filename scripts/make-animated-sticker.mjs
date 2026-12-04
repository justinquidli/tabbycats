// Make an animated TabbyCats sticker (GM!): frames rendered in Chrome in the same badge style as
// make-stickers.mjs, joined into a looping animated WebP. Needs sharp 0.34+ (for joining frames):
//   npx -y -p puppeteer-core -p sharp@0.34 node scripts/make-animated-sticker.mjs   (Noto SVGs in the working folder)
import puppeteer from 'puppeteer-core';
import sharp from 'sharp';
import fs from 'node:fs';
const clean = (f) => fs.readFileSync(f, 'utf8').replace(/<\?xml[^>]*>/, '').replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/i, '');
const cat = clean('emoji_u1f63a.svg');
const spark = clean('emoji_u2728.svg');
const N = 24;
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new' });
const p = await b.newPage();
await p.setViewport({ width: 512, height: 512, deviceScaleFactor: 1 });
const frames = [];
for (let i = 0; i < N; i++) {
  const ph = (i / N) * Math.PI * 2;
  const up = Math.max(0, Math.sin(ph));
  const y = -up * 26;
  const squash = up < 0.05 ? 1 - 0.05 * Math.abs(Math.sin(ph)) : 1;
  const tilt = Math.sin(ph) * 4;
  const wig = -5 + Math.sin(ph * 2) * 3;
  const s1 = 0.4 + 0.6 * Math.max(0, Math.sin(ph));
  const s2 = 0.4 + 0.6 * Math.max(0, Math.sin(ph + Math.PI));
  await p.setContent(`<!doctype html><html><head><style>
    html,body{margin:0;background:transparent}
    .wrap{position:relative;width:512px;height:512px}
    .badge{position:absolute;left:60px;top:26px;width:392px;height:392px;border-radius:50%;
      background:radial-gradient(circle at 50% 38%, #fff4e1 0%, #ffe7ba 48%, #ffc95e 100%);
      box-shadow:0 0 0 13px #fff, 0 10px 22px rgba(43,24,0,.28)}
    .cat{position:absolute;left:124px;top:96px;width:264px;height:264px;transform-origin:50% 100%;
      transform:translateY(${y}px) rotate(${tilt}deg) scale(${1 / squash},${squash})}
    .cat svg,.sp svg{width:100%;height:100%}
    .sp{position:absolute;width:64px;height:64px}
    .banner{position:absolute;left:50%;top:392px;transform:translateX(-50%) rotate(${wig}deg);background:#cc5500;color:#fff;
      font:900 60px/1 'Arial Black','Helvetica Neue',Arial,sans-serif;letter-spacing:.5px;white-space:nowrap;
      padding:12px 26px 10px;border-radius:12px;box-shadow:0 0 0 9px #fff, 0 8px 18px rgba(43,24,0,.3)}
  </style></head><body><div class="wrap"><div class="badge"></div>
    <div class="sp" style="left:112px;top:86px;opacity:${s1};transform:scale(${s1})">${spark}</div>
    <div class="sp" style="left:340px;top:120px;opacity:${s2};transform:scale(${s2 * 0.8})">${spark}</div>
    <div class="cat">${cat}</div><div class="banner">GM!</div></div></body></html>`);
  await new Promise((r) => setTimeout(r, 60));
  const png = await p.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: 512, height: 512 } });
  frames.push(await sharp(png).resize(200, 200).png().toBuffer());
}
await b.close();
await sharp(frames, { join: { animated: true } }).webp({ loop: 0, delay: Array(N).fill(50), quality: 82, effort: 6 }).toFile('gm.webp');
// a contact sheet of a few frames, to look at
const pick = [0, 3, 6, 9, 12, 18];
await sharp({ create: { width: 200 * pick.length, height: 200, channels: 4, background: '#ffe5b4' } }).composite(pick.map((f, k) => ({ input: frames[f], left: 200 * k, top: 0 }))).png().toFile('sheet.png');
const m = await sharp('gm.webp', { animated: true }).metadata();
console.log('gm.webp', fs.statSync('gm.webp').size, 'bytes', m.pages, 'frames', m.width + 'x' + m.pageHeight);
