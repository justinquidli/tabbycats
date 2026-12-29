// Per-column "new since last visit" watermarks.
// Each tracked column remembers the newest item timestamp it showed on this device, stored in
// localStorage apart from the board state (so it never churns board saves or QR device transfers).
// A visit snapshots the previous watermark on mount so the catch-up divider stays steady while
// reading, while the stored watermark advances for the next visit.
import { span, t } from './i18n';
import type { ColumnKind } from './store';

const KEY = 'tabbycats:col-seen';
const MAX_ENTRIES = 200;

/** Columns where a "new since last visit" divider makes sense (skips live firehose, Linkcast, Strays) */
export function tracksSeen(kind: ColumnKind): boolean {
  return kind !== 'all' && kind !== 'links' && kind !== 'strays';
}

type SeenMap = Record<string, number>;

let cache: SeenMap | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEY) cache = null;
  });
}

function readAll(): SeenMap {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return (cache = {});
    const out: SeenMap = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = v;
    }
    return (cache = out);
  } catch {
    return (cache = {});
  }
}

function writeAll(map: SeenMap) {
  const entries = Object.entries(map);
  const trimmed = entries.length > MAX_ENTRIES ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_ENTRIES)) : map;
  cache = trimmed;
  try {
    localStorage.setItem(KEY, JSON.stringify(trimmed));
  } catch {
    /* private mode or quota full: this visit only */
  }
}

/** Timestamp of the newest item seen in this column on a previous visit (0 if never recorded). */
export function readSeen(colId: string): number {
  return readAll()[colId] ?? 0;
}

/** Advance this column's stored watermark for the next visit (never moves backward). */
export function writeSeen(colId: string, ts: number) {
  if (!colId || !Number.isFinite(ts) || ts <= 0) return;
  const map = readAll();
  if ((map[colId] ?? 0) >= ts) return;
  map[colId] = ts;
  writeAll(map);
}

/** Drop a removed column's watermark. */
export function forgetSeen(colId: string) {
  const map = readAll();
  if (!(colId in map)) return;
  delete map[colId];
  writeAll(map);
}

/** Label for the in-feed catch-up divider, avoiding awkward "11/20/2026 ago" on old watermarks. */
export function sinceLabel(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return t('↑ New since your last visit');
  if (s < 3600) return t('↑ New since your last visit ({ago} ago)', { ago: span(Math.floor(s / 60), 'm') });
  if (s < 86400) return t('↑ New since your last visit ({ago} ago)', { ago: span(Math.floor(s / 3600), 'h') });
  if (s < 86400 * 30) return t('↑ New since your last visit ({ago} ago)', { ago: span(Math.floor(s / 86400), 'd') });
  return t('↑ New since {date}', { date: new Date(ts).toLocaleDateString() });
}
