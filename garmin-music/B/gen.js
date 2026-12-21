'use strict';
/*
 * Event Horizon Aura Protocol -- spherical aura space phonk (Council track B).
 * Everything is synthesized in this file: oscillators, filters, envelopes,
 * noise, saturation, a Freeverb-style reverb, a tape-ish delay and a soft
 * master. No samples, no vocals, no packages, no network, no eval.
 * Output: track.wav (44.1 kHz / 16 bit / stereo) and meta.json next to this file.
 */
const fs = require('fs');
const path = require('path');

const OUT_DIR = __dirname;
const SR = 44100;
const DUR = 80.0;
const N = Math.round(SR * DUR);
const BPM = 136;
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const STEP = BAR / 16;
const TAU = Math.PI * 2;

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// deterministic PRNG (mulberry32)
let rs = 12345;
function rnd() {
  rs = (rs + 0x6d2b79f5) | 0;
  let t = rs;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Harmony: Dm9 - Bbmaj9 - Fmaj9 - Cmaj9 (2 bars each)
const CHORDS = [
  { root: 50, ivs: [0, 3, 7, 10, 14], k808: 26 }, // D
  { root: 46, ivs: [0, 4, 7, 11, 14], k808: 22 }, // Bb
  { root: 53, ivs: [0, 4, 7, 11, 14], k808: 29 }, // F
  { root: 48, ivs: [0, 4, 7, 11, 16], k808: 24 }, // C
];
const ARP_PAT = [0, 1, 2, 3, 4, 3, 2, 1];
// Memphis-style cowbell motif (D Dorian flavour)
const MOTIF = [74, 77, 81, 79, 77, 76, 74, 69];
// Synthetic formant "vocal chop" vowels: [centre Hz, gain, Q]
const VOWELS = {
  a: [[730, 1.0, 9], [1090, 0.5, 10], [2440, 0.25, 12]],
  o: [[570, 1.0, 9], [840, 0.45, 10], [2410, 0.2, 12]],
};

function sectionOf(bar) {
  if (bar < 6) return 'intro';
  if (bar < 18) return 'drop1';
  if (bar < 26) return 'break';
  if (bar < 40) return 'drop2';
  return 'outro';
}

// ---------- buses ----------
const scBus = new Float64Array(N);     // pads, arps, stabs (sidechained)
const dry = new Float64Array(N);       // 808, drums, cowbell, rumble, risers
const revSend = new Float64Array(N);
const delSend = new Float64Array(N);
const duck = new Float64Array(N).fill(1);
const kickIdx = [];

function put(bus, i, v, rA, dA) {
  if (i < 0 || i >= N) return;
  bus[i] += v;
  if (rA) revSend[i] += v * rA;
  if (dA) delSend[i] += v * dA;
}

// ---------- voices ----------
function pad(t0, dur, notes, lvl) {
  const rel = 1.6;
  const i0 = Math.round(t0 * SR);
  const n = Math.round((dur + rel) * SR);
  for (const m of notes) {
    const f = mtof(m);
    const fA = f * 1.0035, fB = f * 0.9965, fC = f * 2;
    let pA = rnd(), pB = rnd(), pC = 0;
    let lp = 0;
    for (let j = 0; j < n; j++) {
      const i = i0 + j;
      if (i >= N) break;
      const t = j / SR;
      pA += fA / SR; pB += fB / SR; pC += fC / SR;
      const sawA = 2 * (pA - Math.floor(pA)) - 1;
      const sawB = 2 * (pB - Math.floor(pB)) - 1;
      const shimmer = Math.sin(TAU * pC) * (0.5 + 0.5 * Math.sin(TAU * 0.23 * t + m));
      const x = 0.35 * (sawA + sawB) + shimmer * 0.35;
      const fc = 700 + 1800 * Math.min(1, t / 4);
      lp += (1 - Math.exp(-TAU * fc / SR)) * (x - lp);
      const env = Math.min(1, t / 0.8) * (t < dur ? 1 : Math.exp(-(t - dur) / 0.45));
      put(scBus, i, lp * env * lvl, 0.38, 0);
    }
  }
}

function arp(t0, midi, lvl) {
  const f = mtof(midi);
  const i0 = Math.round(t0 * SR);
  const n = Math.round(0.5 * SR);
  let p = 0;
  for (let j = 0; j < n; j++) {
    const i = i0 + j;
    if (i >= N) break;
    const t = j / SR;
    p += f / SR;
    const sine = Math.sin(TAU * p);
    const tri = (2 / Math.PI) * Math.asin(Math.sin(TAU * 2 * p));
    const env = (1 - Math.exp(-t / 0.002)) * Math.exp(-t / 0.13);
    put(scBus, i, (0.7 * sine + 0.3 * tri) * env * lvl, 0.42, 0.5);
  }
}

function kick808(t0, midi, len, lvl) {
  const f = mtof(midi);
  const i0 = Math.round(t0 * SR);
  const n = Math.round(len * SR);
  let p = 0;
  for (let j = 0; j < n; j++) {
    const i = i0 + j;
    if (i >= N) break;
    const t = j / SR;
    const fr = f * (1 + 1.6 * Math.exp(-t / 0.03)); // pitch drop
    p += fr / SR;
    const env = (1 - Math.exp(-t / 0.0015)) * Math.exp(-t / 0.42);
    const s = Math.sin(TAU * p);
    const sat = Math.tanh(2.6 * s) / Math.tanh(2.6); // distorted 808
    dry[i] += sat * env * lvl;
  }
  kickIdx.push(i0);
}

function clap(t0, lvl) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(0.3 * SR);
  const aLo = 1 - Math.exp(-TAU * 900 / SR);
  const aMid = 1 - Math.exp(-TAU * 2400 / SR);
  let lpA = 0, lpB = 0;
  for (let j = 0; j < n; j++) {
    const i = i0 + j;
    if (i >= N) break;
    const t = j / SR;
    const x = rnd() * 2 - 1;
    lpA += aLo * (x - lpA);
    const hp = x - lpA;
    lpB += aMid * (hp - lpB);
    const burst = t < 0.03 ? Math.exp(-(t % 0.011) / 0.003) : 0;
    const tail = Math.exp(-t / 0.11);
    const env = 0.6 * burst + 0.45 * tail;
    put(dry, i, lpB * env * lvl, 0.12, 0);
  }
}

