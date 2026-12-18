// NINE LIVES: a tiny 90s-style first-person game, unlocked for one session by casting "iddqd" or "idkfa" from
// TabbyCats. All original: a raycaster, procedural textures, emoji enemies, and cat sounds made with
// Web Audio (no files). Loaded only when unlocked, so it costs TabbyCats nothing otherwise.
import { useEffect, useRef, useState } from 'react';

const W = 320;
const H = 200;
const VIEW_H = 160;
const SESSION_MS = 15 * 60 * 1000;
const MUTE_KEY = 'tabbycats:ninelives-muted';

// Three levels, each harder: find the 🔑, escape through the door (4). Walls: 1 concrete, 2 rusted panel,
// 3 pipes, 5 vent. Lives, treats and hairballs carry over. Every key, fish and door is reachable (checked).
type Spawn = { kind: 'cucumber' | 'dog' | 'fish' | 'key'; x: number; y: number; vx?: number; vy?: number };
type Level = { name: string; map: string[]; start: { x: number; y: number; a: number }; things: Spawn[] };
const LEVELS: Level[] = [
  {
    name: 'THE BASEMENT',
    map: [
      '11111111111111',
      '12222333322221',
      '12..........21',
      '14..........51',
      '12..........21',
      '12222....22221',
      '11111....11111',
      '11111....11111',
      '11111....11111',
      '11111111111111',
    ],
    start: { x: 6.6, y: 8.2, a: -Math.PI / 2 },
    things: [
      { kind: 'cucumber', x: 4.0, y: 3.5, vx: 0.9 },
      { kind: 'cucumber', x: 9.5, y: 2.6, vy: 0.7 },
      { kind: 'dog', x: 10.5, y: 4.2 },
      { kind: 'fish', x: 6.5, y: 6.5 },
      { kind: 'fish', x: 3.0, y: 2.5 },
      { kind: 'fish', x: 11.0, y: 2.5 },
      { kind: 'key', x: 10.9, y: 2.4 },
    ],
  },
  {
    name: 'THE LAUNDRY TUNNELS',
    map: [
      '1111111111111111111',
      '1.....2.......2...1',
      '1.222.2.22222.2.2.1',
      '1.2...2.....2...2.1',
      '1.2.33333.2.22222.1',
      '1.2.....3.2.......1',
      '1.22222.3.2222222.1',
      '1.....2.3.......2.1',
      '22222.2.3333333.2.1',
      '1.....2.......3.2.1',
      '1.222222222.3.3.2.1',
      '4...........3.....1',
      '1111111111111111111',
    ],
    start: { x: 17.5, y: 11.5, a: -Math.PI / 2 },
    things: [
      { kind: 'cucumber', x: 9.5, y: 11.5, vx: 1.1 },
      { kind: 'cucumber', x: 13.5, y: 5.5, vx: 1.0 },
      { kind: 'cucumber', x: 7.5, y: 3.5, vy: 0.8 },
      { kind: 'dog', x: 3.5, y: 7.5 },
      { kind: 'dog', x: 15.5, y: 1.5 },
      { kind: 'fish', x: 17.5, y: 5.5 },
      { kind: 'fish', x: 9.5, y: 9.5 },
      { kind: 'fish', x: 1.5, y: 1.5 },
      { kind: 'fish', x: 11.5, y: 3.5 },
      { kind: 'key', x: 3.5, y: 3.5 },
    ],
  },
  {
    name: 'THE BOILER ROOM',
    map: [
      '11111111111111111111',
      '1........5.........1',
      '1..33....3....33...1',
      '1..33.........33...1',
      '1........22........1',
      '1...3....22....3...1',
      '1..................1',
      '1..33....3....33...1',
      '1..33.........33...1',
      '1........22........1',
      '1...3....22....3...1',
      '1..................1',
      '11111111114111111111',
    ],
    start: { x: 8.5, y: 1.5, a: Math.PI / 2 },
    things: [
      { kind: 'cucumber', x: 6.5, y: 6.5, vx: 1.3 },
      { kind: 'cucumber', x: 13.5, y: 11.0, vx: 1.2 },
      { kind: 'cucumber', x: 6.5, y: 2.5, vy: 1.0 },
      { kind: 'cucumber', x: 17.5, y: 6.5, vy: 1.1 },
      { kind: 'dog', x: 2.0, y: 10.5 },
      { kind: 'dog', x: 17.5, y: 2.0 },
      { kind: 'dog', x: 12.5, y: 8.5 },
      { kind: 'fish', x: 1.5, y: 1.5 },
      { kind: 'fish', x: 18.5, y: 1.5 },
      { kind: 'fish', x: 1.5, y: 11.5 },
      { kind: 'fish', x: 18.5, y: 11.5 },
      { kind: 'fish', x: 9.5, y: 6.5 },
      { kind: 'key', x: 18.5, y: 9.5 },
    ],
  },
];
let MAP: string[] = LEVELS[0].map;
const solid = (x: number, y: number) => {
  const k = (MAP[Math.floor(y)] || '1')[Math.floor(x)];
  return !k || k !== '.';
};

