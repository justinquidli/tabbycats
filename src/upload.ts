// Photo and video uploads for casts. Files go straight from the browser to free public hosts
// (Blossom servers, https://github.com/hzrd149/blossom), never through TabbyCats. Only hosts that say they
// keep free uploads: nostr.download was dropped because it deletes files nobody has downloaded within 7 days.
// Each upload is signed with a throwaway key made for that upload alone, so nothing links
// one upload to another or to the account that posts it.

interface Host {
  upload: string; // where to send the file
  label: string; // shown under the photo: "via …"
  serves: (hostname: string) => boolean; // the photo URL it returns must be on its own domain
}

export const HOSTS: Host[] = [
  { upload: 'https://blossom.primal.net', label: 'blossom.primal.net', serves: (h) => h === 'blossom.primal.net' },
  { upload: 'https://blossom.band', label: 'blossom.band', serves: (h) => h === 'blossom.band' || h.endsWith('.blossom.band') },
];

export const MAX_PHOTOS = 4; // a cast carries at most 4 embeds (MAX_EMBEDS in write.ts)
const MAX_SIDE = 2048;
const MAX_GIF = 10 * 1024 * 1024;
export const MAX_VIDEO = 100 * 1024 * 1024; // the largest Primal takes (blossom.band only up to 20 MB, so Primal goes first)
const VIDEO_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'];
export const isVideoFile = (f: File) => VIDEO_TYPES.includes(f.type);

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (b: Uint8Array | ArrayBuffer) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));

/** Redraw the photo so it carries no hidden data (location, camera), capped at 2048px. GIFs stay as they are to keep them moving. */
async function prepare(file: File): Promise<Blob> {
  if (file.type === 'image/gif') {
    if (file.size > MAX_GIF) throw new Error('That GIF is over 10 MB');
    return file;
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error("Couldn't read that image");
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg'; // keep PNG for transparency
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.85));
  if (!blob) throw new Error("Couldn't read that image");
  return blob;
}

/** Blossom's upload permission: a short-lived note signed by a key made just for this upload. */
async function authHeader(fileHash: string): Promise<string> {
  const { schnorr } = await import('@noble/curves/secp256k1'); // only when uploading a photo
  const priv = schnorr.utils.randomPrivateKey();
  const pubkey = hex(schnorr.getPublicKey(priv));
  const created_at = Math.floor(Date.now() / 1000);
  const kind = 24242;
  const tags = [['t', 'upload'], ['x', fileHash], ['expiration', String(created_at + 300)]];
  const content = 'Upload photo';
  const id = hex(await sha256(new TextEncoder().encode(JSON.stringify([0, pubkey, created_at, kind, tags, content]))));
  const sig = hex(schnorr.sign(id, priv));
  const json = JSON.stringify({ id, pubkey, created_at, kind, tags, content, sig });
  return 'Nostr ' + btoa(String.fromCharCode(...new TextEncoder().encode(json)));
}

// A phone video carries where and when it was filmed, and on what: in its metadata boxes ('udta',
// 'meta') and the headers' timestamps. Blank them out in place (metadata renamed 'free' and zeroed,
// so nothing else in the file moves and it plays exactly as before). WebM goes as it is.
function stripVideoMetadata(b: Uint8Array) {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const walk = (start: number, end: number) => {
    let at = start;
    while (at + 8 <= end) {
      let size = view.getUint32(at);
      const type = String.fromCharCode(b[at + 4], b[at + 5], b[at + 6], b[at + 7]);
      let head = 8;
      if (size === 1) {
        if (at + 16 > end) return;
        size = Number(view.getBigUint64(at + 8));
        head = 16;
      } else if (size === 0) size = end - at;
      if (size < head || at + size > end) return; // not a box we understand: leave the rest alone
      if (type === 'udta' || type === 'meta') {
        b.fill(0, at + head, at + size);
        b.set([0x66, 0x72, 0x65, 0x65], at + 4); // 'free'
      } else if (type === 'mvhd' || type === 'tkhd' || type === 'mdhd') {
        // when it was filmed (created and modified times; players don't use them)
        const v1 = b[at + head] === 1;
        b.fill(0, at + head + 4, Math.min(at + size, at + head + 4 + (v1 ? 16 : 8)));
      } else if (type === 'moov' || type === 'trak' || type === 'mdia') walk(at + head, at + size);
      at += size;
    }
  };
  walk(0, b.length);
  return b;
}

export async function uploadVideo(file: File): Promise<{ url: string; host: string }> {
  if (!isVideoFile(file)) throw new Error('MP4, MOV or WebM videos only');
  if (file.size > MAX_VIDEO) throw new Error('That video is over 100 MB');
  const body = new Uint8Array(await file.arrayBuffer());
  if (file.type !== 'video/webm') stripVideoMetadata(body);
  return send(body, file.type, 300000);
}

export async function uploadPhoto(file: File): Promise<{ url: string; host: string }> {
  if (!file.type.startsWith('image/')) throw new Error('Photos only for now');
  const blob = await prepare(file);
  return send(new Uint8Array(await blob.arrayBuffer()), blob.type, 45000);
}

async function send(body: Uint8Array, type: string, timeout: number): Promise<{ url: string; host: string }> {
  const fileHash = hex(await sha256(body));
  let lastError = 'Upload failed';
  for (const host of HOSTS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(`${host.upload}/upload`, {
        method: 'PUT',
        headers: { authorization: await authHeader(fileHash), 'content-type': type, 'x-sha-256': fileHash },
        body,
        signal: ctrl.signal,
      });
      if (!res.ok) {
        lastError = res.headers.get('x-reason') || `Upload failed (${res.status})`;
        continue;
      }
      const d = await res.json();
      const url = typeof d?.url === 'string' ? new URL(d.url) : null;
      // Only accept a link to the file we sent, on the host we sent it to
      if (url && url.protocol === 'https:' && host.serves(url.hostname) && url.pathname.includes(fileHash)) {
        return { url: url.href, host: host.label };
      }
      lastError = 'Upload failed';
    } catch {
      lastError = "Couldn't reach the upload host";
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(lastError);
}
