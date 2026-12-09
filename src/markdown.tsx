// Markdown in casts (formatVersion 1, which Farcaster Articles use): headings, bold/italic/strikethrough,
// inline code and code blocks, lists, quotes, dividers, simple tables, links and [$n] embed slots.
// Built only as React elements from plain text: no HTML from the cast ever reaches the page, and links
// are http(s) only. The caller says how to show plain text (links, #tags), @mentions and embeds.
import type { ReactNode } from 'react';

export interface MdRender {
  text: (s: string, key: string) => ReactNode; // plain text (links and tags inside it)
  mention: (i: number, key: string) => ReactNode; // the cast's i-th @mention
  embed: (n: number, key: string) => ReactNode; // [$n]: the part's n-th embed (1-based)
}

// Mentions sit in the text as <i> (put there by the caller from the byte offsets)
export const MENTION_MARK = (i: number) => `${i}`;

// The embeds a text places with [$n] (1-based), so the rest can be shown after it
export const placedEmbeds = (text: string) => new Set([...text.matchAll(/\[\$(\d{1,2})\]/g)].map((m) => Number(m[1])));

const INLINE: { re: RegExp; make: (m: RegExpExecArray, r: MdRender, k: string) => ReactNode }[] = [
  { re: /(\d+)/, make: (m, r, k) => r.mention(Number(m[1]), k) },
  { re: /\[\$(\d{1,2})\]/, make: (m, r, k) => r.embed(Number(m[1]), k) },
  { re: /`([^`\n]+)`/, make: (m, _r, k) => <code key={k}>{m[1]}</code> },
  { re: /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/, make: (m, r, k) => (
    <a key={k} href={m[2]} target="_blank" rel="noreferrer noopener">
      {inline(m[1], r, k)}
    </a>
  ) },
  { re: /\*\*(?=\S)([^\n]*?\S?)\*\*/, make: (m, r, k) => <strong key={k}>{inline(m[1], r, k)}</strong> },
  { re: /__(?=\S)([^\n]*?\S)__/, make: (m, r, k) => <strong key={k}>{inline(m[1], r, k)}</strong> },
  { re: /~~(?=\S)([^\n]*?\S)~~/, make: (m, r, k) => <s key={k}>{inline(m[1], r, k)}</s> },
  { re: /(?<![\p{L}\p{N}_*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\p{L}\p{N}_*])/u, make: (m, r, k) => <em key={k}>{inline(m[1], r, k)}</em> },
  { re: /(?<![\p{L}\p{N}_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])/u, make: (m, r, k) => <em key={k}>{inline(m[1], r, k)}</em> },
];

function inline(s: string, r: MdRender, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let rest = s;
  let n = 0;
  while (rest) {
    let best: { m: RegExpExecArray; make: (typeof INLINE)[number]['make'] } | null = null;
    for (const { re, make } of INLINE) {
      const m = re.exec(rest);
      if (m && m[0] && (!best || m.index < best.m.index)) best = { m, make };
    }
    if (!best) {
      out.push(r.text(rest, `${key}.${n++}`));
      break;
    }
    if (best.m.index) out.push(r.text(rest.slice(0, best.m.index), `${key}.${n++}`));
    out.push(best.make(best.m, r, `${key}.${n++}`));
    rest = rest.slice(best.m.index + best.m[0].length);
  }
  return out;
}

// One line's inline content; a line that ends in "\" is a hard break (the "\" itself isn't shown)
const line = (s: string, r: MdRender, key: string) => inline(s.replace(/\\$/, ''), r, key);
const withBreaks = (lines: string[], r: MdRender, key: string) =>
  lines.flatMap((l, i) => (i ? [<br key={`${key}b${i}`} />, ...line(l, r, `${key}l${i}`)] : line(l, r, `${key}l${i}`)));

const HR = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*+]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,4})[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;
const FENCE = /^\s*```/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEP = /^\s*\|(\s*:?-+:?\s*\|)+\s*$/;
const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