// ── textures, made once (32×32 each) ──────────────────────────────────────────────────────────────
const hash = (x: number, y: number) => {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
};
function makeTexture(kind: string): Uint8ClampedArray {
  const t = new Uint8ClampedArray(32 * 32 * 3);
  for (let V = 0; V < 32; V++)
    for (let U = 0; U < 32; U++) {
      const u = U / 32;
      const v = V / 32;
      const n = hash(U, V);
      let r = 0;
      let g = 0;
      let b = 0;
      if (kind === '1') {
        [r, g, b] = [92, 90, 84];
        if (V % 8 === 0 || (U + (Math.floor(V / 8) % 2) * 8) % 16 === 0) [r, g, b] = [52, 50, 46];
        const stain = Math.max(0, Math.sin(u * 9 + 1) * 0.5 + 0.5) * Math.max(0, v - 0.5) * 2;
        r -= 30 * stain;
        g -= 26 * stain;
        b -= 18 * stain;
      } else if (kind === '2') {
        [r, g, b] = [104, 70, 46];
        if (U % 16 === 0 || V % 16 === 0) [r, g, b] = [40, 28, 22];
        if ((U % 16 === 2 || U % 16 === 13) && (V % 16 === 2 || V % 16 === 13)) [r, g, b] = [170, 150, 120];
        if (n > 0.82) [r, g, b] = [138, 74, 36];
      } else if (kind === '3') {
        [r, g, b] = [44, 46, 50];
        const pipe = (cx: number, w: number) => Math.abs(u - cx) < w;
        if (pipe(0.25, 0.08) || pipe(0.62, 0.11)) {
          const s = 1 - Math.abs((u % 0.5) - 0.25) * 2;
          [r, g, b] = [80 + 70 * s, 84 + 60 * s, 90 + 50 * s];
          if (V % 10 === 0) [r, g, b] = [60, 60, 64];
        }
      } else if (kind === '4') {
        [r, g, b] = [70, 72, 78];
        if (v < 0.14 || v > 0.86) [r, g, b] = Math.floor((u + v) * 10) % 2 ? [210, 170, 30] : [24, 24, 24];
        if (Math.abs(u - 0.5) < 0.03) [r, g, b] = [24, 24, 28];
      } else if (kind === 'open') {
        // the exit, open: light pouring through
        [r, g, b] = [230, 220, 170];
        if (v < 0.14 || v > 0.86) [r, g, b] = Math.floor((u + v) * 10) % 2 ? [210, 170, 30] : [24, 24, 24];
      } else {
        [r, g, b] = [36, 40, 38];
        if (u > 0.2 && u < 0.8 && v > 0.25 && v < 0.6) [r, g, b] = V % 3 === 0 ? [30, 34, 32] : [90, 200, 110];
      }
      const grime = (n - 0.5) * 22;
      const i = (V * 32 + U) * 3;
      t[i] = r + grime;
      t[i + 1] = g + grime;
      t[i + 2] = b + grime;
    }
  return t;
}

