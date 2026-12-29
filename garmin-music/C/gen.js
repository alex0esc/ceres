'use strict';
/*
 * SPHERICAL AURA SPACE PHONK — "EVENT HORIZON CAP TABLE"
 * Pure Node.js synthesis. No samples, no network, no deps.
 * Everything (oscillators, filters, noise, reverb, delay, sidechain,
 * saturation) is generated in this file.
 */
const fs = require('fs');
const path = require('path');

/* ---------------------------------------------------------------- */
/* constants                                                        */
/* ---------------------------------------------------------------- */
const SR = 44100;
const BPM = 138;
const SPB = 60 / BPM;          // seconds per beat
const BAR = SPB * 4;           // seconds per bar
const S16 = SPB / 4;           // sixteenth note
const TOTAL_BARS = 44;
const TAIL = 1.8;
const DUR = TOTAL_BARS * BAR + TAIL;
const N = Math.ceil(DUR * SR);
const TAU = Math.PI * 2;
const SQ2 = Math.SQRT2;

/* section map (bars) */
const SEC = {
  intro:  [0, 8],
  build1: [8, 10],
  drop1:  [10, 18],
  brk:    [18, 24],
  build2: [24, 26],
  drop2:  [26, 38],
  outro:  [38, 44]
};

/* ---------------------------------------------------------------- */
/* deterministic PRNG                                               */
/* ---------------------------------------------------------------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rngNoise = mulberry32(0x9E3779B1);
const rngMusic = mulberry32(0x51ED2701);
const rngShim = mulberry32(0x0BADF00D);
function noise() { return rngNoise() * 2 - 1; }

/* ---------------------------------------------------------------- */
/* small helpers                                                    */
/* ---------------------------------------------------------------- */
function midi2f(m) { return 440 * Math.pow(2, (m - 69) / 12); }
function barT(b) { return b * BAR; }
function stepT(b, s) { return b * BAR + s * S16; }
function smoothstep(x) { if (x <= 0) return 0; if (x >= 1) return 1; return x * x * (3 - 2 * x); }
function clamp(x, a, b) { return x < a ? a : (x > b ? b : x); }

function polyblep(t, dt) {
  if (dt <= 0) return 0;
  if (t < dt) { t /= dt; return t + t - t * t - 1; }
  if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
  return 0;
}
function sawOsc(ph, dt) { return 2 * ph - 1 - polyblep(ph, dt); }
function sqOsc(ph, dt) {
  let v = ph < 0.5 ? 1 : -1;
  v -= 2 * polyblep(ph, dt);
  let t2 = ph - 0.5; if (t2 < 0) t2 += 1;
  v += 2 * polyblep(t2, dt);
  return v * 0.6;
}

/* fast sine lookup (phase 0..1) */
const SINE_N = 4096;
const sineTab = new Float32Array(SINE_N + 1);
for (let i = 0; i <= SINE_N; i++) sineTab[i] = Math.sin((TAU * i) / SINE_N);
function sinT(ph) {
  const x = ph * SINE_N;
  const i = x | 0;
  const f = x - i;
  return sineTab[i] + (sineTab[i + 1] - sineTab[i]) * f;
}

/* ---------------------------------------------------------------- */
/* filter: TPT state variable filter, cutoff via lookup table       */
/* ---------------------------------------------------------------- */
const GT_MIN = 10, GT_MAX = 21000, GT_N = 2048;
const gtab = new Float32Array(GT_N + 2);
for (let i = 0; i <= GT_N + 1; i++) {
  const f = GT_MIN * Math.pow(GT_MAX / GT_MIN, i / GT_N);
  gtab[i] = Math.tan(Math.PI * Math.min(f, SR * 0.49) / SR);
}
const GT_STEP = Math.log(GT_MAX / GT_MIN) / GT_N;
function gAt(f) {
  f = f < GT_MIN ? GT_MIN : (f > GT_MAX ? GT_MAX : f);
  const x = Math.log(f / GT_MIN) / GT_STEP;
  const i = x | 0;
  const fr = x - i;
  const a = gtab[i], b = gtab[i + 1];
  return a + (b - a) * fr;
}
function makeSVF() {
  let ic1 = 0, ic2 = 0;
  return {
    lp(x, f, q) {
      const g = gAt(f), k = 1 / q;
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      const v3 = x - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
      return v2;
    },
    bp(x, f, q) {
      const g = gAt(f), k = 1 / q;
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      const v3 = x - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
      return v1;
    },
    hp(x, f, q) {
      const g = gAt(f), k = 1 / q;
      const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
      const v3 = x - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
      return x - k * v1 - v2;
    }
  };
}

/* ---------------------------------------------------------------- */
/* buses                                                            */
/* ---------------------------------------------------------------- */
function mkBus() { return { L: new Float32Array(N), R: new Float32Array(N) }; }
const busKick = mkBus();
const busDrums = mkBus();
const busBass = mkBus();
const busMusic = mkBus();
const busStab = mkBus();
const busFx = mkBus();

/* pan helpers (constant power, centre = unity) */
function panLR(pan) {
  const p = (clamp(pan, -1, 1) + 1) * 0.5;
  return [Math.sqrt(1 - p) * SQ2, Math.sqrt(p) * SQ2];
}

/* ---------------------------------------------------------------- */
/* harmony                                                          */
/* ---------------------------------------------------------------- */
const CH = {
  Fm7:  { pad: [53, 56, 60, 63], root: 29, arp: [77, 80, 84, 87] },
  DbM7: { pad: [49, 53, 56, 60], root: 25, arp: [73, 77, 80, 84] },
  EbM7: { pad: [51, 55, 58, 62], root: 27, arp: [75, 79, 82, 86] },
  AbM7: { pad: [56, 60, 63, 67], root: 32, arp: [80, 84, 87, 91] }
};
const PROG = ['Fm7', 'Fm7', 'DbM7', 'EbM7'];