function hat(t0, lvl, decay, rA) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(decay * 6 * SR);
  const a = 1 - Math.exp(-TAU * 7000 / SR);
  let lp = 0;
  for (let j = 0; j < n; j++) {
    const i = i0 + j;
    if (i >= N) break;
    const t = j / SR;
    const x = rnd() * 2 - 1;
    lp += a * (x - lp);
    put(dry, i, (x - lp) * Math.exp(-t / decay) * lvl, rA, 0);
  }
}

function cowbell(t0, midi, lvl, dA) {
  const f = mtof(midi);
  const i0 = Math.round(t0 * SR);
  const n = Math.round(0.45 * SR);
  for (let j = 0; j < n; j++) {
    const i = i0 + j;
    if (i >= N) break;
    const t = j / SR;
    const ph = TAU * f * t;
    const sq = Math.sin(ph) + Math.sin(3 * ph) / 3 + Math.sin(5 * ph) / 5 + Math.sin(7 * ph) / 7;
    const ph2 = TAU * f * 1.504 * t;
    const sq2 = Math.sin(ph2) + Math.sin(3 * ph2) / 3;
    const env = (1 - Math.exp(-t / 0.0012)) * Math.exp(-t / 0.085);
    put(dry, i, (0.7 * sq + 0.45 * sq2) * env * lvl, 0.12, dA);
  }
}

function bandpass(src, fc, Q) {
  const w0 = TAU * fc / SR;
  const alpha = Math.sin(w0) / (2 * Q);
  const cw = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = alpha / a0, b2 = -alpha / a0;
  const a1 = -2 * cw / a0, a2 = (1 - alpha) / a0;
  const y = new Float64Array(src.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let j = 0; j < src.length; j++) {
    const x = src[j];
    const yy = b0 * x + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = yy;
    y[j] = yy;
  }
  return y;
}

