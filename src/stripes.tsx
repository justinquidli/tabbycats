import { useEffect, useRef, useState } from 'react';
import { type Network, signedSince } from './api';
import { t } from './i18n';

// Earn your stripes: every day you cast, reply, like, recast or send a treat, your week's tabby gets
// a stripe. Seven days, seven stripes, a full tabby. Days off are cat naps, not failures (cats sleep
// most of the day anyway). Weeks start Monday, in your own time zone, and live on this device only.
const KEY = 'tabbycats:stripes';
const EVENT = 'tabbycats:stripe';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The seven dates of this calendar week, Monday first */
function thisWeek(now = new Date()): string[] {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return DAYS.map((_, i) => iso(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i)));
}

function load(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((d) => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

const SYNC = 'tabbycats:stripes-sync';

/** Add these days; returns how many of this week's days are now in, or 0 if nothing was new */
function addDays(add: string[]): number {
  const days = load();
  const fresh = add.filter((d) => !days.includes(d));
  if (!fresh.length) return 0;
  const keep = new Set(thisWeek());
  const next = [...new Set([...days, ...fresh])].filter((d) => keep.has(d)); // only this week matters, so old weeks fall off
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: no stripe, nothing else breaks */
  }
  return next.length;
}

/** Call after any cast, reply, like, recast or treat goes through. */
export function noteAction() {
  const count = addDays([iso(new Date())]);
  if (count) window.dispatchEvent(new CustomEvent(EVENT, { detail: count }));
}

/** Fill in the days this week this device's TabbyCats keys cast, liked or recast, read back from the
 *  network: covers what happened before stripes existed, or before this tab was opened. Quietly, once a
 *  load. (Treats aren't on the network this way, so they only count from this device as they happen.) */
async function backfill(accounts: { network: Network; fid: number; signer: string }[]) {
  const monday = new Date(thisWeek()[0] + 'T00:00:00').getTime();
  const days = new Set<string>();
  await Promise.all(
    accounts.map(async (a) => {
      const key = a.signer.toLowerCase();
      for (const m of await signedSince(a.network, a.fid, monday).catch(() => []))
        if (m.signer === key && m.ts >= monday) days.add(iso(new Date(m.ts)));
    }),
  );
  if (addDays([...days])) window.dispatchEvent(new Event(SYNC));
}

/** Today's first action: what to say about the new stripe */
export function stripeMessage(count: number) {
  if (count >= 7) return t('Seventh stripe. Full tabby this week 😼');
  return t("You earned today's stripe 🐾 {count} of 7 this week", { count });
}

/** Listen for new stripes (the first action of each day) */
export function useNewStripe(onStripe: (count: number) => void) {
  const cb = useRef(onStripe);
  cb.current = onStripe;
  useEffect(() => {
    const on = (e: Event) => cb.current((e as CustomEvent<number>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
}

export function Stripes({ accounts }: { accounts: { network: Network; fid: number; signer: string }[] }) {
  const [, redraw] = useState(0);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useNewStripe(() => redraw((n) => n + 1));
  const who = accounts.map((a) => `${a.network}:${a.fid}:${a.signer}`).join(',');
  useEffect(() => {
    const on = () => redraw((n) => n + 1);
    window.addEventListener(SYNC, on);
    backfill(accounts);
    return () => window.removeEventListener(SYNC, on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const week = thisWeek();
  const today = iso(new Date());
  const done = new Set(load());
  const count = week.filter((d) => done.has(d)).length;
  const full = count === 7;
  const label = full ? t('Full tabby this week') : t('{count} of 7 stripes this week', { count });
  const line = full
    ? t('Seven days, seven stripes. Purrfect week.')
    : done.has(today)
      ? t("Today's stripe is in. Come back tomorrow for the next.")
      : t('Cast, reply, like, recast or send a treat today to earn a stripe.');

  return (
    <span className="stripes-wrap" ref={ref}>
      <button className={`stripes${full ? ' full' : ''}`} onClick={() => setOpen((o) => !o)} title={label} aria-label={label} aria-expanded={open}>
        {week.map((d) => (
          <i key={d} className={done.has(d) ? 'on' : d === today ? 'today' : ''} />
        ))}
      </button>
      {open && (
        <div className="stripes-pop" role="dialog" aria-label={t('Earn your stripes')}>
          <strong>{full ? t('Full tabby 😼') : t('Earn your stripes')}</strong>
          <div className="stripes-days">
            {week.map((d, i) => (
              <span key={d} className={d === today ? 'is-today' : ''}>
                <b>{done.has(d) ? '🐾' : d < today ? '💤' : '·'}</b>
                {t(DAYS[i])}
              </span>
            ))}
          </div>
          <p>{line}</p>
          <small>{t('Days off are cat naps. New week, new coat on Monday.')}</small>
        </div>
      )}
    </span>
  );
}