export function Markdown({ text, render, className = 'cast-text md' }: { text: string; render: MdRender; className?: string }) {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    // Lines of just "\" are spacers inside a paragraph: drop them at its ends
    while (para.length && /^\s*\\?\s*$/.test(para[0])) para.shift();
    while (para.length && /^\s*\\?\s*$/.test(para[para.length - 1])) para.pop();
    if (para.length) blocks.push(<p key={`p${i}`}>{withBreaks(para, render, `p${i}`)}</p>);
    para = [];
  };
  while (i < lines.length) {
    const l = lines[i];
    const k = `k${i}`;
    if (FENCE.test(l)) {
      flush();
      const code: string[] = [];
      i++;
      while (i < lines.length && !FENCE.test(lines[i])) code.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={k}>
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    if (HR.test(l)) {
      flush();
      blocks.push(<hr key={k} />);
      i++;
      continue;
    }
    const h = HEADING.exec(l);
    if (h) {
      flush();
      const Tag = h[1].length === 1 ? 'h3' : h[1].length === 2 ? 'h4' : 'h5';
      blocks.push(<Tag key={k}>{line(h[2], render, k)}</Tag>);
      i++;
      continue;
    }
    if (TABLE_ROW.test(l) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = cells(l);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i])) rows.push(cells(lines[i++]));
      blocks.push(
        <div className="md-table" key={k}>
          <table>
            <thead>
              <tr>{head.map((c, j) => <th key={j}>{line(c, render, `${k}h${j}`)}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>{head.map((_, j) => <td key={j}>{line(row[j] ?? '', render, `${k}r${ri}c${j}`)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (QUOTE.test(l)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) q.push(QUOTE.exec(lines[i++])![1]);
      blocks.push(<blockquote key={k}>{withBreaks(q, render, k)}</blockquote>);
      continue;
    }
    if (BULLET.test(l) || NUMBERED.test(l)) {
      flush();
      const numbered = !BULLET.test(l);
      const re = numbered ? NUMBERED : BULLET;
      const start = numbered ? Number(NUMBERED.exec(l)![1]) : 1;
      const items: string[] = [];
      while (i < lines.length && re.test(lines[i])) {
        const m = re.exec(lines[i++])!;
        items.push(numbered ? m[2] : m[1]);
      }
      const List = numbered ? 'ol' : 'ul';
      blocks.push(
        <List key={k} {...(numbered && start !== 1 ? { start } : {})}>
          {items.map((it, j) => <li key={j}>{line(it, render, `${k}i${j}`)}</li>)}
        </List>,
      );
      continue;
    }
    if (!l.trim()) {
      flush();
      i++;
      continue;
    }
    // Each line is its own paragraph (articles separate paragraphs with a single line break); a line
    // ending in "\" continues the same paragraph on a new line
    if (para.length && !/\\\s*$/.test(para[para.length - 1])) flush();
    para.push(l);
    i++;
  }
  flush();
  return <div className={className}>{blocks}</div>;
}

// The first line as a plain title: "## **Hello**" -> "Hello"
export const plainTitle = (s: string) =>
  s
    .replace(/^#{1,6}\s+/, '')
    .replace(/\*\*|__|~~|`/g, '')
    .replace(/(^|\s)[*_](\S)/g, '$1$2')
    .replace(/(\S)[*_](\s|$)/g, '$1$2')
    .replace(/\d+/g, '')
    .trim();

// The start of an article as plain text, for its folded card: markdown marks, embed slots and a
// heading that only repeats the title are left out
export function excerpt(body: string, title: string, max = 400) {
  const out: string[] = [];
  const heads: boolean[] = [];
  let n = 0;
  for (const raw of body.split('\n')) {
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(raw) || /^\s*```/.test(raw) || /^\s*\|/.test(raw)) continue;
    const l = plainTitle(raw.replace(/^\s*(?:[-*+]|\d{1,4}[.)]|>)\s+/, '').replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1').replace(/\[\$\d{1,2}\]/g, '').replace(/\\$/, ''));
    if (!l || (!out.length && l === title)) continue;
    out.push(l);
    heads.push(/^\s*#{1,6}\s/.test(raw));
    n += l.length;
    if (n >= max) break;
  }
  // A heading and the text after it read as separate pieces: "The Basics · Title and cover image…"
  return out.reduce((acc, l, i) => (i ? acc + (heads[i] || heads[i - 1] ? ' · ' : ' ') + l : l), '');
}
