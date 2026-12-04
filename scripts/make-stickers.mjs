// Make TabbyCats stickers: a cream badge with a Google Noto cat emoji and an orange banner, rendered
// at 512px in Chrome. Resize to 200x200 afterwards (that's what apps show) and add to pack.json with
// its sha256. Noto artwork: https://github.com/googlefonts/noto-emoji/tree/main/2D/svg (Apache 2.0).
//   npx -y -p puppeteer-core node scripts/make-stickers.mjs '[{"out":"hiss.png","svg":"emoji_u1f63e.svg","text":"HISS!","tone":"anger"}]'
// Optional per sticker: "banner" (its colour, e.g. "#bc002d") and "edge" (a second ring round the banner)

import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const jobs = JSON.parse(process.argv[2]);
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: 'new' });
const p = await b.newPage();
await p.setViewport({ width: 512, height: 512, deviceScaleFactor: 1 });
for (const { out, svg, text, tone, banner = '#cc5500', edge } of jobs) {
  // Drop the XML header and any DOCTYPE (with its [ ... ] part), which would otherwise show as stray text
  const art = fs.readFileSync(svg, 'utf8').replace(/<\?xml[^>]*>/, '').replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/i, '');
  // anger: a warmer, redder badge; default: the original cream
  const bg = tone === 'anger' ? 'radial-gradient(circle at 50% 38%, #fff0e6 0%, #ffd6c2 48%, #ff9f7a 100%)' : 'radial-gradient(circle at 50% 38%, #fff4e1 0%, #ffe7ba 48%, #ffc95e 100%)';
  const size = text.length > 12 ? 40 : text.length > 9 ? 46 : text.length > 6 ? 52 : 60;
  await p.setContent(`<!doctype html><html><head><style>
    html,body{margin:0;background:transparent}
    .wrap{position:relative;width:512px;height:512px}
    .badge{position:absolute;left:60px;top:26px;width:392px;height:392px;border-radius:50%;background:${bg};
      box-shadow:0 0 0 13px #fff, 0 10px 22px rgba(43,24,0,.28);overflow:hidden}
    .cat{position:absolute;left:124px;top:88px;width:264px;height:264px}
    .cat svg{width:100%;height:100%}
    .banner{position:absolute;left:50%;top:392px;transform:translateX(-50%) rotate(-5deg);background:${banner};color:#fff;
      font:900 ${size}px/1 'Arial Black','Helvetica Neue',Arial,sans-serif;letter-spacing:.5px;white-space:nowrap;
      font-family:'Arial Black','Hiragino Sans','Apple SD Gothic Neo','Helvetica Neue',Arial,sans-serif;
      padding:12px 26px 10px;border-radius:12px;box-shadow:0 0 0 9px #fff${edge ? `, 0 0 0 17px ${edge}` : ''}, 0 8px 18px rgba(43,24,0,.3)}
  </style></head><body><div class="wrap"><div class="badge"></div><div class="cat">${art}</div><div class="banner">${text}</div></div></body></html>`);
  await new Promise((r) => setTimeout(r, 150));
  await p.screenshot({ path: out, omitBackground: true, clip: { x: 0, y: 0, width: 512, height: 512 } });
  console.log('made', out);
}
await b.close();