/* cowbell motifs — 16th grid, F minor pentatonic */
const CB_A = [[0, 77], [3, 77], [6, 80], [8, 77], [10, 84], [12, 80], [14, 77]];
const CB_B = [[0, 77], [2, 79], [4, 82], [6, 80], [8, 77], [11, 84], [13, 80], [14, 79]];
const STAB_STEPS = [2, 6, 10, 14];

/* ---------------------------------------------------------------- */
/* voice: wide detuned pad                                          */
/* ---------------------------------------------------------------- */
const PAD_DET = [[-11, -0.66], [-4, -0.27], [4, 0.29], [11, 0.68]];

function padChord(t0, dur, notes, gain, o) {
  o = o || {};
  const atk = o.atk !== undefined ? o.atk : 0.5;
  const rel = o.rel !== undefined ? o.rel : 1.2;
  const cut0 = o.cut0 !== undefined ? o.cut0 : 300;
  const cut1 = o.cut1 !== undefined ? o.cut1 : 1800;
  const cutSus = o.cutSus !== undefined ? o.cutSus : 1100;
  const lfoR = o.lfoR !== undefined ? o.lfoR : 0.09;
  const lfoA = o.lfoA !== undefined ? o.lfoA : 0.28;
  const bus = o.bus || busMusic;
  const L = bus.L, R = bus.R;
  const i0 = Math.round(t0 * SR);
  const total = Math.round((dur + rel) * SR);
  const per = gain / Math.max(1, notes.length);
  const BLK = 8;
  const qi = 1 / 0.85;

  for (let ni = 0; ni < notes.length; ni++) {
    const f0 = midi2f(notes[ni]);
    for (let kk = 0; kk < 4; kk++) {
      const freq = f0 * Math.pow(2, PAD_DET[kk][0] / 1200);
      const pl = panLR(PAD_DET[kk][1]);
      const gl = pl[0], gr = pl[1];
      let ph = (kk * 0.271 + ni * 0.137 + 0.05) % 1;
      const phs = kk * 1.7 + ni * 0.9;
      let ic1 = 0, ic2 = 0;
      for (let base = 0; base < total; base += BLK) {
        const t = base / SR;
        let e;
        if (t < atk) e = smoothstep(t / atk);
        else if (t < dur) e = 1;
        else {
          const r = (t - dur) / rel;
          if (r >= 1) break;
          e = 1 - smoothstep(r);
        }
        const ce = 1 - Math.exp(-t / 0.9);
        let cut = cut0 + (cut1 - cut0) * ce;
        if (t > dur * 0.65) {
          const m = Math.min(1, (t - dur * 0.65) / Math.max(0.001, dur * 0.35));
          cut += (cutSus - cut) * m;
        }
        cut *= 1 + lfoA * Math.sin(TAU * lfoR * t + phs);
        const g = gAt(cut);
        const a1 = 1 / (1 + g * (g + qi)), a2 = g * a1, a3 = g * a2;
        const inc = (freq * (1 + 0.0022 * Math.sin(TAU * (0.16 + kk * 0.037) * t + phs))) / SR;
        const amp = e * (0.72 + 0.28 * Math.sin(TAU * 0.053 * t + phs)) * per * 0.42;
        const nb = Math.min(BLK, total - base);
        for (let j = 0; j < nb; j++) {
          const idx = i0 + base + j;
          if (idx >= N) break;
          ph += inc; if (ph >= 1) ph -= 1;
          let x = 2 * ph - 1;
          if (ph < inc) { const u = ph / inc; x -= u + u - u * u - 1; }
          else if (ph > 1 - inc) { const u = (ph - 1) / inc; x -= u * u + u + u + 1; }
          const v3 = x - ic2;
          const v1 = a1 * ic1 + a2 * v3;
          const v2 = ic2 + a2 * ic1 + a3 * v3;
          ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
          const v = v2 * amp;
          L[idx] += v * gl;
          R[idx] += v * gr;
        }
      }
    }
  }
}

/* ---------------------------------------------------------------- */
/* voice: glassy pluck (arp)                                        */
/* ---------------------------------------------------------------- */
function pluck(t0, midi, gain, pan, decay) {
  const i0 = Math.round(t0 * SR);
  const tau = decay || 0.11;
  const n = Math.round(Math.min(1.2, tau * 6) * SR);
  const f = midi2f(midi);
  const pl = panLR(pan);
  const gl = pl[0], gr = pl[1];
  const inc = f / SR;
  const kEnv = Math.exp(-1 / (tau * SR));
  let env = 1;
  let ph = 0;
  let ic1 = 0, ic2 = 0;
  const qi = 1 / 0.7;
  const BLK = 16;
  for (let base = 0; base < n; base += BLK) {
    const t = base / SR;
    const g = gAt(1800 + 7000 * Math.exp(-t / 0.05));
    const a1 = 1 / (1 + g * (g + qi)), a2 = g * a1, a3 = g * a2;
    const nb = Math.min(BLK, n - base);
    for (let j = 0; j < nb; j++) {
      const idx = i0 + base + j;
      if (idx >= N) break;
      ph += inc; if (ph >= 1) ph -= 1;
      let p2 = ph + ph; if (p2 >= 1) p2 -= 1;
      let x = sinT(ph) + 0.30 * sinT(p2);
      const v3 = x - ic2;
      const v1 = a1 * ic1 + a2 * v3;
      const v2 = ic2 + a2 * ic1 + a3 * v3;
      ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
      const v = v2 * env * gain;
      env *= kEnv;
      busMusic.L[idx] += v * gl;
      busMusic.R[idx] += v * gr;
    }
  }
}

/* ---------------------------------------------------------------- */
/* voice: FM shimmer bell                                           */
/* ---------------------------------------------------------------- */
function bell(t0, midi, gain, pan) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(2.6 * SR);
  const f = midi2f(midi);
  const pl = panLR(pan);
  const gl = pl[0], gr = pl[1];
  let ph = 0, mph = 0;
  let idxI = 2.6, env = 1;
  const kI = Math.exp(-1 / (0.30 * SR));
  const kE = Math.exp(-1 / (0.62 * SR));
  const inc = f / SR, minc = (f * 2.01) / SR;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const m = sinT(mph) * idxI;
    idxI *= kI;
    mph += minc; if (mph >= 1) mph -= 1;
    ph += inc; if (ph >= 1) ph -= 1;
    let p = ph + m * 0.15915494;
    if (p < 0) p += 1; else if (p >= 1) p -= 1;
    const x = sinT(p);
    const v = x * env * gain;
    env *= kE;
    busMusic.L[idx] += v * gl;
    busMusic.R[idx] += v * gr;
  }
}

