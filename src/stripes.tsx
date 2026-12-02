import { useEffect, useRef, useState } from 'react';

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

/** Call after any cast, reply, like, recast or treat goes through. */
export function noteAction() {
  const today = iso(new Date());
  const days = load();
  if (days.includes(today)) return;
  const keep = new Set(thisWeek());
  const next = [...days.filter((d) => keep.has(d)), today]; // only this week matters, so old weeks fall off
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* storage blocked: no stripe, nothing else breaks */
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: next.length }));
}

/** Today's first action: what to say about the new stripe */
export function stripeMessage(count: number) {
  if (count >= 7) return 'Seventh stripe. Full tabby this week 😼';
  return `You earned today's stripe 🐾 ${count} of 7 this week`;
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

export function Stripes() {
  const [, redraw] = useState(0);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useNewStripe(() => redraw((n) => n + 1));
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
  const label = full ? 'Full tabby this week' : `${count} of 7 stripes this week`;
  const line = full
    ? 'Seven days, seven stripes. Purrfect week.'
    : done.has(today)
      ? "Today's stripe is in. Come back tomorrow for the next."
      : 'Cast, reply, like, recast or send a treat today to earn a stripe.';

  return (
    <span className="stripes-wrap" ref={ref}>
      <button className={`stripes${full ? ' full' : ''}`} onClick={() => setOpen((o) => !o)} title={label} aria-label={label} aria-expanded={open}>
        {week.map((d) => (
          <i key={d} className={done.has(d) ? 'on' : d === today ? 'today' : ''} />
        ))}
      </button>
      {open && (
        <div className="stripes-pop" role="dialog" aria-label="Earn your stripes">
          <strong>{full ? 'Full tabby 😼' : 'Earn your stripes'}</strong>
          <div className="stripes-days">
            {week.map((d, i) => (
              <span key={d} className={d === today ? 'is-today' : ''}>
                <b>{done.has(d) ? '🐾' : d < today ? '💤' : '·'}</b>
                {DAYS[i]}
              </span>
            ))}
          </div>
          <p>{line}</p>
          <small>Days off are cat naps. New week, new coat on Monday.</small>
        </div>
      )}
    </span>
  );
}
