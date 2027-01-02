// Cast header layout test. Runs as part of `npm run build`, so it runs before every deploy.
//
// The "name · badge · @handle · time" line broke on phones several times: each fix went into one
// copy of the header and the other copies (quoted casts, replies, treats) kept the bug. Two checks:
//   1. Source: headers are only drawn by AuthorName (src/CastCard.tsx), never by hand.
//   2. Layout: the real components in real Chrome at phone widths, with long/CJK/emoji names. Every
//      header is one line, the badge and time are never cut, and the handle is never a lone "@".
// On failure, a screenshot is saved to tests/layout/out/.
import { readFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const problems = [];

// ---- 1. Source check ------------------------------------------------------------------------------
const files = readdirSync(join(root, 'src'), { recursive: true })
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => ({ f: `src/${f}`, s: readFileSync(join(root, 'src', f), 'utf8') }));
let whoNames = 0;
for (const { f, s } of files) {
  whoNames += s.split('className="who-name"').length - 1;
  for (const m of s.matchAll(/<header className="([^"]*cast-head[^"]*)"[\s\S]*?<\/header>/g)) {
    const line = s.slice(0, m.index).split('\n').length;
    if (/<ProfileHover|<TabbyBadge|className="who-name"/.test(m[0]))
      problems.push(`${f}:${line}: a cast header draws the author by hand. Use <AuthorName> (src/CastCard.tsx) so it gets the one-line rules.`);
  }
  for (const m of s.matchAll(/className="([^"]*)"/g)) {
    const c = m[1].split(/\s+/);
    if (c.includes('thread-head') && !c.includes('cast-head'))
      problems.push(`${f}:${s.slice(0, m.index).split('\n').length}: "thread-head" without "cast-head": it would miss the one-line header rules.`);
  }
}
if (whoNames !== 1) problems.push(`className="who-name" appears ${whoNames} times in src; it belongs only in AuthorName.`);

// ---- 2. Layout check ------------------------------------------------------------------------------
const chrome = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const { createServer } = await import('vite');
const { chromium } = await import('playwright-core');