/* ---------------------------------------------------------------- */
/* recurring "aura" theme — the signature hook                      */
/* ---------------------------------------------------------------- */
const THEME = [[0, 84], [1.5, 87], [2.5, 80], [4, 84], [5.5, 79], [6.5, 77]];
function theme(t0, gain, oct) {
  for (let k = 0; k < THEME.length; k++) {
    const beat = THEME[k][0];
    const n = THEME[k][1] + oct;
    const t = t0 + beat * SPB;
    bell(t, n, 0.085 * gain, (k % 2 ? 0.36 : -0.36));
    pluck(t, n, 0.060 * gain, (k % 2 ? 0.46 : -0.46), 0.17);
  }
}

/* ---------------------------------------------------------------- */
/* voice: Memphis cowbell                                           */
/* ---------------------------------------------------------------- */
function cowbell(t0, midi, gain, pan, len) {
  const i0 = Math.round(t0 * SR);
  const dur = len || 0.34;
  const n = Math.round(dur * SR);
  const f = midi2f(midi);
  const [gl, gr] = panLR(pan);
  const bp = makeSVF();
  let ph1 = 0, ph2 = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    const bend = 1 + 0.16 * Math.exp(-t / 0.007);
    const i1 = (f * bend) / SR, i2 = (f * 1.4815 * bend) / SR;
    ph1 += i1; if (ph1 >= 1) ph1 -= 1;
    ph2 += i2; if (ph2 >= 1) ph2 -= 1;
    const s1 = ph1 < 0.5 ? 1 : -1;
    const s2 = ph2 < 0.5 ? 1 : -1;
    let x = s1 * 0.62 + s2 * 0.42;
    x = bp.bp(x, 1150 * (1 + 0.35 * Math.exp(-t / 0.02)), 2.0);
    const env = Math.exp(-t / 0.085) * (1 - Math.exp(-t / 0.0015));
    const v = Math.tanh(x * 1.4) * env * gain * 1.15;
    busMusic.L[idx] += v * gl;
    busMusic.R[idx] += v * gr;
  }
}

/* ---------------------------------------------------------------- */
/* drums                                                            */
/* ---------------------------------------------------------------- */
function kick(t0, gain, opt) {
  opt = opt || {};
  const i0 = Math.round(t0 * SR);
  const n = Math.round(0.55 * SR);
  const f0 = opt.f0 || 46, fTop = opt.fTop || 118, ptau = opt.ptau || 0.028;
  const atau = opt.atau || 0.13;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    const f = f0 + fTop * Math.exp(-t / ptau);
    ph += f / SR; if (ph >= 1) ph -= 1;
    let x = sinT(ph);
    const clk = i < 220 ? noise() * Math.exp(-t / 0.0022) : 0;
    const env = Math.exp(-t / atau) * (1 - Math.exp(-t / 0.0006));
    let y = Math.tanh((x * 1.35 + clk * 0.75) * 2.1) / Math.tanh(2.1);
    const v = y * env * gain;
    busKick.L[idx] += v * 0.98;
    busKick.R[idx] += v * 0.98;
  }
}

function clap(t0, gain) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(0.38 * SR);
  const bp = makeSVF(), hp = makeSVF();
  const offs = [0, 0.0095, 0.0195, 0.031];
  const amps = [1.0, 0.82, 0.64, 0.52];
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    let env = 0;
    for (let k = 0; k < 4; k++) {
      const d = t - offs[k];
      if (d >= 0) env += amps[k] * Math.exp(-d / (k === 3 ? 0.105 : 0.011));
    }
    let x = noise();
    x = bp.bp(x, 1450, 1.7);
    x = hp.hp(x, 620, 0.7);
    const v = x * env * gain * 0.55;
    busDrums.L[idx] += v * 0.92;
    busDrums.R[idx] += v * 0.92;
  }
}

function snare(t0, gain, pan) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(0.30 * SR);
  const bp = makeSVF(), hp = makeSVF();
  const [gl, gr] = panLR(pan || 0);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    ph += (186 + 40 * Math.exp(-t / 0.01)) / SR; if (ph >= 1) ph -= 1;
    const tone = sinT(ph) * Math.exp(-t / 0.045) * 0.55;
    let x = noise();
    x = bp.bp(x, 2300, 1.3);
    x = hp.hp(x, 1400, 0.7);
    const env = Math.exp(-t / 0.085) * (1 - Math.exp(-t / 0.001));
    const v = (x * 0.8 + tone) * env * gain;
    busDrums.L[idx] += v * gl;
    busDrums.R[idx] += v * gr;
  }
}

function hat(t0, gain, open) {
  const i0 = Math.round(t0 * SR);
  const tau = open ? 0.10 : 0.020;
  const n = Math.round((open ? 0.34 : 0.10) * SR);
  const hp1 = makeSVF(), hp2 = makeSVF();
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    let x = noise();
    x = hp1.hp(x, 6600, 0.8);
    x = hp2.hp(x, 4200, 0.7);
    const env = Math.exp(-t / tau) * (1 - Math.exp(-t / 0.0007));
    const v = x * env * gain * 0.95;
    busDrums.L[idx] += v * 0.78;
    busDrums.R[idx] += v * 0.88;
  }
}

