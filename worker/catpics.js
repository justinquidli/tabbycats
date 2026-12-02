// Cat photo check for the Cats feed: is there a cat in this picture? Runs Cloudflare's
// image classifier (resnet-50) once per image and remembers the answer for everyone.
import { publicUrl } from './unfurl.js';

const MODEL = '@cf/microsoft/resnet-50';
const MAX_BYTES = 4_000_000;
// Each photo costs up to ~7 outside requests (cache, image, two AI calls) and a Worker call may make 50
const MAX_URLS = 6;
const DAY = 86400;
// ImageNet's house cats (not lynx, lions or tigers)
const CAT = /tabby|tiger cat|persian cat|siamese|egyptian cat/i;
const THRESHOLD = 0.25;
// Second opinion: the classifier sometimes sees fur and calls it a fur coat (three cats from behind:
// "fur coat" 64%, "tiger cat" 6%), or misses a small cat in a busy photo. Any photo it doesn't clearly
// call a cat goes to a small vision model: "is there a cat?". About 5 of Workers AI's 10,000 free daily
// units a photo, capped per day so a flood of photos can't spend them all.
const VISION = '@cf/mistralai/mistral-small-3.1-24b-instruct';
const CLOSE_CALL = 0.02;
const SECOND_OPINIONS_A_DAY = 150;

// The image's type, from its first bytes (the vision model is sent it as a data: URL)
function imageType(b) {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[8] === 0x57 && b[9] === 0x45) return 'image/webp';
  return null;
}
function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
// A rough per-location daily count in the Cache API (free; no KV writes)
async function spendSecondOpinion() {
  const key = new Request(`https://catpics.tabbycats.party/__vision/${new Date().toISOString().slice(0, 10)}`);
  const hit = await caches.default.match(key);
  const used = hit ? Number(await hit.text()) || 0 : 0;
  if (used >= SECOND_OPINIONS_A_DAY) return false;
  await caches.default.put(key, new Response(String(used + 1), { headers: { 'cache-control': 'max-age=90000' } }));
  return true;
}
async function looksLikeCat(env, bytes) {
  const type = imageType(bytes);
  if (!type || !(await spendSecondOpinion())) return false;
  const r = await env.AI.run(VISION, {
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Is there a cat (a real or drawn cat animal) in this picture? Answer only yes or no.' },
          { type: 'image_url', image_url: { url: `data:${type};base64,${base64(bytes)}` } },
        ],
      },
    ],
    max_tokens: 5,
  });
  // Workers AI answers in either shape, depending on the model version
  const text = r?.response ?? r?.choices?.[0]?.message?.content ?? '';
  return /^\s*yes/i.test(String(text));
}

async function fetchImage(start) {
  let url = start;
  for (let hop = 0; hop <= 3; hop++) {
    const res = await fetch(url.href, { redirect: 'manual', signal: AbortSignal.timeout(6000), cf: { cacheTtl: DAY } });
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      res.body?.cancel();
      url = next ? publicUrl(new URL(next, url).href) : null;
      if (!url) return null;
      continue;
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !/^image\/(jpeg|png|webp|gif)/i.test(type) || Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) {
      res.body?.cancel();
      return null;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) return reader.cancel().catch(() => {}), null;
      chunks.push(value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) all.set(c, at), (at += c.length);
    return all;
  }
  return null;
}

export async function classify(env, raw) {
  const url = publicUrl(raw);
  if (!url) return { cat: false };
  const bytes = await fetchImage(url).catch(() => null);
  if (!bytes) return { cat: false };
  const labels = await env.AI.run(MODEL, { image: [...bytes] });
  const score = labels.filter((l) => CAT.test(l.label)).reduce((s, l) => s + l.score, 0);
  if (score >= THRESHOLD) return { cat: true, score, top: labels[0]?.label };
  // A close call: ask the vision model (a failure there just means no). Only close calls: the vision
  // model costs far more of the daily AI allowance than the classifier, and asking it about every
  // photo used the whole day's allowance in hours (Dec 3).
  const second = score >= CLOSE_CALL && (await looksLikeCat(env, bytes).catch(() => false));
  return { cat: second, score, top: labels[0]?.label, second: score >= CLOSE_CALL };
}

// Answers live in Cloudflare's cache (free and unlimited), not KV: thousands of images a day
// would blow through KV's 1,000 free writes. Each data center keeps its own copy, which is fine.
const cacheKey = (key) => new Request(`https://catpics.tabbycats.party/v3/${key}`); // v3: the second opinion's answers are read right, and asked for every photo

async function sha(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Is there a cat in this picture? Asked once per image, the answer kept for everyone for 30 days. */
const outKey = () => new Request(`https://catpics.tabbycats.party/__ai-out/${new Date().toISOString().slice(0, 10)}`);

export async function isCatPhoto(env, u) {
  const key = `cp:${await sha(u)}`;
  const hit = await caches.default.match(cacheKey(key));
  if (hit) return (await hit.text()) === '1';
  // The day's AI allowance is used up: don't keep asking (and failing) until it resets at midnight UTC
  if (await caches.default.match(outKey())) return false;
  try {
    const { cat } = await classify(env, u);
    await caches.default.put(cacheKey(key), new Response(cat ? '1' : '0', { headers: { 'cache-control': `max-age=${30 * DAY}` } }));
    return cat;
  } catch (e) {
    console.log('catpics failed', u, String(e));
    if (/4006|daily free allocation/.test(String(e))) await caches.default.put(outKey(), new Response('1', { headers: { 'cache-control': 'max-age=90000' } }));
    return false; // not remembered, so it's tried again later
  }
}

export async function catPics(request, env) {
  let urls;
  try {
    urls = (await request.json())?.urls;
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!Array.isArray(urls)) return new Response(null, { status: 400 });
  urls = [...new Set(urls.filter((u) => typeof u === 'string' && u.length < 1000))].slice(0, MAX_URLS);
  const results = await Promise.all(urls.map(async (u) => [u, await isCatPhoto(env, u)]));
  return new Response(JSON.stringify({ cats: results.filter(([, c]) => c).map(([u]) => u) }), {
    headers: { 'content-type': 'application/json' },
  });
}
