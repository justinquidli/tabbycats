// KV's free plan allows 1,000 writes a day for the whole site. Rate limits are per minute, so on their
// own they can't stop one visitor (or a few) from spending the whole day's writes in an hour.
// This keeps a rough daily count per visitor IP and per Cloudflare location in the Cache API (free,
// no KV writes) and says no once either runs out. Rough on purpose: counts aren't shared between
// locations and can be off by a few under bursts, which is fine for keeping well clear of the cap.
const PER_IP = 60; // a busy real day: a few shares, sign-ins and treats to a group
const PER_LOCATION = 800; // leaves room under 1,000 for the daily channel refresh

const day = () => new Date().toISOString().slice(0, 10);
const slot = (name) => new Request(`https://tabbycats.party/__writes2/${day()}/${encodeURIComponent(name)}`); // (2: counters restarted on 2026-12-03 after a day of testing)

async function read(req) {
  const hit = await caches.default.match(req);
  return hit ? Number(await hit.text()) || 0 : 0;
}
const save = (req, n) => caches.default.put(req, new Response(String(n), { headers: { 'cache-control': 'max-age=90000' } }));

/** Reserve `n` KV writes for this request. False when this visitor or this location is out for today. */
export async function spendWrites(request, n = 1) {
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const mine = slot(`ip:${ip}`);
  const all = slot('all');
  const [used, total] = await Promise.all([read(mine), read(all)]);
  if (used + n > PER_IP || total + n > PER_LOCATION) {
    console.log('kv write budget refused', used >= PER_IP ? 'ip' : 'location');
    return false;
  }
  await Promise.all([save(mine, used + n), save(all, total + n)]);
  return true;
}