/* ---------------------------------------------------------------- */
/* voice: sliding 808 sub                                          */
/* ---------------------------------------------------------------- */
function sub808(t0, dur, midi, gain, startMidi, glideTime) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(dur * SR);
  const fT = midi2f(midi);
  const fS = midi2f(startMidi !== undefined ? startMidi : midi);
  const gt = glideTime !== undefined ? glideTime : 0;
  const rel = Math.min(0.07, dur * 0.35);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    let f;
    if (gt > 0 && t < gt) f = fS * Math.pow(fT / fS, t / gt);
    else f = fT;
    f *= 1 + 0.05 * Math.exp(-t / 0.014);
    ph += f / SR; if (ph >= 1) ph -= 1;
    let p2 = ph + ph; if (p2 >= 1) p2 -= 1;
    let x = sinT(ph) + 0.13 * sinT(p2);
    const atk = 1 - Math.exp(-t / 0.0035);
    const dec = 0.58 + 0.42 * Math.exp(-t / 0.30);
    let env = atk * dec;
    const tr = dur - t;
    if (tr < rel) env *= Math.max(0, tr / rel);
    const y = Math.tanh(x * 2.0) / Math.tanh(2.0);
    const v = y * env * gain;
    busBass.L[idx] += v * 0.72;
    busBass.R[idx] += v * 0.72;
  }
}

/* ---------------------------------------------------------------- */
/* voice: formant "vocal chop" stab (no samples, pure synthesis)    */
/* ---------------------------------------------------------------- */
const VOW = {
  ah: [730, 1090, 2440],
  oh: [430, 820, 2700],
  oo: [300, 870, 2240],
  ee: [270, 2290, 3010],
  eh: [530, 1840, 2480],
  uh: [640, 1190, 2390]
};

function formantStab(t0, midi, gain, pan, va, vb, dur, atk) {
  dur = dur || 0.26;
  atk = atk || 0.006;
  const i0 = Math.round(t0 * SR);
  const n = Math.round(dur * SR);
  const f = midi2f(midi);
  const [gl, gr] = panLR(pan);
  const A = VOW[va] || VOW.ah, B = VOW[vb] || VOW.oh;
  const b1 = makeSVF(), b2 = makeSVF(), b3 = makeSVF();
  const lp = makeSVF();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    const morph = Math.min(1, t / (dur * 0.85));
    const f1 = A[0] + (B[0] - A[0]) * morph;
    const f2 = A[1] + (B[1] - A[1]) * morph;
    const f3 = A[2] + (B[2] - A[2]) * morph;
    const vib = 1 + 0.0045 * Math.sin(TAU * 5.4 * t);
    const drift = 1 - 0.045 * Math.min(1, t / 0.3);
    const inc = (f * vib * drift) / SR;
    ph += inc; if (ph >= 1) ph -= 1;
    const src = sqOsc(ph, inc) + noise() * 0.10;
    const y = b1.bp(src, f1, 4.0) * 1.0 +
              b2.bp(src, f2, 5.0) * 0.62 +
              b3.bp(src, f3, 6.0) * 0.34;
    let env = (1 - Math.exp(-t / atk)) * Math.exp(-t / (dur * 0.34));
    env *= 0.85 + 0.15 * Math.sin(TAU * 11 * t);
    const v = lp.lp(y * env, 5200, 0.7) * gain * 0.42;
    busStab.L[idx] += v * gl;
    busStab.R[idx] += v * gr;
  }
}

/* ---------------------------------------------------------------- */
/* fx: riser / sweep / reverse swell / impact / rumble              */
/* ---------------------------------------------------------------- */
function riser(t0, dur, gain) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(dur * SR);
  const bp = makeSVF();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const u = i / n;
    const cut = 320 * Math.pow(26, u);
    let x = bp.bp(noise(), cut, 2.6);
    const f = 98 * Math.pow(9, u);
    const inc = f / SR;
    ph += inc; if (ph >= 1) ph -= 1;
    const s = sawOsc(ph, inc) * 0.22;
    const amp = Math.pow(u, 2.1);
    const trem = 0.75 + 0.25 * Math.sin(TAU * (3 + 22 * u * u) * (i / SR));
    const v = (x * 0.85 + s) * amp * trem * gain;
    busFx.L[idx] += v * 0.72;
    busFx.R[idx] += v * 0.72;
  }
}

function sweep(t0, dur, gain, f0, f1) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(dur * SR);
  const bp = makeSVF();
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const u = i / n;
    const cut = f0 * Math.pow(f1 / f0, u * u * (3 - 2 * u));
    let x = bp.bp(noise(), cut, 3.2);
    const amp = Math.pow(u, 1.7) * (1 - Math.pow(u, 8));
    const v = x * amp * gain;
    busFx.L[idx] += v * 0.7;
    busFx.R[idx] += v * 0.7;
  }
}

function swell(t0, dur, gain) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(dur * SR);
  const hp = makeSVF();
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const u = i / n;
    const cut = 1200 + 7200 * u;
    let x = hp.hp(noise(), cut, 0.8);
    const amp = Math.pow(u, 2.6);
    const v = x * amp * gain;
    busFx.L[idx] += v * 0.7;
    busFx.R[idx] += v * 0.7;
  }
}

function impact(t0, gain, long) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round((long ? 3.2 : 2.2) * SR);
  const lp = makeSVF();
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    const f = 28 + 78 * Math.exp(-t / 0.11);
    ph += f / SR; if (ph >= 1) ph -= 1;
    const boom = sinT(ph) * Math.exp(-t / (long ? 0.62 : 0.42));
    const nz = lp.lp(noise(), 1300 * Math.exp(-t / 0.35) + 140, 0.7) * Math.exp(-t / 0.30) * 0.55;
    const v = Math.tanh((boom + nz) * 1.6) * gain;
    busFx.L[idx] += v * 0.75;
    busFx.R[idx] += v * 0.75;
  }
}

function rumble(t0, dur, gain) {
  const i0 = Math.round(t0 * SR);
  const n = Math.round(dur * SR);
  const lp = makeSVF(), lp2 = makeSVF();
  let ph = 0, br = 0;
  for (let i = 0; i < n; i++) {
    const idx = i0 + i;
    if (idx >= N) break;
    const t = i / SR;
    const am = 0.55 + 0.45 * Math.sin(TAU * 0.047 * t + 1.1);
    const f = 31 + 1.6 * Math.sin(TAU * 0.019 * t);
    ph += f / SR; if (ph >= 1) ph -= 1;
    br = br * 0.995 + noise() * 0.005;
    const sub = sinT(ph);
    const body = lp.lp(br * 12, 140, 0.7);
    const v = (sub * 0.72 + lp2.lp(body, 260, 0.7) * 0.5) * am * gain;
    const fade = Math.min(1, t / 1.6);
    busFx.L[idx] += v * fade * 0.6;
    busFx.R[idx] += v * fade * 0.6;
  }
}