function stab(t0, midi, vowel, lvl) {
  const dur = 0.55;
  const n = Math.round(dur * SR);
  const i0 = Math.round(t0 * SR);
  const f = mtof(midi);
  const raw = new Float64Array(n);
  let p = 0;
  for (let j = 0; j < n; j++) {
    const t = j / SR;
    p += f / SR;
    const saw = 2 * (p - Math.floor(p)) - 1;
    raw[j] = saw * Math.min(1, t / 0.006) * Math.exp(-t / 0.16);
  }
  const out = new Float64Array(n);
  for (const [fc, g, Q] of VOWELS[vowel]) {
    const y = bandpass(raw, fc, Q);
    for (let j = 0; j < n; j++) out[j] += y[j] * g;
  }
  for (let j = 0; j < n; j++) put(scBus, i0 + j, out[j] * lvl, 0.5, 0.3);
}

function riser(t0, t1, lvl, up) {
  const i0 = Math.round(t0 * SR);
  const len = Math.round((t1 - t0) * SR);
  let lp = 0, low = 0;
  for (let j = 0; j < len; j++) {
    const i = i0 + j;
    if (i >= N) break;
    const p = j / len;
    const fc = up ? 180 * Math.pow(14000 / 180, p) : 14000 * Math.pow(180 / 14000, p);
    const x = rnd() * 2 - 1;
    lp += (1 - Math.exp(-TAU * fc / SR)) * (x - lp);
    low += 0.035 * (lp - low);
    const env = up ? Math.pow(p, 1.6) : Math.pow(1 - p, 1.2);
    put(dry, i, (lp - low) * 1.8 * env * lvl, 0.25, 0);
  }
}

// Black-hole rumble: wobbling sub + low noise, follows the section gain
function sectionGain(t) {
  let g;
  if (t < 6 * BAR) g = 0.3 + 0.2 * (t / (6 * BAR));
  else if (t < 18 * BAR) g = 0.5;
  else if (t < 26 * BAR) g = 0.85;
  else if (t < 40 * BAR) g = 0.65;
  else g = 0.5;
  return g * Math.min(1, (DUR - t) / 10);
}
function rumble() {
  let ph = 0, lpn = 0;
  for (let i = 0; i < N; i++) {
    const t = i / SR;
    const wob = 1 + 0.02 * Math.sin(TAU * 0.31 * t);
    ph += (27.5 * wob) / SR;
    const sub = Math.tanh(1.6 * Math.sin(TAU * ph)) / Math.tanh(1.6);
    lpn += 0.017 * (rnd() * 2 - 1 - lpn);
    const amp = sectionGain(t) * (0.75 + 0.25 * Math.sin(TAU * 0.13 * t));
    dry[i] += amp * (0.5 * sub + 1.6 * lpn);
  }
}

// ---------- composition ----------
// Pads: one chord every 2 bars
for (let bar = 0; bar * BAR < DUR; bar += 2) {
  const c = CHORDS[(bar / 2) % 4];
  const sec = sectionOf(bar);
  const lvl = sec === 'break' ? 0.11 : 0.085;
  pad(bar * BAR, 2 * BAR, c.ivs.map((iv) => c.root + iv), lvl);
}

// Risers / sweeps
riser(0, 6 * BAR, 0.22, true);            // intro sweep into drop 1
riser(18 * BAR, 19 * BAR, 0.25, false);   // breakdown downsweep (event horizon)
riser(24 * BAR, 26 * BAR, 0.35, true);    // build into drop 2

rumble();

