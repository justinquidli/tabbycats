// The public nodes TabbyCats reads from. One being down, erroring or slow shouldn't stop a lookup:
// nodeFetch asks the next node of the same network for the same thing.
export const FARCASTER_NODES = ['https://snap.farcaster.xyz:3381', 'https://crackle.farcaster.xyz:3381', 'https://rho.farcaster.xyz:3381'];
export const HYPERSNAP_NODES = ['https://haatz.quilibrium.com', 'https://hypersnap.rainonmeproductions.com', 'https://hypersnap.imgnai.com'];

const FAMILIES = [FARCASTER_NODES, HYPERSNAP_NODES].map((list) => list.map((n) => new URL(n).origin));

/** fetch(url), and when that node fails (no answer, timeout, 5xx or 429), the same path on the network's
 *  other nodes in turn. A clear answer (2xx, or a 4xx like "not found") is returned as is. URLs that
 *  aren't on a known node are fetched once, as plain fetch would. */
export async function nodeFetch(url, init = {}, ms = 6000) {
  const u = new URL(url);
  const family = FAMILIES.find((f) => f.includes(u.origin));
  const origins = family ? [u.origin, ...family.filter((o) => o !== u.origin)] : [u.origin];
  let last;
  for (const origin of origins) {
    try {
      const r = await fetch(origin + u.pathname + u.search, { ...init, signal: AbortSignal.timeout(ms) });
      if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 429)) return r;
      r.body?.cancel();
      last = r;
    } catch (e) {
      last = e;
    }
  }
  if (last instanceof Response) return last;
  throw last;
}