/* ================================================================ */
/* ARRANGEMENT                                                      */
/* ================================================================ */
const ARP_SEQ = [0, 2, 1, 3, 2, 1, 3, 2, 0, 2, 1, 3, 3, 1, 2, 0];
const kickTimes = [];
function kickHit(t, g, o) { kickTimes.push(t); kick(t, g, o); }

/* ---------------------------- INTRO ----------------------------- */
const INTRO_CH = ['Fm7', 'DbM7', 'AbM7', 'EbM7'];
for (let b = 0; b < 8; b += 2) {
  const ch = CH[INTRO_CH[b / 2]];
  padChord(barT(b), 2 * BAR - 0.06, ch.pad, 0.30, {
    atk: 1.0, rel: 1.6,
    cut0: 190, cut1: 380 + b * 130, cutSus: 340 + b * 120,
    lfoR: 0.055, lfoA: 0.30
  });
}
rumble(0, 10.5 * BAR, 0.17);
sweep(0, 8 * BAR, 0.13, 170, 6800);

for (let b = 2; b < 8; b++) {
  const pool = [77, 80, 84, 87, 89, 91];
  const cnt = b < 5 ? 2 : 3;
  for (let k = 0; k < cnt; k++) {
    const s = Math.floor(rngShim() * 16);
    const nn = pool[Math.floor(rngShim() * pool.length)];
    bell(stepT(b, s), nn + 12, 0.075 * (0.45 + b / 11), rngShim() * 1.6 - 0.8);
  }
}
for (let b = 4; b < 8; b++) {
  const ch = CH[INTRO_CH[Math.floor(b / 2)]];
  for (let s = 0; s < 16; s++) {
    const n = ch.arp[ARP_SEQ[s]] + (s % 8 === 6 ? 12 : 0);
    pluck(stepT(b, s), n, 0.062 + 0.014 * (b - 4), (s % 2 ? 0.45 : -0.45), 0.10);
  }
}
for (let s = 0; s < 16; s++) hat(stepT(7, s), 0.07 + 0.06 * (s / 16), false);
theme(barT(4), 0.9, 0);
riser(barT(6), 2 * BAR, 0.28);
swell(barT(8) - 0.6, 0.6, 0.30);

/* --------------------------- BUILD 1 ---------------------------- */
for (let b = 8; b < 10; b++) {
  padChord(barT(b), BAR - 0.02, CH.Fm7.pad, 0.30, {
    atk: 0.12, rel: 0.5,
    cut0: 700, cut1: 2400 + (b - 8) * 1400, cutSus: 2100,
    lfoR: 0.25, lfoA: 0.30
  });
}
riser(barT(8), 2 * BAR, 0.34);
for (let i = 0; i < 16; i++) {
  snare(barT(8) + i * (BAR / 16), 0.10 + 0.10 * (i / 16), i % 2 ? 0.2 : -0.2);
}
for (let i = 0; i < 32; i++) {
  snare(barT(9) + i * (BAR / 32), 0.20 + 0.30 * (i / 32), i % 2 ? 0.25 : -0.25);
}
for (let s = 0; s < 16; s++) hat(stepT(9, s), 0.09 + 0.09 * (s / 16), false);
for (let s = 0; s < 16; s++) {
  pluck(stepT(8, s), CH.Fm7.arp[ARP_SEQ[s]] + 12, 0.030 + 0.035 * (s / 16), s % 2 ? 0.5 : -0.5, 0.09);
  pluck(stepT(9, s), CH.Fm7.arp[ARP_SEQ[s]] + 12, 0.055 + 0.085 * (s / 16), s % 2 ? 0.5 : -0.5, 0.09);
}
swell(barT(10) - 0.65, 0.65, 0.32);
sub808(stepT(9, 12), 0.9 * SPB, 29, 0.40, 41, 0.18);
impact(barT(10), 0.55);

/* --------------------------- DROPS ------------------------------ */
function dropSection(b0, b1, hard) {
  for (let b = b0; b < b1; b++) {
    const ch = CH[PROG[(b - b0) % 4]];
    const last = (b === b1 - 1);

    padChord(barT(b), BAR * 0.94, ch.pad, 0.22, {
      atk: 0.10, rel: 0.45,
      cut0: 900, cut1: 2600, cutSus: 1900,
      lfoR: 0.23, lfoA: 0.22
    });
    if (b % 2 === 0) {
      padChord(barT(b), 2 * BAR - 0.04, ch.pad.map(n => n + 12), 0.10, {
        atk: 0.7, rel: 1.4,
        cut0: 1400, cut1: 4200, cutSus: 3000,
        lfoR: 0.09, lfoA: 0.30
      });
    }

    sub808(stepT(b, 0), 1.4 * SPB, ch.root, 0.66);
    sub808(stepT(b, 7), 0.35 * SPB, ch.root, 0.40);
    sub808(stepT(b, 10), 0.55 * SPB, ch.root + 12, 0.44);
    sub808(stepT(b, 13), 0.6 * SPB, ch.root, 0.52, ch.root + 2, 0.10);
    if (hard && b % 4 === 3) sub808(stepT(b, 15), 0.30 * SPB, ch.root + 7, 0.35);

    const kicks = hard ? [0, 7, 10, 14] : [0, 7, 10];
    for (const s of kicks) kickHit(stepT(b, s), s === 0 ? 0.92 : 0.70, {});
    clap(stepT(b, 4), 0.62);
    clap(stepT(b, 12), 0.66);
    if (hard) {
      snare(stepT(b, 4), 0.24, 0.10);
      snare(stepT(b, 12), 0.26, -0.10);
    }

    for (let s = 0; s < 16; s++) {
      hat(stepT(b, s), (s % 4 === 2) ? 0.36 : 0.23, false);
      if (hard && s % 2 === 1) hat(stepT(b, s), 0.14, false);
    }
    hat(stepT(b, 14), 0.28, true);

    const motif = (b % 2 === 0) ? CB_A : CB_B;
    for (const mv of motif) {
      cowbell(stepT(b, mv[0]), mv[1], 0.25, -0.12);
      if (hard) cowbell(stepT(b, mv[0]), mv[1] + 12, 0.10, 0.24);
    }

    for (let k = 0; k < STAB_STEPS.length; k++) {
      const n = ch.pad[(k % 2) + 1] + 12;
      const va = (k % 2 === 0) ? 'ah' : 'ee';
      const vb = (k % 2 === 0) ? 'oh' : 'ah';
      formantStab(stepT(b, STAB_STEPS[k]), n, 0.58, (k % 2 ? 0.35 : -0.35), va, vb, 0.24, 0.006);
    }
    if (hard && b % 2 === 1) {
      formantStab(stepT(b, 15), ch.pad[2] + 12, 0.34, 0.15, 'oo', 'ah', 0.16, 0.004);
    }

    for (let s = 0; s < 16; s++) {
      const n = ch.arp[ARP_SEQ[s]] + (s % 8 === 3 ? 12 : 0);
      pluck(stepT(b, s), n, (s % 4 === 0) ? 0.115 : 0.075, (s % 2 ? 0.50 : -0.50), 0.085);
    }

    if (last) {
      for (let i = 0; i < 16; i++) {
        snare(barT(b) + i * (BAR / 16), 0.13 + 0.24 * (i / 16), i % 2 ? 0.3 : -0.3);
      }
      riser(barT(b) + BAR * 0.5, BAR * 0.5, 0.22);
    }
  }
}