// Step grid (16th notes)
const TOTAL_STEPS = Math.floor(DUR / STEP);
let arpK = 0, cowK = 0, stabK = 0;
for (let s = 0; s < TOTAL_STEPS; s++) {
  const bar = Math.floor(s / 16);
  const st = s % 16;
  const t = s * STEP;
  const sec = sectionOf(bar);
  const ch = CHORDS[Math.floor(bar / 2) % 4];
  const drops = sec === 'drop1' || sec === 'drop2';
  const hard = sec === 'drop2';

  // 808 (half-time, sparse, glide-y)
  if (drops) {
    const isA = bar % 2 === 0;
    const hits = isA ? [0, 10] : [0, 3, 11];
    if (hits.includes(st)) kick808(t, ch.k808, 1.2, hard ? 1.0 : 0.85);
    if (hard && st === 6 && bar % 4 === 1) kick808(t, ch.k808, 0.9, 0.7);
  }
  if (sec === 'outro' && bar === 40 && st === 0) kick808(t, ch.k808, 1.6, 0.7);

  // Clap / snare on 2 and 4
  if (drops && (st === 4 || st === 12)) clap(t, hard ? 0.6 : 0.5);

  // Hats: 8ths, open hat ghost, 1/64 and 1/32 rolls
  if (drops) {
    const rollBar = bar % 4 === 3;
    if (st % 2 === 0 && !(st === 12 && rollBar)) hat(t, 0.16 + 0.06 * rnd(), 0.03, 0.05);
    if (st === 6) hat(t, 0.1, 0.12, 0.12);
    if (st === 14) {
      for (let k = 0; k < 4; k++) hat(t + k * STEP / 4, 0.1 + 0.05 * k / 3, 0.02, 0.03);
    }
    if (st === 12 && rollBar) {
      for (let k = 0; k < 8; k++) hat(t + k * STEP / 2, 0.08 + 0.06 * rnd(), 0.02, 0.05);
    }
  }

  // Memphis cowbell melody
  if (drops) {
    const steps = hard ? [0, 2, 3, 6, 8, 10, 11, 14] : [0, 3, 6, 8, 10, 14];
    if (steps.includes(st)) {
      cowbell(t, MOTIF[cowK % 8], hard ? 0.24 : 0.2, 0.35);
      cowK++;
    }
  }
  if (sec === 'break' && (st === 0 || st === 8)) {
    cowbell(t, MOTIF[cowK % 8], 0.11, 0.4);
    cowK++;
  }

  // Vocal-chop formant stabs
  if (sec === 'drop1' && bar % 4 === 2 && (st === 0 || st === 6)) {
    stab(t, ch.root + 12, stabK++ % 2 ? 'o' : 'a', 0.35);
  }
  if (sec === 'drop2' && bar % 2 === 0 && (st === 0 || st === 10)) {
    stab(t, ch.root + 12, stabK++ % 2 ? 'o' : 'a', 0.4);
  }

  // Arps: 8ths in the breakdown, 16ths (quiet) in drop 2
  if (sec === 'break' && st % 2 === 0) {
    arp(t, ch.root + 12 + ch.ivs[ARP_PAT[arpK % 8]], 0.16);
    arpK++;
  }
  if (sec === 'drop2' && st % 2 === 1) {
    arp(t, ch.root + 12 + ch.ivs[ARP_PAT[arpK % 8]], 0.07);
    arpK++;
  }
}

// ---------- sidechain: pump pads/arps/stabs on every 808 hit ----------
{
  const DEPTH = 0.7;
  const WIN = Math.round(0.28 * SR);
  const TAUS = 0.1 * SR;
  for (const k of kickIdx) {
    for (let j = 0; j < WIN; j++) {
      const i = k + j;
      if (i >= N) break;
      duck[i] *= 1 - DEPTH * Math.exp(-j / TAUS);
    }
  }
}

// ---------- effects ----------
function reverb(src) {
  const combLens = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const apLens = [556, 441, 341, 225];
  const outs = [new Float64Array(N), new Float64Array(N)];
  for (let ch = 0; ch < 2; ch++) {
    const off = ch * 23;
    const out = outs[ch];
    const combs = combLens.map((d) => ({ b: new Float64Array(d + off), i: 0, s: 0 }));
    const aps = apLens.map((d) => ({ b: new Float64Array(d + off), i: 0 }));
    for (let n = 0; n < N; n++) {
      const x = src[n] * 0.02;
      let acc = 0;
      for (const c of combs) {
        const y = c.b[c.i];
        c.s = y * 0.62 + c.s * 0.38;
        c.b[c.i] = x + c.s * 0.84;
        c.i = (c.i + 1) % c.b.length;
        acc += y;
      }
      let v = acc * 0.125;
      for (const a of aps) {
        const y = a.b[a.i];
        a.b[a.i] = v + y * 0.5;
        a.i = (a.i + 1) % a.b.length;
        v = y - v;
      }
      out[n] = v;
    }
  }
  return outs;
}