// 4×4 ordered dither down to a few levels per channel: the low-colour look
const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const STEP = 255 / 6;
const dither = (v: number, x: number, y: number) => {
  const t = (bayer[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * STEP;
  return Math.max(0, Math.min(255, Math.round((v + t) / STEP) * STEP));
};

// ── sounds: cat noises synthesised on the fly ────────────────────────────────────────────────────────
class Sounds {
  ctx: AudioContext | null = null;
  muted = localStorage.getItem(MUTE_KEY) === '1';
  greeted = false; // the start meow, played once audio is allowed
  // Browsers only allow sound after a click or key press: call this from those
  unlock() {
    if (this.muted) return;
    this.ctx ??= new AudioContext();
    const greet = () => !this.greeted && this.ctx?.state === 'running' && this.hello();
    if (this.ctx.state === 'suspended') this.ctx.resume().then(greet, () => {});
    else greet();
  }
  hello() {
    this.greeted = true;
    this.meow(1, 0.6);
  }
  private ac() {
    if (this.muted) return null;
    this.ctx ??= new AudioContext();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  }
  // a meow: "mi-AOW". A buzzy voice with a little vibrato, its pitch rising then falling, shaped by two
  // mouth-like resonances that open on the "AO" and close again
  meow(pitch = 1, len = 0.55, angry = false) {
    const a = this.ac();
    if (!a) return;
    const t = a.currentTime;
    const o = a.createOscillator();
    o.type = 'sawtooth';
    const f0 = 380 * pitch;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.linearRampToValueAtTime(f0 * 1.7, t + len * 0.3);
    o.frequency.linearRampToValueAtTime(f0 * (angry ? 0.8 : 1.1), t + len);
    const vib = a.createOscillator();
    const vibAmt = a.createGain();
    vib.frequency.value = angry ? 9 : 6;
    vibAmt.gain.value = f0 * (angry ? 0.06 : 0.03);
    vib.connect(vibAmt).connect(o.frequency);
    const out = a.createGain();
    out.gain.setValueAtTime(0, t);
    out.gain.linearRampToValueAtTime(angry ? 0.5 : 0.42, t + 0.04);
    out.gain.setValueAtTime(angry ? 0.5 : 0.42, t + len * 0.7);
    out.gain.linearRampToValueAtTime(0, t + len);
    // two formants: "i" (closed) → "ao" (open) → "w" (closing)
    [
      [700, 1300, 800, 6],
      [1900, 2700, 1500, 8],
    ].forEach(([lo, hi, end, q]) => {
      const f = a.createBiquadFilter();
      f.type = 'bandpass';
      f.Q.value = q;
      f.frequency.setValueAtTime(lo, t);
      f.frequency.linearRampToValueAtTime(hi, t + len * 0.35);
      f.frequency.linearRampToValueAtTime(end, t + len);
      o.connect(f).connect(out);
    });
    out.connect(a.destination);
    o.start(t);
    vib.start(t);
    o.stop(t + len + 0.05);
    vib.stop(t + len + 0.05);
  }
  // hurt: a long, angry yowl with a hiss on top
  yowl() {
    this.meow(0.75, 0.9, true);
    this.hiss(0.35);
  }
  private noise(len: number) {
    const a = this.ac()!;
    const buf = a.createBuffer(1, a.sampleRate * len, a.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = a.createBufferSource();
    s.buffer = buf;
    return s;
  }
  // a hiss: filtered noise, sharp attack
  hiss(vol = 0.3) {
    const a = this.ac();
    if (!a) return;
    const t = a.currentTime;
    const s = this.noise(0.5);
    const f = a.createBiquadFilter();
    const gn = a.createGain();
    f.type = 'highpass';
    f.frequency.value = 2500;
    gn.gain.setValueAtTime(0.0, t);
    gn.gain.linearRampToValueAtTime(vol, t + 0.03);
    gn.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    s.connect(f).connect(gn).connect(a.destination);
    s.start(t);
  }
  // a purr: breathy rumble fluttering about 25 times a second
  purr(len = 0.9) {
    const a = this.ac();
    if (!a) return;
    const t = a.currentTime;
    const n = this.noise(len);
    const f = a.createBiquadFilter();
    const g = a.createGain();
    const lfo = a.createOscillator();
    const lg = a.createGain();
    f.type = 'lowpass';
    f.frequency.value = 260;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.5, t + 0.1);
    g.gain.linearRampToValueAtTime(0, t + len);
    lfo.frequency.value = 25;
    lg.gain.value = 0.45;
    lfo.connect(lg).connect(g.gain);
    n.connect(f).connect(g).connect(a.destination);
    n.start(t);
    lfo.start(t);
    lfo.stop(t + len);
  }
  // a hairball: the unmistakable heave, "hk… hk… hk…", a wet gurgle, then "ptoo" as it flies
  cough() {
    const a = this.ac();
    if (!a) return;
    const heave = (d: number, vol: number) => {
      const t = a.currentTime + d;
      const n = this.noise(0.09);
      const f = a.createBiquadFilter();
      const g = a.createGain();
      f.type = 'bandpass';
      f.frequency.value = 900;
      f.Q.value = 1.2;
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.085);
      n.connect(f).connect(g).connect(a.destination);
      n.start(t);
      // a little throaty grunt under each heave
      const o = a.createOscillator();
      const og = a.createGain();
      o.type = 'square';
      o.frequency.setValueAtTime(140, t);
      o.frequency.exponentialRampToValueAtTime(90, t + 0.07);
      og.gain.setValueAtTime(0.12, t);
      og.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
      o.connect(og).connect(a.destination);
      o.start(t);
      o.stop(t + 0.08);
    };
    heave(0, 0.35);
    heave(0.11, 0.45);
    heave(0.22, 0.55);
    // the gurgle: a wobbly low tone
    const t = a.currentTime + 0.32;
    const o = a.createOscillator();
    const lfo = a.createOscillator();
    const lg = a.createGain();
    const og = a.createGain();
    o.type = 'triangle';
    o.frequency.value = 180;
    lfo.frequency.value = 30;
    lg.gain.value = 60;
    lfo.connect(lg).connect(o.frequency);
    og.gain.setValueAtTime(0.25, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    o.connect(og).connect(a.destination);
    o.start(t);
    lfo.start(t);
    o.stop(t + 0.15);
    lfo.stop(t + 0.15);
    // "ptoo"
    const p = this.noise(0.08);
    const pf = a.createBiquadFilter();
    const pg = a.createGain();
    const pt = a.currentTime + 0.46;
    pf.type = 'highpass';
    pf.frequency.value = 1800;
    pg.gain.setValueAtTime(0.4, pt);
    pg.gain.exponentialRampToValueAtTime(0.001, pt + 0.07);
    p.connect(pf).connect(pg).connect(a.destination);
    p.start(pt);
  }
  // a hairball landing on something soft
  splat() {
    const a = this.ac();
    if (!a) return;
    const t = a.currentTime;
    const s = this.noise(0.2);
    const f = a.createBiquadFilter();
    const gn = a.createGain();
    f.type = 'lowpass';
    f.frequency.setValueAtTime(1400, t);
    f.frequency.exponentialRampToValueAtTime(200, t + 0.18);
    gn.gain.setValueAtTime(0.45, t);
    gn.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    s.connect(f).connect(gn).connect(a.destination);
    s.start(t);
  }
  // a dog's bark: a rough, low burst
  bark() {
    const a = this.ac();
    if (!a) return;
    [0, 0.16].forEach((d) => {
      const t = a.currentTime + d;
      const o = a.createOscillator();
      const f = a.createBiquadFilter();
      const gn = a.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(260, t);
      o.frequency.exponentialRampToValueAtTime(140, t + 0.12);
      f.type = 'bandpass';
      f.frequency.value = 700;
      f.Q.value = 1.5;
      gn.gain.setValueAtTime(0.0, t);
      gn.gain.linearRampToValueAtTime(0.4, t + 0.015);
      gn.gain.exponentialRampToValueAtTime(0.001, t + 0.13);
      o.connect(f).connect(gn).connect(a.destination);
      o.start(t);
      o.stop(t + 0.14);
    });
  }
  // a dog's yelp: a quick high cry falling away
  bonk() {
    const a = this.ac();
    if (!a) return;
    const t = a.currentTime;
    const o = a.createOscillator();
    const gn = a.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(1300, t);
    o.frequency.exponentialRampToValueAtTime(500, t + 0.25);
    gn.gain.setValueAtTime(0.5, t);
    gn.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    o.connect(gn).connect(a.destination);
    o.start(t);
    o.stop(t + 0.32);
  }
  // a chirp: two quick little trills, for treats
  chirp() {
    const a = this.ac();
    if (!a) return;
    [0, 0.09].forEach((d) => {
      const t = a.currentTime + d;
      const o = a.createOscillator();
      const gn = a.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(1100, t);
      o.frequency.linearRampToValueAtTime(1700, t + 0.07);
      gn.gain.setValueAtTime(0.2, t);
      gn.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
      o.connect(gn).connect(a.destination);
      o.start(t);
      o.stop(t + 0.09);
    });
  }
}

type Thing = { kind: 'cucumber' | 'dog' | 'fish' | 'key'; x: number; y: number; vx?: number; vy?: number; alive: boolean; phase?: number; stunnedUntil?: number };
type Hairball = { x: number; y: number; dx: number; dy: number; life: number };
const EMOJI = { cucumber: '🥒', dog: '🐕', fish: '🐟', key: '🔑' } as const;

export default function NineLives({ onClose, onShare }: { onClose: () => void; onShare: (text: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sounds = useRef(new Sounds());
  const [muted, setMuted] = useState(sounds.current.muted);
  const [ended, setEnded] = useState<null | { won: boolean; treats: number; lives: number; level: string }>(null);
  const [left, setLeft] = useState(SESSION_MS);
  const [round, setRound] = useState(0);
  const started = useRef(Date.now());

  const toggleMute = () => {
    sounds.current.muted = !sounds.current.muted;
    localStorage.setItem(MUTE_KEY, sounds.current.muted ? '1' : '0');
    setMuted(sounds.current.muted);
    if (!sounds.current.muted) sounds.current.meow(1.1, 0.35);
  };

  // The session clock: when it runs out, the game locks again
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, SESSION_MS - (Date.now() - started.current))), 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const g = cv.getContext('2d')!;
    const img = g.createImageData(W, H);
    const tex: Record<string, Uint8ClampedArray> = {};
    for (const k of ['1', '2', '3', '4', '5', 'open']) tex[k] = makeTexture(k);
    const zbuf = new Float32Array(W);
    const s = sounds.current;

    // game state
    let level = 0;
    const me = { x: 0, y: 0, a: 0 };
    let lives = 9;
    let treats = 0;
    let hairballs = 12; // ammo: each 🐟 coughs up 3 more
    let cooldownUntil = 0;
    let nextBark = 0;
    let levelAt = performance.now(); // when this level began (for its title card)
    let clearedAt = 0; // a level just cleared: a short pause before the next
    let flickUntil = 0; // the paw jerks up when you fire
    const shots: Hairball[] = [];
    let hurtUntil = 0;
    let doorOpen = false;
    let over = false;
    let flash = 0;
    let things: Thing[] = [];
    const load = (n: number) => {
      level = n;
      const L = LEVELS[n];
      MAP = L.map;
      Object.assign(me, L.start);
      things = L.things.map((t) => ({ ...t, alive: true }));
      shots.length = 0;
      doorOpen = false;
      clearedAt = 0;
      levelAt = performance.now();
    };
    load(0);

    // controls: keyboard, plus dragging on touch screens (left/right turns, up/down walks)
    const keys = new Set<string>();
    const kd = (e: KeyboardEvent) => {
      s.unlock();
      if (e.key === 'Escape') return onClose();
      if (e.key === 'm' || e.key === 'M') return toggleMute();
      if (e.key === ' ' && !e.repeat) fire(performance.now()); // a tap fires at once; holding keeps firing
      keys.add(e.key.toLowerCase());
      if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) e.preventDefault();
    };
    const ku = (e: KeyboardEvent) => keys.delete(e.key.toLowerCase());
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    // mouse: click to fire. touch: drag to move (up/down walks, left/right turns), tap to fire
    let drag: { x: number; y: number; dx: number; dy: number; at: number } | null = null;
    const pd = (e: PointerEvent) => {
      s.unlock();
      if (e.pointerType === 'mouse') return fire(performance.now());
      drag = { x: e.clientX, y: e.clientY, dx: 0, dy: 0, at: performance.now() };
    };
    const pm = (e: PointerEvent) => drag && ((drag.dx = e.clientX - drag.x), (drag.dy = e.clientY - drag.y));
    const pu = () => {
      if (drag && Math.hypot(drag.dx, drag.dy) < 10 && performance.now() - drag.at < 300) fire(performance.now());
      drag = null;
    };
    cv.addEventListener('pointerdown', pd);
    window.addEventListener('pointermove', pm);
    window.addEventListener('pointerup', pu);

    const fire = (now: number) => {
      if (over || now < cooldownUntil || hairballs <= 0) return;
      cooldownUntil = now + 350;
      flickUntil = now + 160;
      hairballs -= 1;
      shots.push({ x: me.x + Math.cos(me.a) * 0.3, y: me.y + Math.sin(me.a) * 0.3, dx: Math.cos(me.a) * 5.5, dy: Math.sin(me.a) * 5.5, life: 1.4 });
      s.cough();
    };

    // here we go: a meow now if the browser allows sound, otherwise on the first click or key
    s.unlock();

    const finish = (won: boolean) => {
      over = true;
      if (won) [0, 0.35, 0.7].forEach((d, i) => setTimeout(() => s.meow(1 + i * 0.18, 0.3), d * 1000));
      else s.meow(0.6, 0.9);
      setEnded({ won, treats, lives, level: LEVELS[level].name });
    };

    let last = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!over) {
        // move
        if (clearedAt) keys.clear(); // between levels: nothing moves
        if (keys.has(' ')) fire(now);
        const speed = 2.3 * dt;
        let fwd = (keys.has('w') || keys.has('arrowup') ? 1 : 0) - (keys.has('s') || keys.has('arrowdown') ? 1 : 0);
        let turn = (keys.has('d') || keys.has('arrowright') ? 1 : 0) - (keys.has('a') || keys.has('arrowleft') ? 1 : 0);
        if (drag) {
          fwd = Math.max(-1, Math.min(1, -drag.dy / 60));
          turn = Math.max(-1, Math.min(1, drag.dx / 80));
        }
        me.a += turn * 2.4 * dt;
        const nx = me.x + Math.cos(me.a) * fwd * speed;
        const ny = me.y + Math.sin(me.a) * fwd * speed;
        // keep a whisker's width from the walls
        if (!solid(nx + Math.sign(nx - me.x) * 0.35, me.y)) me.x = nx;
        if (!solid(me.x, ny + Math.sign(ny - me.y) * 0.35)) me.y = ny;

        // the world moves
        for (const t of things) {
          if (!t.alive) continue;
          if (t.kind === 'cucumber') {
            const nx2 = t.x + (t.vx ?? 0) * dt;
            const ny2 = t.y + (t.vy ?? 0) * dt;
            if (solid(nx2, t.y)) t.vx = -(t.vx ?? 0);
            else t.x = nx2;
            if (solid(t.x, ny2)) t.vy = -(t.vy ?? 0);
            else t.y = ny2;
          } else if (t.kind === 'dog' && now < (t.stunnedUntil ?? 0)) {
            // hit by a hairball: sits there, dizzy
          } else if (t.kind === 'dog') {
            // chases you, a bit slower than you walk, barking now and then when it's close
            if (Math.hypot(me.x - t.x, me.y - t.y) < 4 && now > nextBark) {
              s.bark();
              nextBark = now + 2500 + Math.random() * 2500;
            }
            const dx = me.x - t.x;
            const dy = me.y - t.y;
            const d = Math.hypot(dx, dy) || 1;
            const vx = (dx / d) * 0.75 * dt;
            const vy = (dy / d) * 0.75 * dt;
            if (!solid(t.x + vx, t.y)) t.x += vx;
            if (!solid(t.x, t.y + vy)) t.y += vy;
          }
          const close = Math.hypot(t.x - me.x, t.y - me.y) < 0.45;
          if (!close) continue;
          if (t.kind === 'fish') {
            t.alive = false;
            treats += 10;
            hairballs += 3;
            s.chirp();
            s.meow(1.35, 0.3); // a happy little mrrp
          } else if (t.kind === 'key') {
            t.alive = false;
            treats += 25;
            doorOpen = true;
            s.purr(0.9);
            s.meow(1.25, 0.3);
          } else if (now > hurtUntil && !(t.kind === 'dog' && now < (t.stunnedUntil ?? 0))) {
            lives -= 1;
            hurtUntil = now + 1200;
            flash = 1;
            s.yowl();
            if (lives <= 0) finish(false);
          }
        }
        // hairballs fly until they hit a wall, a cucumber (gone, +5) or the dog (stunned 3 s)
        for (const h of shots) {
          h.x += h.dx * dt;
          h.y += h.dy * dt;
          h.life -= dt;
          if (solid(h.x, h.y)) {
            h.life = 0;
            s.splat();
            continue;
          }
          for (const t of things) {
            if (!t.alive || (t.kind !== 'cucumber' && t.kind !== 'dog') || Math.hypot(t.x - h.x, t.y - h.y) > 0.4) continue;
            h.life = 0;
            if (t.kind === 'cucumber') {
              t.alive = false;
              treats += 5;
              s.splat();
            } else {
              t.stunnedUntil = now + 3000;
              s.bonk();
            }
            break;
          }
        }
        for (let i = shots.length - 1; i >= 0; i--) if (shots[i].life <= 0) shots.splice(i, 1);
        // the exit opens once you have the key: walk up to it to clear the level
        if (doorOpen && !clearedAt) {
          const atDoor = MAP.some((row, y) => [...row].some((c, x) => c === '4' && Math.hypot(x + 0.5 - me.x, y + 0.5 - me.y) < 1.15));
          if (atDoor) {
            clearedAt = now;
            treats += 50;
            if (level === LEVELS.length - 1) finish(true);
            else [0, 0.25].forEach((d, i) => setTimeout(() => s.meow(1.1 + i * 0.2, 0.25), d * 1000));
          }
        }
        if (clearedAt && !over && now - clearedAt > 2200) load(level + 1);
      }
      flash = Math.max(0, flash - dt * 2);

      // ── draw ──
      const data = img.data;
      for (let y = 0; y < VIEW_H; y++)
        for (let x = 0; x < W; x++) {
          let r: number;
          let gg: number;
          let b: number;
          if (y < VIEW_H / 2) {
            const sh = y / (VIEW_H / 2);
            const light = Math.abs(x - W / 2) < 4 + sh * 30 && y > VIEW_H / 2 - 14 ? 60 : 0;
            r = 14 * sh + light;
            gg = 14 * sh + light;
            b = 18 * sh + light * 0.9;
          } else {
            const d = (y - VIEW_H / 2) / (VIEW_H / 2);
            const gx = Math.floor((x - W / 2) / (3 + 26 * d));
            const gy = Math.floor(18 / Math.max(0.05, d));
            const grid = (gx + gy) % 2 === 0;
            const sh = d * d * 1.1;
            r = (grid ? 70 : 52) * sh;
            gg = (grid ? 66 : 50) * sh;
            b = (grid ? 60 : 46) * sh;
          }
          const i = (y * W + x) * 4;
          data[i] = dither(r, x, y);
          data[i + 1] = dither(gg, x, y);
          data[i + 2] = dither(b, x, y);
          data[i + 3] = 255;
        }
      const fov = Math.PI / 3;
      for (let x = 0; x < W; x++) {
        const a = me.a - fov / 2 + (x / W) * fov;
        const dx = Math.cos(a);
        const dy = Math.sin(a);
        let mx = Math.floor(me.x);
        let my = Math.floor(me.y);
        const ddx = Math.abs(1 / dx);
        const ddy = Math.abs(1 / dy);
        let sx;
        let sy;
        let side = 0;
        let tx;
        let ty;
        if (dx < 0) ((sx = -1), (tx = (me.x - mx) * ddx));
        else ((sx = 1), (tx = (mx + 1 - me.x) * ddx));
        if (dy < 0) ((sy = -1), (ty = (me.y - my) * ddy));
        else ((sy = 1), (ty = (my + 1 - me.y) * ddy));
        let hit = '1';
        for (let k = 0; k < 64; k++) {
          if (tx < ty) ((tx += ddx), (mx += sx), (side = 0));
          else ((ty += ddy), (my += sy), (side = 1));
          const c = (MAP[my] || '1')[mx];
          if (c && c !== '.') {
            hit = c;
            break;
          }
        }
        if (hit === '4' && doorOpen) hit = 'open';
        const dist = (side === 0 ? tx - ddx : ty - ddy) * Math.cos(a - me.a);
        zbuf[x] = dist;
        const h = Math.floor(VIEW_H / dist);
        const top = Math.floor(VIEW_H / 2 - h / 2);
        let u = side === 0 ? me.y + (dist / Math.cos(a - me.a)) * dy : me.x + (dist / Math.cos(a - me.a)) * dx;
        u -= Math.floor(u);
        const pool = Math.max(0, 1 - Math.abs(x - W / 2) / 120) * 0.25;
        const sh = (hit === 'open' ? 1.2 : Math.max(0.08, Math.min(1.1, 1.0 / (dist * 0.9)) + pool)) * (side ? 0.72 : 1);
        const T = tex[hit];
        const U = Math.floor(u * 32);
        for (let y = Math.max(0, top); y < Math.min(VIEW_H, top + h); y++) {
          const V = Math.min(31, Math.floor(((y - top) / h) * 32));
          const ti = (V * 32 + U) * 3;
          const i = (y * W + x) * 4;
          data[i] = dither(T[ti] * sh, x, y);
          data[i + 1] = dither(T[ti + 1] * sh, x, y);
          data[i + 2] = dither(T[ti + 2] * sh, x, y);
        }
      }
      g.putImageData(img, 0, 0);

      // things, far to near
      const visible = things
        .filter((t) => t.alive)
        .map((t) => ({ t, d: Math.hypot(t.x - me.x, t.y - me.y) }))
        .sort((p, q2) => q2.d - p.d);
      for (const { t, d } of visible) {
        let rel = Math.atan2(t.y - me.y, t.x - me.x) - me.a;
        while (rel > Math.PI) rel -= 2 * Math.PI;
        while (rel < -Math.PI) rel += 2 * Math.PI;
        if (Math.abs(rel) > fov * 0.6) continue;
        const cx = W / 2 + (rel / fov) * W;
        const col = Math.round(Math.max(0, Math.min(W - 1, cx)));
        if (zbuf[col] < d) continue;
        const bottom = VIEW_H / 2 + VIEW_H / d / 2;
        const scale = t.kind === 'dog' ? 0.55 : t.kind === 'fish' || t.kind === 'key' ? 0.32 : 0.5;
        const size = (VIEW_H / d) * scale;
        const bob = t.kind === 'fish' || t.kind === 'key' ? Math.sin(now / 250 + t.x) * 2 : 0;
        g.save();
        g.globalAlpha = Math.max(0.5, Math.min(1, 1.8 / d));
        g.font = `${Math.round(size)}px serif`;
        g.textAlign = 'center';
        g.textBaseline = 'bottom';
        g.fillText(EMOJI[t.kind], cx, bottom + bob);
        if (t.kind === 'dog' && now < (t.stunnedUntil ?? 0)) {
          g.font = `${Math.round(size * 0.4)}px serif`;
          g.fillText('💫', cx + Math.sin(now / 120) * size * 0.2, bottom - size * 0.95);
        }
        g.restore();
      }
      // hairballs in flight: fuzzy brown blobs, smaller as they fly away
      for (const h of shots) {
        const d = Math.hypot(h.x - me.x, h.y - me.y);
        let rel = Math.atan2(h.y - me.y, h.x - me.x) - me.a;
        while (rel > Math.PI) rel -= 2 * Math.PI;
        while (rel < -Math.PI) rel += 2 * Math.PI;
        const cx = W / 2 + (rel / fov) * W;
        const col = Math.round(Math.max(0, Math.min(W - 1, cx)));
        if (d < 0.15 || zbuf[col] < d) continue;
        const r = Math.max(1.5, 7 / d);
        const cy = VIEW_H / 2 + (VIEW_H / d) * 0.12;
        for (let k = 0; k < 10; k++) {
          const a2 = (k / 10) * Math.PI * 2 + h.life * 6;
          g.fillStyle = k % 2 ? '#6b4423' : '#8a5a2e';
          g.fillRect(cx + Math.cos(a2) * r * 0.6 - r * 0.35, cy + Math.sin(a2) * r * 0.6 - r * 0.35, r * 0.7, r * 0.7);
        }
        g.fillStyle = '#5a361a';
        g.fillRect(cx - r * 0.5, cy - r * 0.5, r, r);
      }

      // the paw, bobbing as you walk
      const walk = Math.sin(now / 120) * (keys.size || drag ? 3 : 0.6) - (now < flickUntil ? 14 : 0);
      const paw = ['....oo..oo....', '...oooooooo...', '..oPPoooPPoo..', '..oPPoooPPoo..', '.ooooPPPPoooo.', '.oooPPPPPPooo.', '.oooPPPPPPooo.', '.oostooooosto.', '.oossoooosso..', '..ooooooooo...', '..ooooooooo...', '..ooossooo....'];
      const pal: Record<string, string> = { o: '#c8782e', P: '#d98f9c', s: '#8a4a1c', t: '#a85c22' };
      paw.forEach((row, j) =>
        [...row].forEach((ch, i) => {
          if (ch === '.') return;
          g.fillStyle = pal[ch];
          g.fillRect(200 + i * 4, 112 + j * 4 + walk, 4, 4);
        }),
      );
      if (flash > 0) {
        g.fillStyle = `rgba(200,0,0,${flash * 0.35})`;
        g.fillRect(0, 0, W, VIEW_H);
      }

      // status bar
      g.fillStyle = '#3b3d40';
      g.fillRect(0, VIEW_H, W, 40);
      g.fillStyle = '#56595d';
      g.fillRect(0, VIEW_H, W, 2);
      for (const [x0, w0] of [
        [3, 108],
        [212, 105],
      ]) {
        g.fillStyle = '#26282b';
        g.fillRect(x0, VIEW_H + 5, w0, 31);
      }
      g.font = 'bold 7px monospace';
      g.fillStyle = '#9fa3a8';
      g.fillText('LIVES', 8, VIEW_H + 13);
      g.fillText('TREATS', 216, VIEW_H + 13);
      g.fillText('HAIRBALLS', 266, VIEW_H + 13);
      g.font = '8px serif';
      for (let i = 0; i < 9; i++) g.fillText(i < lives ? '❤️' : '🖤', 9 + (i % 5) * 20, VIEW_H + 23 + Math.floor(i / 5) * 10);
      g.font = 'bold 18px monospace';
      g.fillStyle = '#d8281c';
      g.fillText(String(treats).padStart(3, '0'), 215, VIEW_H + 33);
      g.font = 'bold 18px monospace';
      g.fillStyle = hairballs ? '#d8281c' : '#5a5d61';
      g.fillText(String(hairballs).padStart(2, '0'), 272, VIEW_H + 33);
      g.fillStyle = '#161718';
      g.fillRect(133, VIEW_H + 3, 54, 35);
      g.save();
      g.font = '26px serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(now < hurtUntil ? '🙀' : lives <= 3 ? '😿' : doorOpen ? '😸' : '😼', 160, VIEW_H + 21);
      g.restore();
      // the key slot, beside the face: dim until you have it
      g.save();
      g.globalAlpha = doorOpen ? 1 : 0.22;
      g.font = '12px serif';
      g.fillText('🔑', 189, VIEW_H + 26);
      g.restore();
      g.textAlign = 'center';
      if (!doorOpen && !over && now - levelAt < 5000) {
        const fade = Math.min(1, (5000 - (now - levelAt)) / 800);
        g.fillStyle = `rgba(0,0,0,${0.6 * fade})`;
        g.fillRect(40, 48, 240, 46);
        g.font = 'bold 10px monospace';
        g.fillStyle = `rgba(224,58,36,${fade})`;
        g.fillText(`LEVEL ${level + 1}: ${LEVELS[level].name}`, 160, 62);
        g.font = 'bold 9px monospace';
        g.fillStyle = `rgba(255,226,122,${fade})`;
        g.fillText('FIND THE 🔑', 160, 76);
        g.fillText('ESCAPE THROUGH THE DOOR', 160, 88);
      }
      if (doorOpen && !clearedAt && !over) {
        g.font = 'bold 8px monospace';
        g.fillStyle = '#ffe27a';
        g.fillText('YOU HAVE THE 🔑! FIND THE OPEN DOOR', 160, 14);
      }
      if (clearedAt && !over) {
        g.fillStyle = 'rgba(0,0,0,0.65)';
        g.fillRect(40, 56, 240, 34);
        g.font = 'bold 12px monospace';
        g.fillStyle = '#ffe27a';
        g.fillText('LEVEL CLEAR! +50 😸', 160, 72);
        g.font = 'bold 8px monospace';
        g.fillText(`NEXT: ${LEVELS[level + 1]?.name ?? ''}`, 160, 84);
      }
      g.textAlign = 'left';
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      cv.removeEventListener('pointerdown', pd);
      window.removeEventListener('pointermove', pm);
      window.removeEventListener('pointerup', pu);
    };
    // a new round restarts everything
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round]);

  const mins = Math.ceil(left / 60000);
  return (
    <div className="nl-overlay" role="dialog" aria-label="NINE LIVES">
      <div className="nl-frame">
        <canvas ref={canvas} width={W} height={H} className="nl-canvas" />
        <div className="nl-bar">
          <span className="nl-title">NINE LIVES</span>
          <span className="nl-help">WASD or arrows to move · Space or click: hairball · 3 levels: find the key, escape through the door · phones: drag to move, tap to fire</span>
          <button onClick={toggleMute} aria-label={muted ? 'Sound on' : 'Mute'} title="Mute (M)">
            {muted ? '🔇' : '🔊'}
          </button>
          <span className="nl-left">{left > 0 ? `${mins} min left` : 'time up'}</span>
          <button onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        {(ended || left <= 0) && (
          <div className="nl-end">
            {left <= 0 && !ended ? (
              <>
                <h2>Time's up 😿</h2>
                <p>Cast iddqd or idkfa again to play another round.</p>
                <button className="btn" onClick={onClose}>
                  Close
                </button>
              </>
            ) : (
              <>
                <h2>{ended!.won ? 'You escaped all three levels! 😸' : 'All nine lives used 😿'}</h2>
                {!ended!.won && <p>You made it to {ended!.level}.</p>}
                <p>
                  {ended!.treats} treats · {ended!.lives} {ended!.lives === 1 ? 'life' : 'lives'} left
                </p>
                <div className="nl-actions">
                  <button
                    className="btn"
                    onClick={() =>
                      onShare(
                        ended!.won
                          ? `😼 escaped all three levels of NINE LIVES with ${ended!.treats} treats and ${ended!.lives} lives left`
                          : `😿 used all nine lives in NINE LIVES, made it to ${ended!.level.toLowerCase()} (${ended!.treats} treats)`,
                      )
                    }
                  >
                    Share your score
                  </button>
                  {left > 0 && (
                    <button className="btn-quiet" onClick={() => (setEnded(null), setRound((r) => r + 1))}>
                      Play again
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