dropSection(10, 18, false);
theme(barT(12), 0.50, 12);
theme(barT(16), 0.55, 12);

/* ------------------------- BREAKDOWN ---------------------------- */
const BRK_CH = [['Fm7', 2], ['AbM7', 2], ['EbM7', 2]];
let bbrk = 18;
for (const entry of BRK_CH) {
  padChord(barT(bbrk), entry[1] * BAR - 0.05, CH[entry[0]].pad, 0.34, {
    atk: 1.2, rel: 2.0,
    cut0: 500, cut1: 3000, cutSus: 2200,
    lfoR: 0.06, lfoA: 0.35
  });
  bbrk += entry[1];
}
rumble(barT(18), 6 * BAR, 0.21);
for (let b = 18; b < 24; b++) {
  const pool = [89, 91, 94, 96];
  for (let k = 0; k < 3; k++) {
    const s = Math.floor(rngShim() * 16);
    bell(stepT(b, s), pool[Math.floor(rngShim() * pool.length)], 0.075, rngShim() * 1.7 - 0.85);
  }
}
theme(barT(19), 1.0, 0);
formantStab(barT(18) + 0.25, 65, 0.34, -0.30, 'oh', 'ah', 1.8, 0.50);
formantStab(barT(20) + 0.25, 68, 0.31, 0.30, 'ah', 'oo', 1.8, 0.50);
formantStab(barT(22) + 0.25, 63, 0.29, -0.20, 'oo', 'ee', 1.6, 0.50);
for (let b = 18; b < 23; b++) {
  const ch = (b < 20) ? CH.Fm7 : (b < 22 ? CH.AbM7 : CH.EbM7);
  for (let s = 0; s < 16; s += 2) {
    pluck(stepT(b, s), ch.arp[ARP_SEQ[s]] + 12, 0.062, (s % 4 ? 0.55 : -0.55), 0.16);
  }
}
for (let b = 22; b < 24; b++) {
  kickHit(barT(b), 0.52, {});
  sub808(barT(b), 1.6 * SPB, CH.EbM7.root, 0.45);
  hat(stepT(b, 4), 0.14, false);
  hat(stepT(b, 12), 0.14, false);
  cowbell(stepT(b, 8), 77, 0.13, -0.1);
}
riser(barT(23), BAR, 0.24);

/* --------------------------- BUILD 2 ---------------------------- */
for (let b = 24; b < 26; b++) {
  padChord(barT(b), BAR - 0.02, CH.Fm7.pad, 0.32, {
    atk: 0.10, rel: 0.5,
    cut0: 800, cut1: 2800 + (b - 24) * 1600, cutSus: 2400,
    lfoR: 0.30, lfoA: 0.32
  });
}
riser(barT(24), 2 * BAR, 0.36);
for (let i = 0; i < 16; i++) {
  snare(barT(24) + i * (BAR / 16), 0.12 + 0.12 * (i / 16), i % 2 ? 0.2 : -0.2);
}
for (let i = 0; i < 32; i++) {
  snare(barT(25) + i * (BAR / 32), 0.24 + 0.34 * (i / 32), i % 2 ? 0.25 : -0.25);
}
for (let s = 0; s < 16; s++) hat(stepT(25, s), 0.10 + 0.10 * (s / 16), false);
for (let s = 0; s < 16; s++) {
  pluck(stepT(24, s), CH.Fm7.arp[ARP_SEQ[s]] + 12, 0.035 + 0.040 * (s / 16), s % 2 ? 0.5 : -0.5, 0.09);
  pluck(stepT(25, s), CH.Fm7.arp[ARP_SEQ[s]] + 12, 0.060 + 0.090 * (s / 16), s % 2 ? 0.5 : -0.5, 0.09);
}
for (let s = 0; s < 16; s += 2) {
  formantStab(stepT(25, s), 68 + (s % 4 === 0 ? 0 : 3), 0.22, (s % 4 ? 0.4 : -0.4), 'ee', 'ah', 0.12, 0.004);
}
sub808(stepT(25, 8), 0.5 * SPB, 29, 0.42);
sub808(stepT(25, 12), 0.9 * SPB, 29, 0.46, 41, 0.20);
swell(barT(26) - 0.7, 0.7, 0.34);
impact(barT(26), 0.62, true);

