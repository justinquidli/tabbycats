// Builds public/terms.html (tabbycats.party/terms) from docs/terms/{en,ja,ko}.md.
// Edit the Markdown, then run: node scripts/make-terms.mjs
// The page shows the language TabbyCats is set to (public/terms.js), with a switch, and goes dark with
// the app's black cat. Keep all three languages saying the same thing: they are one page.
import { readFileSync, writeFileSync } from 'node:fs';

const LANGS = [
  { code: 'en', name: 'English', title: 'Privacy and terms · TabbyCats', back: '← Back to TabbyCats' },
  { code: 'ja', name: '日本語', title: 'プライバシーと利用規約 · TabbyCats', back: '← TabbyCats に戻る' },
  { code: 'ko', name: '한국어', title: '개인정보와 이용약관 · TabbyCats', back: '← TabbyCats로 돌아가기' },
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const inline = (s) =>
  esc(s)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1<em>$2</em>')
    .replace(/\b([a-z0-9._-]+@tabbycats\.party)\b/g, '<a href="mailto:$1">$1</a>');

function toHtml(md, code) {
  const out = [];
  const lines = md.split('\n');
  let h1 = 0;
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith('# ')) {
      const id = `${h1++ === 0 ? 'privacy' : 'terms'}-${code}`;
      out.push(`<h1 id="${id}">${inline(line.slice(2))}</h1>`);
      i++;
    } else if (line.startsWith('## ')) {
      out.push(`<h2>${inline(line.slice(3))}</h2>`);
      i++;
    } else if (line.trim() === '---') {
      out.push('<hr>');
      i++;
    } else if (line.startsWith('|')) {
      const rows = [];
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++]);
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(rows[0]);
      const body = rows.slice(2).map(cells);
      out.push(
        '<table><thead><tr>' + head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>' +
          body.map((r) => '<tr>' + r.map((c, j) => `<td data-label="${esc(head[j])}">${inline(c)}</td>`).join('') + '</tr>').join('') +
          '</tbody></table>',
      );
    } else if (/^- /.test(line)) {
      // a list, with one level of nesting ("  - ")
      let html = '<ul>';
      let open = false;
      while (i < lines.length && /^( {2})?- /.test(lines[i])) {
        const l = lines[i++];
        if (l.startsWith('  - ')) {
          if (!open) { html = html.replace(/<\/li>$/, '') + '<ul>'; open = true; }
          html += `<li>${inline(l.slice(4))}</li>`;
        } else {
          if (open) { html += '</ul></li>'; open = false; }
          html += `<li>${inline(l.slice(2))}</li>`;
        }
      }
      if (open) html += '</ul></li>';
      out.push(html + '</ul>');
    } else {
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#|\||- |---)/.test(lines[i])) para.push(lines[i++]);
      const text = para.join(' ');
      out.push(/^\*[^*].*\*$/.test(text) ? `<p class="updated">${inline(text.slice(1, -1))}</p>` : `<p>${inline(text)}</p>`);
    }
  }
  return out.join('\n');
}

const articles = LANGS.map(({ code, back }) => {
  const md = readFileSync(new URL(`../docs/terms/${code}.md`, import.meta.url), 'utf8');
  const html = toHtml(md, code);
  const [privacy, terms] = [...md.matchAll(/^# (.+)$/gm)].map((m) => m[1]);
  return `<article lang="${code}"${code === 'en' ? '' : ' hidden'}>
<nav class="top"><a href="/">${esc(back)}</a><span class="langs">${LANGS.map((l) => `<a href="?lang=${l.code}" data-lang="${l.code}"${l.code === code ? ' aria-current="true"' : ''}>${l.name}</a>`).join('')}</span></nav>
<nav class="toc"><a href="#privacy-${code}">${esc(privacy)}</a><a href="#terms-${code}">${esc(terms)}</a></nav>
${html}
</article>`;
}).join('\n');

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${LANGS[0].title}</title>
<meta name="description" content="What happens to your casts, photos and videos in TabbyCats, and the terms for using it.">
<link rel="icon" href="/favicon.png">
<script src="/terms.js"></script>
<style>
  :root { --bg: #ffc000; --card: #fff8ea; --ink: #2b1700; --soft: #8b4000; --accent: #cc5500; --line: rgba(139, 64, 0, 0.18); --head: #ffe5b4; color-scheme: light; }
  html.black-cat { --bg: #120e0b; --card: #2c221c; --ink: #f7ebdc; --soft: #d9aa80; --accent: #ff8a3d; --line: rgba(255, 214, 170, 0.14); --head: #221a15; color-scheme: dark; }
  html, body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", "Apple SD Gothic Neo", sans-serif; }
  main { max-width: 760px; margin: 0 auto; padding: 24px 16px 64px; }
  article { background: var(--card); border-radius: 20px; padding: 20px 28px 32px; }
  [hidden] { display: none !important; }
  a { color: var(--accent); }
  nav.top { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; font-size: 14px; font-weight: 600; }
  nav.top a { text-decoration: none; }
  .langs { display: flex; gap: 4px; }
  .langs a { padding: 3px 10px; border-radius: 999px; }
  .langs a[aria-current] { background: var(--accent); color: var(--card); }
  nav.toc { display: flex; gap: 16px; flex-wrap: wrap; margin: 16px 0 0; padding: 10px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: 14px; font-weight: 600; }
  h1 { font-size: 26px; line-height: 1.25; margin: 28px 0 4px; scroll-margin-top: 16px; }
  h2 { font-size: 18px; margin: 28px 0 6px; }
  p, li { margin: 6px 0; }
  ul { padding-left: 22px; }
  .updated { color: var(--soft); font-size: 13px; margin: 0 0 8px; }
  hr { border: 0; border-top: 2px dashed var(--line); margin: 40px 0 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; margin: 10px 0; }
  th, td { text-align: left; vertical-align: top; padding: 8px 10px; border-bottom: 1px solid var(--line); }
  th { background: var(--head); }
  @media (max-width: 600px) {
    main { padding: 12px 8px 48px; }
    article { padding: 16px 16px 24px; border-radius: 16px; }
    h1 { font-size: 22px; }
    thead { display: none; }
    table, tbody, tr, td { display: block; }
    tr { border-bottom: 1px solid var(--line); padding: 8px 0; }
    td { border: 0; padding: 2px 0; }
    td::before { content: attr(data-label) ": "; color: var(--soft); font-weight: 600; }
    td:first-child { font-weight: 600; }
    td:first-child::before { content: none; }
  }
</style>
</head>
<body>
<main>
${articles}
</main>
</body>
</html>
`;
writeFileSync(new URL('../public/terms.html', import.meta.url), page);
console.log('wrote public/terms.html');