function delay(src) {
  const D = Math.round(BEAT * 0.75 * SR);   // dotted 8th
  const D2 = Math.round(BEAT * 0.375 * SR); // right-channel tap
  const line = new Float64Array(N);
  const L = new Float64Array(N), R = new Float64Array(N);
  const a = 1 - Math.exp(-TAU * 3000 / SR);
  let lp = 0;
  for (let n = 0; n < N; n++) {
    const back = n >= D ? line[n - D] : 0;
    lp += a * (back - lp);
    line[n] = src[n] + lp * 0.45;
    L[n] = line[n];
    R[n] = n >= D2 ? line[n - D2] * 0.8 : 0;
  }
  return [L, R];
}

// sidechain-ducked bus is applied in the master mix below
const [revL, revR] = reverb(revSend);
const [delL, delR] = delay(delSend);

const outL = new Float64Array(N);
const outR = new Float64Array(N);
for (let n = 0; n < N; n++) {
  const sc = scBus[n] * duck[n];
  outL[n] = dry[n] + sc + 0.55 * revL[n] + 0.45 * delL[n];
  outR[n] = dry[n] + sc + 0.55 * revR[n] + 0.45 * delR[n];
}

// DC removal (~10 Hz one-pole highpass)
function dcBlock(x) {
  let px = 0, py = 0;
  for (let n = 0; n < x.length; n++) {
    const xin = x[n];
    const y = xin - px + 0.9994 * py;
    px = xin; py = y; x[n] = y;
  }
}
dcBlock(outL);
dcBlock(outR);

// Fades against clicks
const FADE_IN = Math.round(0.05 * SR);
const FADE_OUT = Math.round(2.0 * SR);
for (const x of [outL, outR]) {
  for (let n = 0; n < FADE_IN && n < N; n++) x[n] *= n / FADE_IN;
  for (let n = N - FADE_OUT; n < N; n++) x[n] *= (N - n) / FADE_OUT;
}

// Soft clip, then peak-normalize to -1 dBFS (no clipping possible afterwards)
for (const x of [outL, outR]) {
  for (let n = 0; n < N; n++) x[n] = Math.tanh(1.25 * x[n]);
}
let peak = 0;
for (let n = 0; n < N; n++) {
  peak = Math.max(peak, Math.abs(outL[n]), Math.abs(outR[n]));
}
if (!(peak > 0)) throw new Error('silent render');
const gain = Math.pow(10, -1 / 20) / peak;

// ---------- WAV writer (16 bit PCM, stereo) ----------
function q16(v) {
  return Math.max(-32767, Math.min(32767, Math.round(v * gain * 32767)));
}
{
  const dataBytes = N * 4;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);          // PCM
  buf.writeUInt16LE(2, 22);          // stereo
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);     // byte rate
  buf.writeUInt16LE(4, 32);          // block align
  buf.writeUInt16LE(16, 34);         // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  let o = 44;
  for (let n = 0; n < N; n++) {
    buf.writeInt16LE(q16(outL[n]), o);
    buf.writeInt16LE(q16(outR[n]), o + 2);
    o += 4;
  }
  fs.writeFileSync(path.join(OUT_DIR, 'track.wav'), buf);
}

const meta = {
  title: 'Event Horizon Aura Protocol',
  bpm: BPM,
  key: 'D minor (Dorian / Phrygian colour)',
  description:
    'Spherical aura space phonk: a Memphis cowbell motif, distorted gliding 808s and shimmering pads over a black-hole rumble. Cold founder energy at 4 a.m.',
  author: 'Claude Haiku 5.5',
};
fs.writeFileSync(path.join(OUT_DIR, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');

console.log('track.wav written:', N, 'frames,', (N / SR).toFixed(1), 's, peak normalized to -1 dBFS');