/* --------------------------- DROP 2 ----------------------------- */
dropSection(26, 38, true);
impact(barT(30), 0.45);
theme(barT(30), 0.55, 12);
theme(barT(34), 0.55, 12);
impact(barT(34), 0.45);
riser(barT(33), BAR, 0.20);

/* --------------------------- OUTRO ------------------------------ */
for (let b = 38; b < 40; b++) {
  padChord(barT(b), BAR * 0.98, CH.Fm7.pad, 0.28, {
    atk: 0.3, rel: 1.0,
    cut0: 700, cut1: 2200, cutSus: 1500,
    lfoR: 0.12, lfoA: 0.30
  });
  kickHit(barT(b), 0.48, {});
  sub808(barT(b), 1.5 * SPB, 29, 0.40);
  cowbell(stepT(b, 0), 77, 0.13, -0.12);
  cowbell(stepT(b, 6), 80, 0.10, 0.12);
  hat(stepT(b, 4), 0.10, false);
  hat(stepT(b, 12), 0.10, false);
}
padChord(barT(40), 2 * BAR, CH.DbM7.pad, 0.30, {
  atk: 0.9, rel: 2.6, cut0: 600, cut1: 2400, cutSus: 1300, lfoR: 0.07, lfoA: 0.32
});
padChord(barT(42), 2 * BAR + 0.4, CH.Fm7.pad, 0.30, {
  atk: 0.7, rel: 2.8, cut0: 500, cut1: 2000, cutSus: 1100, lfoR: 0.06, lfoA: 0.30
});
impact(barT(40), 0.42, true);
theme(barT(40), 0.85, 0);
rumble(barT(38), 6 * BAR, 0.15);
for (let b = 40; b < 44; b++) {
  const pool = [89, 91, 94, 96, 99];
  for (let k = 0; k < 2; k++) {
    const s = Math.floor(rngShim() * 16);
    bell(stepT(b, s), pool[Math.floor(rngShim() * pool.length)], 0.062 * (1 - (b - 40) / 6), rngShim() * 1.7 - 0.85);
  }
}

/* ================================================================ */
/* SIDECHAIN                                                        */
/* ================================================================ */
const sc = new Float32Array(N).fill(1);
for (let k = 0; k < kickTimes.length; k++) {
  const i0 = Math.round(kickTimes[k] * SR);
  const len = Math.round(0.62 * SR);
  for (let i = 0; i < len; i++) {
    const idx = i0 + i;
    if (idx < 0) continue;
    if (idx >= N) break;
    const t = i / SR;
    const g = 1 - 0.55 * Math.exp(-t / 0.115);
    if (g < sc[idx]) sc[idx] = g;
  }
}

/* ================================================================ */
/* MIX + SENDS                                                      */
/* ================================================================ */
const masterL = new Float32Array(N);
const masterR = new Float32Array(N);
const revL = new Float32Array(N);
const revR = new Float32Array(N);
const delL = new Float32Array(N);
const delR = new Float32Array(N);

for (let i = 0; i < N; i++) {
  const s = sc[i];
  const sB = 1 - (1 - s) * 0.80;

  const kL = busKick.L[i] * 0.80, kR = busKick.R[i] * 0.80;
  const dL = busDrums.L[i] * 0.80, dR = busDrums.R[i] * 0.80;
  const bL = busBass.L[i] * 0.66 * sB, bR = busBass.R[i] * 0.66 * sB;
  const mL = busMusic.L[i] * 0.86 * s, mR = busMusic.R[i] * 0.86 * s;
  const tL = busStab.L[i] * 0.66 * s, tR = busStab.R[i] * 0.66 * s;
  const fL = busFx.L[i] * 0.62, fR = busFx.R[i] * 0.62;

  masterL[i] = kL + dL + bL + mL + tL + fL;
  masterR[i] = kR + dR + bR + mR + tR + fR;

  revL[i] = mL * 0.62 + tL * 0.62 + dL * 0.22 + fL * 0.42;
  revR[i] = mR * 0.62 + tR * 0.62 + dR * 0.22 + fR * 0.42;

  delL[i] = mL * 0.30 + tL * 0.48;
  delR[i] = mR * 0.30 + tR * 0.48;
}

/* keep the reverb / delay tails out of the sub range */
(function sendFilter() {
  const aL = makeSVF(), aR = makeSVF(), bL = makeSVF(), bR = makeSVF();
  for (let i = 0; i < N; i++) {
    revL[i] = aL.hp(revL[i], 270, 0.707);
    revR[i] = aR.hp(revR[i], 270, 0.707);
    delL[i] = bL.hp(delL[i], 340, 0.707);
    delR[i] = bR.hp(delR[i], 340, 0.707);
  }
})();

/* ================================================================ */
/* REVERB — freeverb style comb / allpass network                   */
/* ================================================================ */
function freeverb(inL, inR, outL, outR, wet) {
  const combT = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const apT = [556, 441, 341, 225];
  const SPREAD = 23;
  function mkCh(off) {
    const c = combT.map(d => ({ b: new Float32Array(d + off), i: 0, fs: 0 }));
    const a = apT.map(d => ({ b: new Float32Array(d + off), i: 0 }));
    return { c: c, a: a };
  }
  const chL = mkCh(0), chR = mkCh(SPREAD);
  const fb = 0.865, damp = 0.30;

  for (let n = 0; n < N; n++) {
    const xl = inL[n], xr = inR[n];
    let yl = 0, yr = 0;

    for (let k = 0; k < 8; k++) {
      const c = chL.c[k];
      const v = c.b[c.i];
      c.fs = v * (1 - damp) + c.fs * damp;
      c.b[c.i] = xl + c.fs * fb;
      c.i++; if (c.i >= c.b.length) c.i = 0;
      yl += v;
    }
    for (let k = 0; k < 8; k++) {
      const c = chR.c[k];
      const v = c.b[c.i];
      c.fs = v * (1 - damp) + c.fs * damp;
      c.b[c.i] = xr + c.fs * fb;
      c.i++; if (c.i >= c.b.length) c.i = 0;
      yr += v;
    }
    yl *= 0.125; yr *= 0.125;

    for (let k = 0; k < 4; k++) {
      const a = chL.a[k];
      const bo = a.b[a.i];
      const y = -yl + bo;
      a.b[a.i] = yl + bo * 0.5;
      a.i++; if (a.i >= a.b.length) a.i = 0;
      yl = y;
    }
    for (let k = 0; k < 4; k++) {
      const a = chR.a[k];
      const bo = a.b[a.i];
      const y = -yr + bo;
      a.b[a.i] = yr + bo * 0.5;
      a.i++; if (a.i >= a.b.length) a.i = 0;
      yr = y;
    }
    outL[n] += yl * wet;
    outR[n] += yr * wet;
  }
}
freeverb(revL, revR, masterL, masterR, 0.62);