const server = await createServer({ root, logLevel: 'error', server: { port: 0, strictPort: false } });
await server.listen();
const base = server.resolvedUrls.local[0];
let browser;
try {
  browser = await chromium.launch({ executablePath: chrome });
} catch (e) {
  await server.close();
  console.error(`\nLayout test: couldn't start Chrome at ${chrome} (set CHROME_PATH).\n${e.message}`);
  process.exit(1);
}
try {
  // A phone: touch, no hover, 2.6× screen (like the bug report's Android)
  const page = await browser.newPage({ viewport: { width: 430, height: 900 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true });
  await page.route('**/*', (r) => {
    const u = new URL(r.request().url());
    if (u.pathname === '/api/badges') return r.fulfill({ json: { fids: [1, 2, 3, 4, 5] } });
    if (u.origin !== new URL(base).origin || u.pathname.startsWith('/api/')) return r.abort(); // no real network
    return r.continue();
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(new URL('tests/layout/headers.html', base).href);
  await page.waitForSelector('.quote-cast .thread-head');
  await page.waitForSelector('.tabby-badge'); // badges arrived
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300); // FitHandle's ResizeObserver
  if (errors.length) problems.push(`Page errors: ${errors.join(' | ')}`);
  // The test only means something if each tab really is as narrow as it says
  const wide = await page.evaluate(() =>
    [...document.querySelectorAll('[data-width]')].flatMap((s) =>
      [...s.querySelectorAll('.cast')].filter((c) => c.getBoundingClientRect().width > +s.dataset.width + 0.5).map(() => s.dataset.width),
    ),
  );
  if (wide.length) problems.push(`Test page broken: casts wider than their ${[...new Set(wide)].join('/')}px tab, so narrow widths weren't tested`);

  const found = await page.evaluate(() => {
    const out = [];
    const heads = [...new Set(document.querySelectorAll('.cast-head, .thread-head'))]; // every header, however it's marked up
    for (const h of heads) {
      const width = h.closest('[data-width]').dataset.width;
      const kind = h.classList.contains('thread-head') ? 'quoted cast' : 'cast';
      const display = h.querySelector('.display, b');
      const name = display?.textContent ?? '?';
      const where = `${kind} header, "${name}", ${width}px tab`;
      const fs = parseFloat(getComputedStyle(h).fontSize);
      const hr = h.getBoundingClientRect();
      const lines = (el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return new Set([...r.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size;
      };
      const shown = (el) => el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
      const inside = (el) => {
        const r = el.getBoundingClientRect();
        return r.left >= hr.left - 0.5 && r.right <= hr.right + 0.5 && r.top >= hr.top - 1 && r.bottom <= hr.bottom + 1;
      };
      if (hr.height > fs * 2) out.push(`${where}: header is ${Math.round(hr.height)}px tall, more than one line`);
      if (lines(display) > 1) out.push(`${where}: the name wraps onto ${lines(display)} lines`);
      if (display.getBoundingClientRect().width < Math.min(18, display.scrollWidth - 1)) out.push(`${where}: the name is squeezed to nothing`);
      const handle = h.querySelector('.handle');
      if (shown(handle)) {
        if (lines(handle) > 1) out.push(`${where}: the @handle wraps`);
        const w = handle.getBoundingClientRect().width;
        if (w < Math.min(28, handle.scrollWidth - 1)) out.push(`${where}: the @handle is a ${Math.round(w)}px sliver (a lone "@")`);
        if (!inside(handle)) out.push(`${where}: the @handle spills out of the header`);
      }
      const badge = h.querySelector('.tabby-badge');
      if (badge) {
        const b = badge.getBoundingClientRect();
        if (b.width < fs * 0.9) out.push(`${where}: the badge is cut (${Math.round(b.width)}px wide)`);
        if (!inside(badge)) out.push(`${where}: the badge is outside the header line`);
        const hover = badge.closest('.profile-hover').getBoundingClientRect();
        if (b.right > hover.right + 0.5) out.push(`${where}: the badge is clipped`);
      }
      for (const sel of ['.dot', 'time']) {
        const el = h.querySelector(sel);
        if (!shown(el) || !inside(el)) out.push(`${where}: the ${sel === 'time' ? 'time' : 'dot'} is cut off or missing`);
        else if (lines(el) > 1) out.push(`${where}: the ${sel} wraps`);
      }
    }
    if (!document.querySelector('.quote-cast .thread-head')) out.push('no quoted-cast header was drawn');

    // Every cast action bar (.cast-write): all reaction buttons stay on ONE single line and inside the card
    const bars = [...document.querySelectorAll('.cast-write')];
    for (const bar of bars) {
      const width = bar.closest('[data-width]').dataset.width;
      const row = bar.querySelector('.cast-write-row') ?? bar;
      const br = row.getBoundingClientRect();
      const buttons = [...row.querySelectorAll(':scope > button, :scope > span > button')];
      if (!buttons.length) {
        out.push(`cast-write (${width}px tab): no reaction buttons found`);
        continue;
      }
      const rowMid = buttons[0].getBoundingClientRect().top + buttons[0].getBoundingClientRect().height / 2;
      for (const btn of buttons) {
        const r = btn.getBoundingClientRect();
        const fs = parseFloat(getComputedStyle(btn).fontSize);
        const label = btn.textContent?.trim() || btn.getAttribute('aria-label') || '?';
        const where = `cast-write button "${label}", ${width}px tab`;
        if (r.height > fs * 2.4) out.push(`${where}: wrapped onto multiple lines (${Math.round(r.height)}px tall)`);
        if (Math.abs(r.top + r.height / 2 - rowMid) > 6) out.push(`${where}: sits on a second row`);
        if (r.right > br.right + 1) out.push(`${where}: overflows action bar right edge by ${Math.round(r.right - br.right)}px`);
      }
    }
    return { out, count: heads.length, bars: bars.length };
  });
  problems.push(...found.out);
  // Also verify dropdown menus inside .cast-write still open visibly (not clipped by container containment)
  const menuOk = await page.evaluate(() => {
    const more = document.querySelector('[data-width="360"] .cast-write .more-wrap > button');
    if (!more) return 'missing more button';
    more.click();
    return null;
  });
  if (menuOk) problems.push(menuOk);
  else {
    await page.waitForTimeout(50);
    const menuRect = await page.evaluate(() => {
      const m = document.querySelector('[data-width="360"] .cast-write .more-menu');
      return m ? m.getBoundingClientRect().height : 0;
    });
    if (menuRect < 40) problems.push(`cast-write dropdown menu did not open visibly (height=${menuRect})`);
  }
  if (problems.length) {
    mkdirSync(join(root, 'tests/layout/out'), { recursive: true });
    await page.screenshot({ path: join(root, 'tests/layout/out/headers.png'), fullPage: true });
  } else console.log(`Layout test: ${found.count} cast headers and ${found.bars} reaction bars checked at phone widths, all on one line.`);
} finally {
  await browser.close();
  await server.close();
}

if (problems.length) {
  console.error(`\nLayout test FAILED (${problems.length}):\n  ${problems.join('\n  ')}\n\nScreenshot: tests/layout/out/headers.png\n`);
  process.exit(1);
}
