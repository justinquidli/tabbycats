// Who's been posting lately, remembered on this device. Big follow lists can only load older
// casts for some accounts, so TabbyCats picks the ones it has seen posting, then a random mix
// of everyone else (so quiet accounts still get checked now and then).
const KEY = 'tabbycats:active-fids';
const KEEP_MS = 30 * 24 * 3600 * 1000;
const RECENT_MS = 14 * 24 * 3600 * 1000;
const MAX = 5000;

let seen: Map<number, number> | undefined;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

function load(): Map<number, number> {
  if (seen) return seen;
  seen = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    for (const [fid, ts] of Object.entries(raw)) if (typeof ts === 'number') seen.set(Number(fid), ts);
  } catch {
    /* start fresh */
  }
  return seen;
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const now = Date.now();
    const kept = [...load()].filter(([, ts]) => now - ts < KEEP_MS).sort((a, b) => b[1] - a[1]).slice(0, MAX);
    seen = new Map(kept);
    try {
      localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
    } catch {
      /* storage full or blocked: still works for this visit */
    }
  }, 2000);
}

/** Remember that these accounts posted. */
export function notePosts(casts: { fid: number; ts: number }[]) {
  const m = load();
  let changed = false;
  for (const c of casts) {
    if ((m.get(c.fid) ?? 0) < c.ts) {
      m.set(c.fid, c.ts);
      changed = true;
    }
  }
  if (changed) save();
}

/** Up to n accounts to load older casts for: recent posters first, then a shuffled mix of the rest. */
export function pickAccounts(fids: number[], n: number): number[] {
  if (fids.length <= n) return fids;
  const m = load();
  const now = Date.now();
  const active = fids.filter((f) => now - (m.get(f) ?? 0) < RECENT_MS).sort((a, b) => m.get(b)! - m.get(a)!);
  const chosen = active.slice(0, n);
  const picked = new Set(chosen);
  const rest = fids.filter((f) => !picked.has(f));
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [...chosen, ...rest.slice(0, n - chosen.length)];
}