/* ================================================================ */
/* PING-PONG DELAY (dotted 8th)                                     */
/* ================================================================ */
(function pingPong() {
  const d = Math.round(SPB * 0.75 * SR);
  const bL = new Float32Array(N);
  const bR = new Float32Array(N);
  let lpL = 0, lpR = 0;
  const WET = 0.42;
  for (let i = 0; i < N; i++) {
    const tL = i >= d ? bL[i - d] : 0;
    const tR = i >= d ? bR[i - d] : 0;
    lpL += (tL - lpL) * 0.42;
    lpR += (tR - lpR) * 0.42;
    const inL = delL[i], inR = delR[i];
    bL[i] = (inL + inR) * 0.5 + lpR * 0.46;
    bR[i] = lpL;
    masterL[i] += tL * WET;
    masterR[i] += tR * WET;
  }
})();

/* ================================================================ */
/* MASTER: soft clip, DC block, normalise, fades                    */
/* ================================================================ */
(function master() {
  const hpL = makeSVF(), hpR = makeSVF();
  const drive = 1.3;
  const dn = Math.tanh(drive);
  let shL = 0, shR = 0;
  const shA = Math.exp(-2 * Math.PI * 4800 / SR);
  const shelf = 0.30;

  for (let i = 0; i < N; i++) {
    let l = Math.tanh(masterL[i] * drive) / dn;
    let r = Math.tanh(masterR[i] * drive) / dn;
    shL = shL * shA + l * (1 - shA);
    shR = shR * shA + r * (1 - shA);
    l += (l - shL) * shelf;
    r += (r - shR) * shelf;
    masterL[i] = hpL.hp(l, 22, 0.707);
    masterR[i] = hpR.hp(r, 22, 0.707);
  }

  let peak = 0;
  for (let i = 0; i < N; i++) {
    const al = Math.abs(masterL[i]), ar = Math.abs(masterR[i]);
    if (al > peak) peak = al;
    if (ar > peak) peak = ar;
  }
  const target = Math.pow(10, -1 / 20);
  const gain = peak > 1e-9 ? target / peak : 1;

  const fadeIn = Math.round(0.010 * SR);
  const fadeOut = Math.round(3.2 * SR);
  const foStart = N - fadeOut;

  for (let i = 0; i < N; i++) {
    let g = gain;
    if (i < fadeIn) g *= smoothstep(i / fadeIn);
    if (i >= foStart) g *= 1 - smoothstep((i - foStart) / fadeOut);
    masterL[i] *= g;
    masterR[i] *= g;
  }

  /* soft safety limiter (transparent, catches anything above target) */
  for (let i = 0; i < N; i++) {
    const al = Math.abs(masterL[i]), ar = Math.abs(masterR[i]);
    if (al > target) masterL[i] = Math.sign(masterL[i]) * (target + (al - target) * 0.02);
    if (ar > target) masterR[i] = Math.sign(masterR[i]) * (target + (ar - target) * 0.02);
  }

  let p2 = 0, sq = 0;
  for (let i = 0; i < N; i++) {
    const al = Math.abs(masterL[i]), ar = Math.abs(masterR[i]);
    if (al > p2) p2 = al;
    if (ar > p2) p2 = ar;
    sq += masterL[i] * masterL[i] + masterR[i] * masterR[i];
  }
  const rms = Math.sqrt(sq / (2 * N));
  console.log('peak  : ' + (20 * Math.log10(p2)).toFixed(2) + ' dBFS');
  console.log('rms   : ' + (20 * Math.log10(rms)).toFixed(2) + ' dBFS');
})();

/* ================================================================ */
/* WAV (16 bit, stereo)                                             */
/* ================================================================ */
(function writeWav() {
  const bytes = 44 + N * 4;
  const buf = Buffer.alloc(bytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + N * 4, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(SR, 24);
  buf.writeUInt32LE(SR * 4, 28);
  buf.writeUInt16LE(4, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(N * 4, 40);

  let o = 44;
  for (let i = 0; i < N; i++) {
    const dL = (rngNoise() + rngNoise() - 1) * 0.5;
    const dR = (rngNoise() + rngNoise() - 1) * 0.5;
    let l = Math.round((masterL[i] + dL / 32768) * 32767);
    let r = Math.round((masterR[i] + dR / 32768) * 32767);
    if (l > 32767) l = 32767; else if (l < -32768) l = -32768;
    if (r > 32767) r = 32767; else if (r < -32768) r = -32768;
    buf.writeInt16LE(l, o);
    buf.writeInt16LE(r, o + 2);
    o += 4;
  }
  fs.writeFileSync(path.join(__dirname, 'track.wav'), buf);
  console.log('wrote track.wav  ' + (bytes / 1048576).toFixed(2) + ' MB  ' + (N / SR).toFixed(2) + ' s');
})();

fs.writeFileSync(path.join(__dirname, 'meta.json'), JSON.stringify({
  title: 'EVENT HORIZON CAP TABLE',
  bpm: BPM,
  key: 'F minor',
  description: 'A hypnotic Memphis-cowbell phonk ritual for a black-hole boardroom: sliding 808s, glassy aura pads, gold-and-cyan shimmer and synthetic formant vocal chops. Cold power and 4 a.m. founder discipline, engineered to farm aura at the event horizon.',
  author: 'DeepSeek V4.1 Flash'
}, null, 2) + '\n');

