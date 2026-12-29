'use strict';

const fs = require('fs');
const path = require('path');

// ============================================================================
// META & CONFIGURATION
// ============================================================================
const SAMPLE_RATE = 44100;
const BPM = 138;
const TOTAL_BARS = 48;
const BEATS_PER_BAR = 4;
const BEAT_SEC = 60 / BPM;
const BAR_SEC = BEAT_SEC * BEATS_PER_BAR;
const STEP_SEC = BEAT_SEC / 4; // 16th note
const TOTAL_SEC = TOTAL_BARS * BAR_SEC;
const TOTAL_SAMPLES = Math.floor(TOTAL_SEC * SAMPLE_RATE);

const META = {
  title: 'Apex Singularity',
  bpm: BPM,
  key: 'F# Minor',
  description:
    'Cold 4 AM founder discipline meets black-hole acoustics: gliding distorted 808s, Memphis cowbell hooks, and formant vocal chops inside shimmering spherical space pads.',
  author: 'Gemini Hydrogen',
};

// ============================================================================
// DETERMINISTIC SEEDED PRNG (Mulberry32)
// ============================================================================
function createPRNG(seed) {
  let state = seed >>> 0;
  return function rand() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rng = createPRNG(0x4a415256); // "JARV"

function randRange(min, max) {
  return min + (max - min) * rng();
}

function randBipolar() {
  return rng() * 2 - 1;
}

// ============================================================================
// MUSICAL PITCH HELPERS
// ============================================================================
const NOTE_MAP = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, Fb: 4, 'E#': 5, F: 5,
  'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11,
};

function noteToFreq(note) {
  const m = /^([A-G][#b]?)(-?\d+)$/.exec(note);
  if (!m || NOTE_MAP[m[1]] === undefined) throw new Error('Invalid note: ' + note);
  const midi = (parseInt(m[2], 10) + 1) * 12 + NOTE_MAP[m[1]];
  return 440 * Math.pow(2, (midi - 69) / 12);
}

// ============================================================================
// DSP PRIMITIVES: FILTERS, OSCILLATORS, SATURATION
// ============================================================================
class TptSvf {
  constructor() {
    this.ic1eq = 0;
    this.ic2eq = 0;
    this.g = 0;
    this.k = 1;
    this.a1 = 0;
    this.a2 = 0;
    this.a3 = 0;
    this.setParams(1000, 0.707);
  }

  setParams(freq, q) {
    const f = Math.max(15, Math.min(freq, SAMPLE_RATE * 0.45));
    const qClamped = Math.max(0.5, Math.min(q, 24));
    this.g = Math.tan((Math.PI * f) / SAMPLE_RATE);
    this.k = 1 / qClamped;
    this.a1 = 1 / (1 + this.g * (this.g + this.k));
    this.a2 = this.g * this.a1;
    this.a3 = this.g * this.a2;
  }

  process(v0, mode) {
    const v3 = v0 - this.ic2eq;
    const v1 = this.a1 * this.ic1eq + this.a2 * v3;
    const v2 = this.ic2eq + this.a2 * this.ic1eq + this.a3 * v3;
    this.ic1eq = 2 * v1 - this.ic1eq;
    this.ic2eq = 2 * v2 - this.ic2eq;
    if (mode === 'lp') return v2;
    if (mode === 'bp') return v1;
    if (mode === 'hp') return v0 - this.k * v1 - v2;
    return v2;
  }
}

class Biquad {
  constructor() {
    this.b0 = 1; this.b1 = 0; this.b2 = 0;
    this.a1 = 0; this.a2 = 0;
    this.z1 = 0; this.z2 = 0;
  }

  setFilter(type, freq, q, gainDb = 0) {
    const f = Math.max(15, Math.min(freq, SAMPLE_RATE * 0.48));
    const w0 = (2 * Math.PI * f) / SAMPLE_RATE;
    const cosW = Math.cos(w0);
    const sinW = Math.sin(w0);
    const alpha = sinW / (2 * Math.max(0.1, q));
    const A = Math.pow(10, gainDb / 40);

    let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;
    if (type === 'lp') {
      b0 = (1 - cosW) / 2; b1 = 1 - cosW; b2 = (1 - cosW) / 2;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
    } else if (type === 'hp') {
      b0 = (1 + cosW) / 2; b1 = -(1 + cosW); b2 = (1 + cosW) / 2;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
    } else if (type === 'bp') {
      b0 = alpha; b1 = 0; b2 = -alpha;
      a0 = 1 + alpha; a1 = -2 * cosW; a2 = 1 - alpha;
    } else if (type === 'peak') {
      b0 = 1 + alpha * A; b1 = -2 * cosW; b2 = 1 - alpha * A;
      a0 = 1 + alpha / A; a1 = -2 * cosW; a2 = 1 - alpha / A;
    } else if (type === 'lowshelf') {
      const sq = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) - (A - 1) * cosW + sq);
      b1 = 2 * A * ((A - 1) - (A + 1) * cosW);
      b2 = A * ((A + 1) - (A - 1) * cosW - sq);
      a0 = (A + 1) + (A - 1) * cosW + sq;
      a1 = -2 * ((A - 1) + (A + 1) * cosW);
      a2 = (A + 1) + (A - 1) * cosW - sq;
    } else if (type === 'highshelf') {
      const sq = 2 * Math.sqrt(A) * alpha;
      b0 = A * ((A + 1) + (A - 1) * cosW + sq);
      b1 = -2 * A * ((A - 1) + (A + 1) * cosW);
      b2 = A * ((A + 1) + (A - 1) * cosW - sq);
      a0 = (A + 1) - (A - 1) * cosW + sq;
      a1 = 2 * ((A - 1) - (A + 1) * cosW);
      a2 = (A + 1) - (A - 1) * cosW - sq;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  process(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

function polyBlep(t, dt) {
  if (t < dt) {
    const n = t / dt;
    return n + n - n * n - 1;
  } else if (t > 1 - dt) {
    const n = (t - 1) / dt;
    return n * n + n + n + 1;
  }
  return 0;
}

function blepSaw(phase, dt) {
  return 2 * phase - 1 - polyBlep(phase, dt);
}

function blepSquare(phase, dt) {
  let y = phase < 0.5 ? 1 : -1;
  y += polyBlep(phase, dt);
  y -= polyBlep((phase + 0.5) % 1, dt);
  return y;
}

function softClip(x, drive = 1) {
  const v = x * drive;
  return Math.tanh(v);
}

function asymSaturate(x, drive = 1.5, bias = 0.08) {
  const v = x * drive + bias;
  return Math.tanh(v) - Math.tanh(bias);
}

function panGains(pan) {
  // pan in [-1, 1], constant power
  const angle = ((pan + 1) * 0.5) * (Math.PI * 0.5);
  return [Math.cos(angle), Math.sin(angle)];
}

// ============================================================================
// STEREO STEM BUFFERS
// ============================================================================
function createStereoBuffer(length) {
  return { L: new Float32Array(length), R: new Float32Array(length) };
}

const busSub = createStereoBuffer(TOTAL_SAMPLES);      // 808 + Kick
const busDrums = createStereoBuffer(TOTAL_SAMPLES);    // Snare, Clap, Hats, Crash, Riser
const busCowbell = createStereoBuffer(TOTAL_SAMPLES);  // Memphis Cowbell
const busFormant = createStereoBuffer(TOTAL_SAMPLES);  // Vocal Chop Formant Stabs
const busPads = createStereoBuffer(TOTAL_SAMPLES);     // Spherical Pads + Black Hole Drone
const busArp = createStereoBuffer(TOTAL_SAMPLES);      // Space Arps + Telemetry Pings
const busReverbSend = createStereoBuffer(TOTAL_SAMPLES);

// Track trigger times for clean sidechain ducking
const kickTimesSec = [];
const snareTimesSec = [];

// ============================================================================
// DRUM & 808 SYNTHESIS
// ============================================================================
function renderKick(timeSec, vel = 1.0) {
  kickTimesSec.push(timeSec);
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.32 * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  const svf = new TptSvf();
  svf.setParams(4800, 0.7);
  let phase = 0;
  let noiseEnv = 1;

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    // Fast punchy pitch drop: 185Hz -> 48Hz
    const freq = 46 + 145 * Math.exp(-t / 0.022) + 420 * Math.exp(-t / 0.0028);
    phase += freq / SAMPLE_RATE;
    if (phase >= 1) phase -= 1;

    const bodyEnv = Math.exp(-t / 0.095) * (1 - Math.exp(-t / 0.0008));
    const body = Math.sin(2 * Math.PI * phase) * bodyEnv;

    // Transient beater click
    noiseEnv *= 0.985;
    const click = svf.process(randBipolar(), 'lp') * noiseEnv * Math.exp(-t / 0.004) * 0.45;

    const sample = softClip((body * 1.35 + click) * vel, 1.5) * 0.85;
    busSub.L[i] += sample;
    busSub.R[i] += sample;
  }
}

function renderSnareClap(timeSec, vel = 1.0, heavy = false) {
  snareTimesSec.push(timeSec);
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.45 * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  const bpSnare = new Biquad();
  bpSnare.setFilter('bp', 2100, 1.1);
  const hpClap = new Biquad();
  hpClap.setFilter('hp', 1100, 0.8);
  const bpClap = new Biquad();
  bpClap.setFilter('bp', 1750, 1.4);

  let phase1 = 0;
  let phase2 = 0;

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;

    // Punchy snare fundamental body
    const f1 = 165 + 180 * Math.exp(-t / 0.012);
    phase1 += f1 / SAMPLE_RATE;
    phase2 += (f1 * 1.58) / SAMPLE_RATE;
    const toneEnv = Math.exp(-t / 0.055);
    const tone = (Math.sin(2 * Math.PI * phase1) + 0.45 * Math.sin(2 * Math.PI * phase2)) * toneEnv;

    // Crisp noise burst
    const n = randBipolar();
    const snareNoise = bpSnare.process(n) * Math.exp(-t / 0.11);

    // Multi-burst clap texture (4 staggered micro-transients)
    let clapEnv = 0;
    const bursts = [0, 0.009, 0.019, 0.031];
    for (let b = 0; b < bursts.length; b++) {
      const dt = t - bursts[b];
      if (dt >= 0) {
        clapEnv += Math.exp(-dt / (b === 3 ? 0.095 : 0.014)) * (b === 3 ? 1.0 : 0.55);
      }
    }
    const clapL = bpClap.process(hpClap.process(randBipolar())) * clapEnv;
    const clapR = bpClap.process(hpClap.process(randBipolar())) * clapEnv;

    const monoCore = softClip((tone * 0.72 + snareNoise * 0.95) * vel, heavy ? 1.9 : 1.45) * 0.62;
    const wideClap = heavy ? 0.55 : 0.40;
    const outL = monoCore + clapL * wideClap * vel;
    const outR = monoCore + clapR * wideClap * vel;

    busDrums.L[i] += outL;
    busDrums.R[i] += outR;
    busReverbSend.L[i] += outL * 0.32;
    busReverbSend.R[i] += outR * 0.32;
  }
}

function renderHiHat(timeSec, vel = 0.6, open = false, pan = 0, pitchScale = 1.0) {
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const dur = open ? 0.38 : 0.065;
  const len = Math.floor(dur * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  const hp = new Biquad();
  hp.setFilter('hp', 7200 * pitchScale, 0.9);
  const peak = new Biquad();
  peak.setFilter('peak', 10500 * pitchScale, 1.5, 5);

  // Classic 6-oscillator metallic inharmonic cluster
  const baseFreqs = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
  const phases = new Float64Array(6);
  const [pL, pR] = panGains(pan);
  const decay = open ? 0.115 : 0.016;

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    let metal = 0;
    for (let k = 0; k < 6; k++) {
      phases[k] += (baseFreqs[k] * pitchScale) / SAMPLE_RATE;
      if (phases[k] >= 1) phases[k] -= 1;
      metal += phases[k] < 0.5 ? 1 : -1;
    }
    metal = metal * 0.14 + randBipolar() * 0.55;
    const filtered = peak.process(hp.process(metal));
    const env = Math.exp(-t / decay) * (1 - Math.exp(-t / 0.0004));
    const sig = filtered * env * vel * (open ? 0.44 : 0.40);

    busDrums.L[i] += sig * pL;
    busDrums.R[i] += sig * pR;
    if (open) {
      busReverbSend.L[i] += sig * pL * 0.28;
      busReverbSend.R[i] += sig * pR * 0.28;
    }
  }
}

function renderCrashOrImpact(timeSec, vel = 0.85, isImpact = false) {
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const dur = isImpact ? 2.8 : 1.9;
  const len = Math.floor(dur * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  const hp = new Biquad();
  hp.setFilter('hp', isImpact ? 45 : 4200, 0.7);
  const lp = new Biquad();
  lp.setFilter('lp', isImpact ? 2200 : 14500, 0.8);

  let subPhase = 0;
  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    if (isImpact) {
      const f = 34 + 78 * Math.exp(-t / 0.18);
      subPhase += f / SAMPLE_RATE;
      const subBoom = Math.sin(2 * Math.PI * subPhase) * Math.exp(-t / 0.75) * 0.75;
      const darkBlast = lp.process(hp.process(randBipolar())) * Math.exp(-t / 0.55) * 0.65;
      const sigL = softClip((subBoom + darkBlast * 0.9) * vel, 1.3) * 0.65;
      const sigR = softClip((subBoom + randBipolar() * 0.01 + darkBlast * 1.1) * vel, 1.3) * 0.65;
      busDrums.L[i] += sigL;
      busDrums.R[i] += sigR;
      busReverbSend.L[i] += sigL * 0.55;
      busReverbSend.R[i] += sigR * 0.55;
    } else {
      const nL = lp.process(hp.process(randBipolar())) * Math.exp(-t / 0.52);
      const nR = lp.process(hp.process(randBipolar())) * Math.exp(-t / 0.55);
      const sigL = nL * vel * 0.34;
      const sigR = nR * vel * 0.34;
      busDrums.L[i] += sigL;
      busDrums.R[i] += sigR;
      busReverbSend.L[i] += sigL * 0.55;
      busReverbSend.R[i] += sigR * 0.55;
    }
  }
}

function renderRiser(startSec, durSec, intensity = 1.0) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(durSec * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  const svfL = new TptSvf();
  const svfR = new TptSvf();
  let phaseA = 0;
  let phaseB = 0;

  for (let i = startIdx; i < endIdx; i++) {
    const p = (i - startIdx) / len; // 0..1
    const env = Math.pow(p, 2.2) * (1 - Math.pow(Math.max(0, (p - 0.96) / 0.04), 2));
    const sweepFreq = 140 * Math.pow(45, p); // 140Hz -> 6300Hz
    const q = 2.0 + p * 2.5;
    svfL.setParams(sweepFreq, q);
    svfR.setParams(sweepFreq * 1.03, q);

    // Rising turbine / orbital siren
    const toneFreq = 110 * Math.pow(6, p * p);
    phaseA += toneFreq / SAMPLE_RATE;
    phaseB += (toneFreq * 1.007) / SAMPLE_RATE;
    if (phaseA >= 1) phaseA -= 1;
    if (phaseB >= 1) phaseB -= 1;

    const siren = (blepSaw(phaseA, toneFreq / SAMPLE_RATE) + blepSaw(phaseB, toneFreq / SAMPLE_RATE)) * 0.22;
    const airL = svfL.process(randBipolar() * 0.65 + siren, 'bp') / q;
    const airR = svfR.process(randBipolar() * 0.65 - siren, 'bp') / q;

    const sigL = airL * env * intensity * 0.65;
    const sigR = airR * env * intensity * 0.65;
    busDrums.L[i] += sigL;
    busDrums.R[i] += sigR;
    busReverbSend.L[i] += sigL * 0.5;
    busReverbSend.R[i] += sigR * 0.5;
  }
}

// ============================================================================
// 808 GLIDING BASS ENGINE (MONO SUB + STEREO GRIT)
// ============================================================================
function render808Sequence(events, gritDrive = 2.6) {
  // events: [{ timeSec, durSec, freq, glideSec, vel }]
  const gritHp = new Biquad();
  gritHp.setFilter('hp', 140, 0.7);
  const gritLp = new Biquad();
  gritLp.setFilter('lp', 1800, 0.8);
  const subLp = new Biquad();
  subLp.setFilter('lp', 145, 0.7);

  let phase = 0;
  let currentFreq = events[0] ? events[0].freq : noteToFreq('F#1');

  for (let e = 0; e < events.length; e++) {
    const ev = events[e];
    const startIdx = Math.floor(ev.timeSec * SAMPLE_RATE);
    const endIdx = Math.min(TOTAL_SAMPLES, Math.floor((ev.timeSec + ev.durSec) * SAMPLE_RATE));
    if (startIdx >= TOTAL_SAMPLES) continue;

    const targetFreq = ev.freq;
    const glideSamples = Math.max(1, Math.floor((ev.glideSec || 0.008) * SAMPLE_RATE));
    const totalLen = endIdx - startIdx;
    const releaseSamples = Math.min(totalLen, Math.floor(0.055 * SAMPLE_RATE));

    for (let i = startIdx; i < endIdx; i++) {
      const localIdx = i - startIdx;
      const t = localIdx / SAMPLE_RATE;

      // Portamento glide
      if (localIdx < glideSamples) {
        const k = 1 - Math.exp(-5 / glideSamples);
        currentFreq += (targetFreq - currentFreq) * k;
      } else {
        currentFreq = targetFreq;
      }

      // 808 pitch thump transient on non-glided attacks
      const thump = ev.glideSec > 0.025 ? 0 : 75 * Math.exp(-t / 0.014);
      const instFreq = currentFreq + thump;
      phase += instFreq / SAMPLE_RATE;
      if (phase >= 1) phase -= 1;

      // Fundamental sine + subtle 2nd/3rd harmonic triangle warmth
      const sine = Math.sin(2 * Math.PI * phase);
      const tri = 1 - 4 * Math.abs(Math.round(phase - 0.25) - (phase - 0.25));
      const raw = sine * 0.85 + tri * 0.22;

      // Attack/Release envelope
      const attack = 1 - Math.exp(-t / 0.004);
      let rel = 1;
      const rem = endIdx - i;
      if (rem < releaseSamples) rel = rem / releaseSamples;
      const sustainDecay = Math.exp(-t / 1.45);
      const env = attack * rel * sustainDecay * ev.vel;

      // Clean sub below 145Hz (mono) + aggressive asymmetric Phonk grit above 140Hz (subtle stereo)
      const subMono = subLp.process(sine) * env * 0.92;
      const distorted = asymSaturate(raw * env, gritDrive, 0.14);
      const gritMid = gritLp.process(gritHp.process(distorted)) * 0.56;

      busSub.L[i] += subMono + gritMid * 0.95;
      busSub.R[i] += subMono + gritMid * 1.05;
    }
  }
}

// ============================================================================
// MEMPHIS PHONK COWBELL SYNTHESIZER
// ============================================================================
function renderCowbellNote(timeSec, freq, durSec = 0.26, vel = 0.8, pan = 0) {
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(durSec * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  // Classic TR-808 cowbell dual-square ratio (800 / 540 ≈ 1.4815)
  const f1 = freq;
  const f2 = freq * 1.4815;
  let p1 = 0;
  let p2 = 0;

  const bp = new Biquad();
  bp.setFilter('bp', freq * 1.45, 0.95);
  const peak = new Biquad();
  peak.setFilter('peak', freq * 2.1, 1.4, 6.5);
  const [pL, pR] = panGains(pan);

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const dt1 = f1 / SAMPLE_RATE;
    const dt2 = f2 / SAMPLE_RATE;
    p1 += dt1; if (p1 >= 1) p1 -= 1;
    p2 += dt2; if (p2 >= 1) p2 -= 1;

    const sq1 = blepSquare(p1, dt1);
    const sq2 = blepSquare(p2, dt2);
    const raw = (sq1 * 0.56 + sq2 * 0.44);

    // Classic two-stage cowbell envelope: snappy initial click + metallic body
    const env = (0.58 * Math.exp(-t / 0.018) + 0.42 * Math.exp(-t / 0.115)) * (1 - Math.exp(-t / 0.0006));
    const tone = peak.process(bp.process(raw));
    const sat = softClip(tone * env * 2.8, 1.85) * vel * 0.68;

    busCowbell.L[i] += sat * pL;
    busCowbell.R[i] += sat * pR;
    busReverbSend.L[i] += sat * pL * 0.38;
    busReverbSend.R[i] += sat * pR * 0.38;
  }
}

// ============================================================================
// SYNTHESIZED FORMANT "VOCAL-CHOP" STABS (NO SAMPLES)
// ============================================================================
const VOWEL_FORMANTS = {
  A: [[730, 9.0, 1.0], [1090, 10.5, 0.72], [2440, 12.0, 0.38]],
  E: [[530, 8.5, 1.0], [1840, 11.0, 0.65], [2480, 12.5, 0.35]],
  I: [[280, 8.0, 1.0], [2250, 12.0, 0.62], [2950, 13.0, 0.32]],
  O: [[540, 8.5, 1.0], [860, 10.0, 0.68], [2400, 12.0, 0.30]],
  U: [[320, 8.5, 1.0], [880, 10.0, 0.55], [2240, 12.0, 0.25]],
};

function renderFormantChop(timeSec, freq, durSec, vowel, vel = 0.7, pan = 0) {
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(durSec * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  const formants = VOWEL_FORMANTS[vowel] || VOWEL_FORMANTS.A;
  const f1L = new Biquad(); f1L.setFilter('bp', formants[0][0], formants[0][1]);
  const f2L = new Biquad(); f2L.setFilter('bp', formants[1][0], formants[1][1]);
  const f3L = new Biquad(); f3L.setFilter('bp', formants[2][0], formants[2][1]);
  const f1R = new Biquad(); f1R.setFilter('bp', formants[0][0] * 1.015, formants[0][1]);
  const f2R = new Biquad(); f2R.setFilter('bp', formants[1][0] * 0.985, formants[1][1]);
  const f3R = new Biquad(); f3R.setFilter('bp', formants[2][0] * 1.01, formants[2][1]);

  let pL = 0;
  let pR = 0.25;
  const [panL, panR] = panGains(pan);

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const normT = (i - startIdx) / len;

    // Slight pitch scoop-in + subtle vibrato
    const scoop = 1 - 0.08 * Math.exp(-t / 0.025);
    const vib = 1 + 0.004 * Math.sin(2 * Math.PI * 5.8 * t);
    const instFreq = freq * scoop * vib;

    const dtL = (instFreq * 0.996) / SAMPLE_RATE;
    const dtR = (instFreq * 1.004) / SAMPLE_RATE;
    pL += dtL; if (pL >= 1) pL -= 1;
    pR += dtR; if (pR >= 1) pR -= 1;

    const srcL = blepSaw(pL, dtL) + randBipolar() * 0.04;
    const srcR = blepSaw(pR, dtR) + randBipolar() * 0.04;

    const voxL = f1L.process(srcL) * formants[0][2] * 3.4 +
                 f2L.process(srcL) * formants[1][2] * 4.2 +
                 f3L.process(srcL) * formants[2][2] * 3.4;
    const voxR = f1R.process(srcR) * formants[0][2] * 3.4 +
                 f2R.process(srcR) * formants[1][2] * 4.2 +
                 f3R.process(srcR) * formants[2][2] * 3.4;

    const atk = 1 - Math.exp(-t / 0.012);
    const rel = normT > 0.72 ? 1 - (normT - 0.72) / 0.28 : 1;
    const env = atk * rel * vel * 0.58;

    const outL = softClip(voxL * env, 1.45) * panL;
    const outR = softClip(voxR * env, 1.45) * panR;
    busFormant.L[i] += outL;
    busFormant.R[i] += outR;
    busReverbSend.L[i] += outL * 0.65;
    busReverbSend.R[i] += outR * 0.65;
  }
}

// ============================================================================
// SPHERICAL AURA SPACE PADS & BLACK HOLE DRONE
// ============================================================================
function renderBlackHoleDrone() {
  const svfL = new TptSvf();
  const svfR = new TptSvf();
  const f0 = noteToFreq('F#1'); // 46.25 Hz
  let p1 = 0, p2 = 0.33, p3 = 0.67;

  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    const t = i / SAMPLE_RATE;
    const bar = t / BAR_SEC;

    // Loud in intro, breakdown, and outro; subtle gravitational floor in drops
    let sectionGain = 0.35;
    if (bar < 8) sectionGain = 0.55 + 0.3 * (bar / 8);
    else if (bar >= 8 && bar < 20) sectionGain = 0.14;
    else if (bar >= 20 && bar < 28) sectionGain = 0.68;
    else if (bar >= 28 && bar < 42) sectionGain = 0.12;
    else sectionGain = 0.62 * Math.max(0, 1 - (bar - 42) / 6);

    const lfo = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.11 * t);
    svfL.setParams(75 + lfo * 140, 1.6);
    svfR.setParams(82 + (1 - lfo) * 140, 1.6);

    p1 += f0 / SAMPLE_RATE; if (p1 >= 1) p1 -= 1;
    p2 += (f0 * 1.498) / SAMPLE_RATE; if (p2 >= 1) p2 -= 1;
    p3 += (f0 * 0.501) / SAMPLE_RATE; if (p3 >= 1) p3 -= 1;

    const rumbleL = svfL.process(randBipolar() * 0.8 + blepSaw(p2, f0 / SAMPLE_RATE) * 0.4, 'lp');
    const rumbleR = svfR.process(randBipolar() * 0.8 + blepSaw(p2, f0 / SAMPLE_RATE) * 0.4, 'lp');
    const subSin = Math.sin(2 * Math.PI * p1) * 0.45 + Math.sin(2 * Math.PI * p3) * 0.28;

    const fade = Math.min(1, t / 1.5);
    const outL = (subSin + rumbleL * 0.7) * sectionGain * fade * 0.32;
    const outR = (subSin + rumbleR * 0.7) * sectionGain * fade * 0.32;
    busPads.L[i] += outL;
    busPads.R[i] += outR;
  }
}

function renderSpacePadChord(startSec, durSec, notes, vel = 0.65, brightness = 1.0) {
  const startIdx = Math.floor(startSec * SAMPLE_RATE);
  const len = Math.floor(durSec * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  const detunes = [-0.011, -0.004, 0.0, 0.0045, 0.0115];
  const pans = [-0.85, -0.38, 0.0, 0.38, 0.85];
  const oscs = [];
  for (let n = 0; n < notes.length; n++) {
    const baseF = noteToFreq(notes[n]);
    for (let d = 0; d < detunes.length; d++) {
      const [gL, gR] = panGains(pans[d] * (n % 2 === 0 ? 1 : -1));
      oscs.push({
        freq: baseF * (1 + detunes[d]),
        phase: rng(),
        gL,
        gR,
      });
    }
  }

  const svfL = new TptSvf();
  const svfR = new TptSvf();
  const hpL = new Biquad(); hpL.setFilter('hp', 145, 0.7);
  const hpR = new Biquad(); hpR.setFilter('hp', 145, 0.7);
  const normScale = 1 / (notes.length * 2.2);

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const normT = (i - startIdx) / len;

    // Smooth cinematic swell envelope
    const atk = Math.min(1, t / 0.55);
    const rel = normT > 0.76 ? Math.max(0, 1 - (normT - 0.76) / 0.24) : 1;
    const env = atk * atk * rel * vel;

    // Slowly breathing cutoff
    const breath = 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.22 * t + startSec);
    const cutoff = (650 + breath * 1450) * brightness;
    svfL.setParams(cutoff, 0.85);
    svfR.setParams(cutoff * 1.04, 0.85);

    let sumL = 0;
    let sumR = 0;
    for (let o = 0; o < oscs.length; o++) {
      const osc = oscs[o];
      const dt = osc.freq / SAMPLE_RATE;
      osc.phase += dt;
      if (osc.phase >= 1) osc.phase -= 1;
      const w = blepSaw(osc.phase, dt);
      sumL += w * osc.gL;
      sumR += w * osc.gR;
    }

    const outL = hpL.process(svfL.process(sumL * normScale, 'lp')) * env * 0.42;
    const outR = hpR.process(svfR.process(sumR * normScale, 'lp')) * env * 0.42;

    busPads.L[i] += outL;
    busPads.R[i] += outR;
    busReverbSend.L[i] += outL * 0.65;
    busReverbSend.R[i] += outR * 0.65;
  }
}

// ============================================================================
// SPARKLING SPACE ARPEGGIO & JARVIS TELEMETRY PINGS
// ============================================================================
function renderSpaceArpNote(timeSec, freq, durSec = 0.28, vel = 0.55, pan = 0) {
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(durSec * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  let carP = 0;
  let modP = 0;
  const [pL, pR] = panGains(pan);

  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    const modEnv = Math.exp(-t / 0.045);
    const ampEnv = Math.exp(-t / (durSec * 0.38)) * (1 - Math.exp(-t / 0.0012));

    modP += (freq * 3.0) / SAMPLE_RATE;
    if (modP >= 1) modP -= 1;
    const mod = Math.sin(2 * Math.PI * modP) * modEnv * 1.65;

    carP += freq / SAMPLE_RATE;
    if (carP >= 1) carP -= 1;
    const sig = Math.sin(2 * Math.PI * carP + mod) * ampEnv * vel * 0.24;

    busArp.L[i] += sig * pL;
    busArp.R[i] += sig * pR;
    busReverbSend.L[i] += sig * pL * 0.62;
    busReverbSend.R[i] += sig * pR * 0.62;
  }
}

function renderTelemetryPing(timeSec, freq, pan = 0, vel = 0.35) {
  const startIdx = Math.floor(timeSec * SAMPLE_RATE);
  const len = Math.floor(0.22 * SAMPLE_RATE);
  const endIdx = Math.min(TOTAL_SAMPLES, startIdx + len);
  if (startIdx >= TOTAL_SAMPLES) return;

  let phase = 0;
  const [pL, pR] = panGains(pan);
  for (let i = startIdx; i < endIdx; i++) {
    const t = (i - startIdx) / SAMPLE_RATE;
    phase += freq / SAMPLE_RATE;
    const env = Math.exp(-t / 0.048) * (1 - Math.exp(-t / 0.0005));
    const sig = Math.sin(2 * Math.PI * phase) * env * vel * 0.22;
    busArp.L[i] += sig * pL;
    busArp.R[i] += sig * pR;
    busReverbSend.L[i] += sig * pL * 0.75;
    busReverbSend.R[i] += sig * pR * 0.75;
  }
}

// ============================================================================
// COMPOSITION & ARRANGEMENT (48 BARS @ 138 BPM = ~83.5s)
// ============================================================================
function composeTrack() {
  // 1. Black hole ambient drone across entire track
  renderBlackHoleDrone();

  // 2. Chord Progression (4-bar cycle)
  const chordProg = [
    ['F#2', 'C#3', 'E3', 'G#3', 'A3'],   // F#m9
    ['G2', 'D3', 'F#3', 'A3', 'B3'],     // Gmaj9 (Phrygian tension)
    ['B2', 'F#3', 'A3', 'C#4', 'D4'],    // Bm9
    ['C#3', 'G#3', 'B3', 'E#4', 'G4'],   // C#7alt
  ];

  for (let bar = 0; bar < TOTAL_BARS; bar++) {
    const barTime = bar * BAR_SEC;
    const chord = chordProg[bar % 4];

    // Pads play across Intro, Drop 1 (subtle), Breakdown (lush), Drop 2, Outro
    let padVel = 0.52;
    let bright = 1.0;
    if (bar < 8) {
      padVel = 0.45 + 0.35 * (bar / 8);
      bright = 0.65 + 0.65 * (bar / 8);
    } else if (bar >= 8 && bar < 20) {
      padVel = 0.42;
      bright = 0.95;
    } else if (bar >= 20 && bar < 28) {
      padVel = 0.68;
      bright = 0.75 + 0.65 * ((bar - 20) / 8);
    } else if (bar >= 28 && bar < 42) {
      padVel = 0.52;
      bright = 1.25;
    } else {
      padVel = 0.58 * Math.max(0.08, 1 - (bar - 42) / 6);
      bright = 0.95 - 0.5 * ((bar - 42) / 6);
    }
    renderSpacePadChord(barTime, BAR_SEC * 1.08, chord, padVel, bright);
  }

  // 3. Risers & Impacts
  renderCrashOrImpact(0.0, 0.75, true);                  // Intro boot boom
  renderRiser(5.5 * BAR_SEC, 2.35 * BAR_SEC, 0.85);      // Build into Drop 1 (silence gap last 0.15 bar)
  renderCrashOrImpact(8 * BAR_SEC, 0.95, false);         // Drop 1 Crash
  renderCrashOrImpact(20 * BAR_SEC, 1.0, true);          // Breakdown Black Hole Impact
  renderRiser(25.5 * BAR_SEC, 2.38 * BAR_SEC, 1.15);     // Build into Drop 2
  renderCrashOrImpact(28 * BAR_SEC, 1.05, false);        // Drop 2 Crash
  renderCrashOrImpact(28 * BAR_SEC, 0.75, true);         // Drop 2 Sub Slam
  renderCrashOrImpact(36 * BAR_SEC, 0.85, false);        // Drop 2 midpoint crash
  renderCrashOrImpact(42 * BAR_SEC, 0.9, true);          // Outro release boom

  // 4. Space Arpeggio & JARVIS Telemetry Pings
  const arpPatterns = [
    ['F#4', 'A4', 'C#5', 'E5', 'G#5', 'E5', 'C#5', 'A4'],
    ['G4', 'B4', 'D5', 'F#5', 'A5', 'F#5', 'D5', 'B4'],
    ['B4', 'D5', 'F#5', 'A5', 'C#6', 'A5', 'F#5', 'D5'],
    ['C#5', 'E#5', 'G#5', 'B5', 'G5', 'E#5', 'C#5', 'G#4'],
  ];

  for (let bar = 0; bar < TOTAL_BARS; bar++) {
    const isIntro = bar < 8;
    const isBreakdown = bar >= 20 && bar < 28;
    const isDrop2 = bar >= 28 && bar < 42;
    const isOutro = bar >= 42;

    const pat = arpPatterns[bar % 4];
    if (isIntro || isBreakdown || isDrop2 || isOutro) {
      const fadeOut = isOutro ? Math.max(0, 1 - (bar - 42) / 5.5) : 1.0;
      const baseVel = isBreakdown ? 0.68 : isDrop2 ? 0.48 : isIntro ? 0.35 + 0.25 * (bar / 8) : 0.55 * fadeOut;

      for (let step = 0; step < 16; step += 2) {
        if (isIntro && bar < 2 && step % 4 !== 0) continue;
        if (isOutro && bar >= 45 && step >= 8) continue;
        const note = pat[(step / 2) % pat.length];
        const pan = Math.sin((bar * 16 + step) * 0.45) * 0.72;
        renderSpaceArpNote(bar * BAR_SEC + step * STEP_SEC, noteToFreq(note), 0.34, baseVel, pan);
      }
    }

    // Telemetry radar pings in Intro, Breakdown, and Outro
    if ((isIntro && bar % 2 === 1) || (isBreakdown && bar % 2 === 0) || (isOutro && bar < 46)) {
      renderTelemetryPing(bar * BAR_SEC + 12 * STEP_SEC, noteToFreq('F#6'), -0.65, 0.32);
      renderTelemetryPing(bar * BAR_SEC + 14 * STEP_SEC, noteToFreq('C#6'), 0.65, 0.24);
    }
  }

  // 5. 808 Basslines (Drop 1: bars 8..20, Drop 2: bars 28..42)
  const bassEvents = [];
  function addDropBass(startBar, endBar, intense) {
    for (let bar = startBar; bar < endBar; bar++) {
      const bTime = bar * BAR_SEC;
      const phaseBar = (bar - startBar) % 4;

      if (phaseBar === 0) {
        bassEvents.push({ timeSec: bTime + 0 * STEP_SEC, durSec: 6 * STEP_SEC, freq: noteToFreq('F#1'), glideSec: 0.005, vel: 1.0 });
        bassEvents.push({ timeSec: bTime + 6 * STEP_SEC, durSec: 4 * STEP_SEC, freq: noteToFreq('F#1'), glideSec: 0.006, vel: 0.92 });
        bassEvents.push({ timeSec: bTime + 11 * STEP_SEC, durSec: 3 * STEP_SEC, freq: noteToFreq('A1'), glideSec: 0.045, vel: 0.95 });
        bassEvents.push({ timeSec: bTime + 14 * STEP_SEC, durSec: 2 * STEP_SEC, freq: noteToFreq('G1'), glideSec: 0.055, vel: 0.88 });
      } else if (phaseBar === 1) {
        bassEvents.push({ timeSec: bTime + 0 * STEP_SEC, durSec: 6 * STEP_SEC, freq: noteToFreq('G1'), glideSec: 0.006, vel: 1.0 });
        bassEvents.push({ timeSec: bTime + 6 * STEP_SEC, durSec: 5 * STEP_SEC, freq: noteToFreq('F#1'), glideSec: 0.04, vel: 0.95 });
        bassEvents.push({ timeSec: bTime + 11 * STEP_SEC, durSec: 5 * STEP_SEC, freq: intense ? noteToFreq('F#2') : noteToFreq('A1'), glideSec: 0.07, vel: 0.9 });
      } else if (phaseBar === 2) {
        bassEvents.push({ timeSec: bTime + 0 * STEP_SEC, durSec: 6 * STEP_SEC, freq: noteToFreq('B1'), glideSec: 0.006, vel: 1.0 });
        bassEvents.push({ timeSec: bTime + 6 * STEP_SEC, durSec: 4 * STEP_SEC, freq: noteToFreq('B1'), glideSec: 0.006, vel: 0.92 });
        bassEvents.push({ timeSec: bTime + 10 * STEP_SEC, durSec: 3 * STEP_SEC, freq: noteToFreq('D2'), glideSec: 0.05, vel: 0.95 });
        bassEvents.push({ timeSec: bTime + 13 * STEP_SEC, durSec: 3 * STEP_SEC, freq: noteToFreq('C#2'), glideSec: 0.05, vel: 0.9 });
      } else {
        bassEvents.push({ timeSec: bTime + 0 * STEP_SEC, durSec: 6 * STEP_SEC, freq: noteToFreq('C#2'), glideSec: 0.006, vel: 1.0 });
        bassEvents.push({ timeSec: bTime + 6 * STEP_SEC, durSec: 4 * STEP_SEC, freq: noteToFreq('G1'), glideSec: 0.055, vel: 0.96 });
        if (intense) {
          bassEvents.push({ timeSec: bTime + 10 * STEP_SEC, durSec: 3 * STEP_SEC, freq: noteToFreq('E2'), glideSec: 0.045, vel: 0.92 });
          bassEvents.push({ timeSec: bTime + 13 * STEP_SEC, durSec: 3 * STEP_SEC, freq: noteToFreq('G1'), glideSec: 0.06, vel: 0.95 });
        } else {
          bassEvents.push({ timeSec: bTime + 10 * STEP_SEC, durSec: 6 * STEP_SEC, freq: noteToFreq('G1'), glideSec: 0.01, vel: 0.9 });
        }
      }
    }
  }
  addDropBass(8, 20, false);
  addDropBass(28, 42, true);
  render808Sequence(bassEvents, 2.75);

  // 6. Drums: Kick, Half-Time Snare/Clap (Beat 3 = Half-Time 2 & 4), Hi-Hat Rolls
  for (let bar = 0; bar < TOTAL_BARS; bar++) {
    const bTime = bar * BAR_SEC;
    const isDrop1 = bar >= 8 && bar < 20;
    const isDrop2 = bar >= 28 && bar < 42;
    const isPreDrop1 = bar >= 6 && bar < 8;
    const isPreDrop2 = bar >= 26 && bar < 28;

    // Build-up snare rolls before drops
    if (isPreDrop1 || isPreDrop2) {
      const progress = (bar % 2 === 0) ? 0 : 1;
      const div = progress === 0 ? 4 : 8; // quarter -> 8th -> 16th ramp
      const totalHits = progress === 0 ? 4 : 12;
      for (let h = 0; h < totalHits; h++) {
        if (progress === 1 && bar % 2 === 1 && h >= 10) continue; // breath gap before drop
        const t = progress === 0
          ? bTime + h * BEAT_SEC
          : bTime + (h < 4 ? h * (BEAT_SEC * 0.5) : 2 * BEAT_SEC + (h - 4) * STEP_SEC);
        const vel = 0.35 + 0.55 * (h / totalHits);
        renderSnareClap(t, vel, false);
      }
      continue;
    }

    if (!isDrop1 && !isDrop2) continue;

    const pBar = bar % 4;

    // Kick Pattern (syncopated Memphis Phonk bounce)
    const kickSteps = isDrop2 && pBar === 3
      ? [0, 3, 6, 10, 12, 14]
      : (pBar % 2 === 0 ? [0, 6, 11, 14] : [0, 6, 10]);
    for (let k = 0; k < kickSteps.length; k++) {
      renderKick(bTime + kickSteps[k] * STEP_SEC, k === 0 ? 1.0 : 0.88);
    }

    // Half-time Snare + Clap on Beat 3 (Step 8) + ghost bounce on end of 4-bar phrases
    renderSnareClap(bTime + 8 * STEP_SEC, 1.0, isDrop2);
    if (pBar === 3) {
      renderSnareClap(bTime + 15 * STEP_SEC, 0.52, false);
    }

    // Open Hi-Hat accent on steps 4 and 12
    renderHiHat(bTime + 4 * STEP_SEC, 0.52, true, -0.35, 1.0);
    if (pBar % 2 === 1) {
      renderHiHat(bTime + 12 * STEP_SEC, 0.48, true, 0.35, 0.96);
    }

    // Fast Closed Hi-Hats + Blazing 32nd-note / Triplet Trap Rolls
    for (let step = 0; step < 16; step++) {
      const tStep = bTime + step * STEP_SEC;
      // Skip where open hat sits cleanly
      if (step === 4) continue;

      if ((step === 7 && pBar % 2 === 0) || (step === 13 && isDrop2)) {
        // 32nd-note rapid descending roll (4 hits inside one 16th or 6 hits across 1.5 16ths)
        for (let r = 0; r < 4; r++) {
          renderHiHat(
            tStep + r * (STEP_SEC * 0.25),
            0.38 + r * 0.08,
            false,
            -0.5 + r * 0.33,
            1.15 - r * 0.08
          );
        }
      } else if (step === 15 && pBar === 1) {
        // Triplet machine-gun roll into bar 3
        for (let r = 0; r < 3; r++) {
          renderHiHat(
            tStep + r * (STEP_SEC / 3),
            0.46 + r * 0.09,
            false,
            0.5 - r * 0.45,
            1.05 - r * 0.06
          );
        }
      } else if (step % 2 === 0) {
        const vel = step % 4 === 0 ? 0.62 : 0.42;
        renderHiHat(tStep, vel, false, (step % 4 === 0 ? 0.22 : -0.22), 1.0);
      } else if (isDrop2 && (step === 3 || step === 11)) {
        renderHiHat(tStep, 0.36, false, 0.4, 1.08);
      }
    }
  }

  // 7. Memphis Cowbell Hook (Drop 1 & Drop 2)
  const cowbellBars = [
    [[0, 'F#4'], [3, 'F#4'], [6, 'A4'], [8, 'G4'], [11, 'F#4'], [14, 'E4']],
    [[0, 'F#4'], [3, 'A4'], [6, 'C#5'], [8, 'D5'], [10, 'C#5'], [12, 'A4'], [14, 'G4']],
    [[0, 'B4'], [3, 'B4'], [6, 'D5'], [8, 'C#5'], [11, 'B4'], [14, 'A4']],
    [[0, 'G4'], [3, 'A4'], [6, 'C#5'], [8, 'E5'], [10, 'D5'], [12, 'C#5'], [14, 'G4']],
  ];

  for (let bar = 0; bar < TOTAL_BARS; bar++) {
    const isDrop1 = bar >= 8 && bar < 20;
    const isDrop2 = bar >= 28 && bar < 42;
    const isOutroEcho = bar >= 42 && bar < 44;

    if (!isDrop1 && !isDrop2 && !isOutroEcho) continue;
    // Leave 1 bar breath at bar 16 for dramatic impact
    if (bar === 16) continue;

    const pattern = cowbellBars[bar % 4];
    const octBoost = (isDrop2 && bar >= 36) ? 2.0 : 1.0; // Lift an octave for final Drop 2 climax!
    const velBase = isOutroEcho ? 0.42 * (44 - bar) / 2 : (isDrop2 ? 0.88 : 0.78);

    for (let n = 0; n < pattern.length; n++) {
      const [step, note] = pattern[n];
      const f = noteToFreq(note) * octBoost;
      const pan = Math.sin(n * 1.1) * 0.28;
      renderCowbellNote(bar * BAR_SEC + step * STEP_SEC, f, 0.25, velBase, pan);
    }
  }

  // 8. Synthesized Formant "Vocal-Chop" Stabs
  const formantPhrases = [
    [[4, 'F#3', 'A', 0.36], [12, 'A3', 'E', 0.32]],
    [[4, 'G3', 'O', 0.36], [12, 'F#3', 'U', 0.38]],
    [[4, 'B3', 'I', 0.34], [12, 'D4', 'A', 0.36]],
    [[4, 'C#4', 'E', 0.36], [12, 'G3', 'O', 0.42]],
  ];

  for (let bar = 0; bar < TOTAL_BARS; bar++) {
    const isDrop1 = bar >= 10 && bar < 20;
    const isBreakdown = bar >= 21 && bar < 26;
    const isDrop2 = bar >= 28 && bar < 42;
    if (!isDrop1 && !isBreakdown && !isDrop2) continue;

    const phrase = formantPhrases[bar % 4];
    for (let j = 0; j < phrase.length; j++) {
      const [step, note, vowel, dur] = phrase[j];
      const vel = isBreakdown ? 0.52 : (isDrop2 ? 0.82 : 0.68);
      const pan = j % 2 === 0 ? -0.45 : 0.45;
      renderFormantChop(bar * BAR_SEC + step * STEP_SEC, noteToFreq(note), dur, vowel, vel, pan);
    }
  }
}

// ============================================================================
// EFFECTS: SIDECHAIN, PING-PONG DELAY, SHIMMER FDN SPACE REVERB
// ============================================================================
function buildSidechainCurve() {
  const sc = new Float32Array(TOTAL_SAMPLES);
  sc.fill(1.0);

  function stampDuck(timeSec, depth, releaseSec) {
    const startIdx = Math.floor(timeSec * SAMPLE_RATE);
    const atkLen = Math.floor(0.004 * SAMPLE_RATE);
    const totalLen = Math.floor((0.004 + releaseSec * 3.5) * SAMPLE_RATE);
    const endIdx = Math.min(TOTAL_SAMPLES, startIdx + totalLen);

    for (let i = startIdx; i < endIdx; i++) {
      const local = i - startIdx;
      let duck;
      if (local < atkLen) {
        duck = 1 - depth * (local / atkLen);
      } else {
        const t = (local - atkLen) / SAMPLE_RATE;
        duck = 1 - depth * Math.exp(-t / releaseSec);
      }
      if (duck < sc[i]) sc[i] = duck;
    }
  }

  for (let i = 0; i < kickTimesSec.length; i++) stampDuck(kickTimesSec[i], 0.80, 0.145);
  for (let i = 0; i < snareTimesSec.length; i++) stampDuck(snareTimesSec[i], 0.48, 0.11);
  return sc;
}

function applyPingPongDelay(buf, delaySec, feedback, wetMix, lpHz = 4200) {
  const delaySamples = Math.floor(delaySec * SAMPLE_RATE);
  const dL = new Float32Array(delaySamples);
  const dR = new Float32Array(delaySamples);
  const lpL = new Biquad(); lpL.setFilter('lp', lpHz, 0.7);
  const lpR = new Biquad(); lpR.setFilter('lp', lpHz, 0.7);
  let idx = 0;

  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    const tapL = dL[idx];
    const tapR = dR[idx];
    const inL = buf.L[i];
    const inR = buf.R[i];

    // Cross-feedback ping-pong
    dL[idx] = lpL.process(inL + tapR * feedback);
    dR[idx] = lpR.process(inR + tapL * feedback);

    buf.L[i] = inL + tapL * wetMix;
    buf.R[i] = inR + tapR * wetMix;

    idx++;
    if (idx >= delaySamples) idx = 0;
  }
}

function renderSpaceReverb(sendBuf) {
  // 8-channel Hadamard Feedback Delay Network + modulated cosmic damping
  const out = createStereoBuffer(TOTAL_SAMPLES);
  const primeDelays = [1327, 1699, 2111, 2617, 3079, 3559, 4129, 4721];
  const lines = primeDelays.map((len) => new Float32Array(len));
  const idxs = new Int32Array(8);
  const dampState = new Float64Array(8);
  const hpL = new Biquad(); hpL.setFilter('hp', 135, 0.7);
  const hpR = new Biquad(); hpR.setFilter('hp', 135, 0.7);

  const feedback = 0.84;
  const damp = 0.34;
  const invSqrt8 = 1 / Math.sqrt(8);

  const v = new Float64Array(8);
  const h = new Float64Array(8);

  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    const inL = sendBuf.L[i];
    const inR = sendBuf.R[i];
    const monoIn = (inL + inR) * 0.5;

    for (let c = 0; c < 8; c++) {
      const val = lines[c][idxs[c]];
      // One-pole lowpass damping inside feedback loop for dark cosmic tail
      dampState[c] = dampState[c] + (1 - damp) * (val - dampState[c]);
      v[c] = dampState[c];
    }

    // 8x8 Hadamard orthogonal mixing (fast Walsh-Hadamard transform)
    const a0 = v[0] + v[1], a1 = v[0] - v[1];
    const a2 = v[2] + v[3], a3 = v[2] - v[3];
    const a4 = v[4] + v[5], a5 = v[4] - v[5];
    const a6 = v[6] + v[7], a7 = v[6] - v[7];

    const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
    const b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;

    h[0] = (b0 + b4) * invSqrt8;
    h[1] = (b1 + b5) * invSqrt8;
    h[2] = (b2 + b6) * invSqrt8;
    h[3] = (b3 + b7) * invSqrt8;
    h[4] = (b0 - b4) * invSqrt8;
    h[5] = (b1 - b5) * invSqrt8;
    h[6] = (b2 - b6) * invSqrt8;
    h[7] = (b3 - b7) * invSqrt8;

    for (let c = 0; c < 8; c++) {
      const feed = (c % 2 === 0 ? inL : inR) * 0.45 + monoIn * 0.15;
      lines[c][idxs[c]] = feed + h[c] * feedback;
      idxs[c]++;
      if (idxs[c] >= primeDelays[c]) idxs[c] = 0;
    }

    const wetL = (v[0] - v[2] + v[4] - v[6]) * 0.36;
    const wetR = (v[1] - v[3] + v[5] - v[7]) * 0.36;

    out.L[i] = hpL.process(wetL);
    out.R[i] = hpR.process(wetR);
  }
  return out;
}

// ============================================================================
// MIXING, MASTERING & WAV EXPORT
// ============================================================================
function mixAndMaster() {
  const sc = buildSidechainCurve();

  // Dotted-8th & 8th stereo ping-pong delays on Arp, Cowbell, and Formant
  applyPingPongDelay(busArp, BEAT_SEC * 0.75, 0.44, 0.48, 5500);
  applyPingPongDelay(busCowbell, BEAT_SEC * 0.5, 0.30, 0.24, 3400);
  applyPingPongDelay(busFormant, BEAT_SEC * 0.75, 0.36, 0.34, 2900);

  // Cosmic Space Reverb
  const reverb = renderSpaceReverb(busReverbSend);

  const masterL = new Float32Array(TOTAL_SAMPLES);
  const masterR = new Float32Array(TOTAL_SAMPLES);

  // Master EQ subtle polish (sub tightness + crisp air)
  const shelfAirL = new Biquad(); shelfAirL.setFilter('highshelf', 9500, 0.7, 2.2);
  const shelfAirR = new Biquad(); shelfAirR.setFilter('highshelf', 9500, 0.7, 2.2);
  const mudCutL = new Biquad(); mudCutL.setFilter('peak', 260, 1.1, -2.0);
  const mudCutR = new Biquad(); mudCutR.setFilter('peak', 260, 1.1, -2.0);

  // DC-blocking 1-pole highpass (~12Hz)
  const dcCoeff = 1 - (2 * Math.PI * 12) / SAMPLE_RATE;
  let prevX_L = 0, prevY_L = 0;
  let prevX_R = 0, prevY_R = 0;

  // Lookahead-free smooth peak limiter state
  let limEnv = 1.0;
  const limThreshold = 0.88;
  const limRelease = Math.exp(-1 / (0.065 * SAMPLE_RATE));

  const fadeInLen = Math.floor(0.025 * SAMPLE_RATE);
  const fadeOutLen = Math.floor(0.30 * SAMPLE_RATE);

  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    const duckHeavy = sc[i];                 // full sidechain for pads & reverb
    const duckMed = 0.32 + 0.68 * sc[i];     // medium sidechain for arp & formant
    const duckLight = 0.65 + 0.35 * sc[i];   // subtle glue for cowbell

    let sL =
      busSub.L[i] * 0.96 +
      busDrums.L[i] * 0.94 +
      busCowbell.L[i] * 1.18 * duckLight +
      busFormant.L[i] * 1.05 * duckMed +
      busPads.L[i] * 0.86 * duckHeavy +
      busArp.L[i] * 0.78 * duckMed +
      reverb.L[i] * 0.68 * duckHeavy;

    let sR =
      busSub.R[i] * 0.96 +
      busDrums.R[i] * 0.94 +
      busCowbell.R[i] * 1.18 * duckLight +
      busFormant.R[i] * 1.05 * duckMed +
      busPads.R[i] * 0.86 * duckHeavy +
      busArp.R[i] * 0.78 * duckMed +
      reverb.R[i] * 0.68 * duckHeavy;

    // Master EQ & gentle glue soft-clip
    sL = softClip(shelfAirL.process(mudCutL.process(sL)), 1.12);
    sR = softClip(shelfAirR.process(mudCutR.process(sR)), 1.12);

    // DC offset removal
    const dcL = sL - prevX_L + dcCoeff * prevY_L;
    prevX_L = sL; prevY_L = dcL;
    const dcR = sR - prevX_R + dcCoeff * prevY_R;
    prevX_R = sR; prevY_R = dcR;

    // Smooth brickwall limiter
    const absMax = Math.max(Math.abs(dcL), Math.abs(dcR));
    const targetGain = absMax > limThreshold ? limThreshold / absMax : 1.0;
    if (targetGain < limEnv) {
      limEnv += (targetGain - limEnv) * 0.35; // fast attack
    } else {
      limEnv = targetGain + (limEnv - targetGain) * limRelease;
    }

    let outL = softClip(dcL * limEnv, 1.0);
    let outR = softClip(dcR * limEnv, 1.0);

    // Anti-click fade-in & outro fade-out
    if (i < fadeInLen) {
      const f = i / fadeInLen;
      outL *= f; outR *= f;
    } else if (i >= TOTAL_SAMPLES - fadeOutLen) {
      const f = (TOTAL_SAMPLES - 1 - i) / fadeOutLen;
      outL *= f; outR *= f;
    }

    masterL[i] = outL;
    masterR[i] = outR;
  }

  // Remove any residual mean DC and normalize peak to -1.0 dBFS
  let meanL = 0, meanR = 0;
  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    meanL += masterL[i];
    meanR += masterR[i];
  }
  meanL /= TOTAL_SAMPLES;
  meanR /= TOTAL_SAMPLES;

  let peak = 0;
  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    masterL[i] -= meanL;
    masterR[i] -= meanR;
    const aL = Math.abs(masterL[i]);
    const aR = Math.abs(masterR[i]);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
  }

  const targetPeak = Math.pow(10, -1.0 / 20); // -1.0 dBFS (~0.89125)
  const normGain = peak > 0 ? targetPeak / peak : 1.0;

  let sqSum = 0;
  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    masterL[i] *= normGain;
    masterR[i] *= normGain;
    if (!Number.isFinite(masterL[i]) || !Number.isFinite(masterR[i])) {
      throw new Error('Non-finite sample detected at index ' + i);
    }
    sqSum += 0.5 * (masterL[i] * masterL[i] + masterR[i] * masterR[i]);
  }
  const rmsDb = 20 * Math.log10(Math.sqrt(sqSum / TOTAL_SAMPLES) + 1e-12);

  return { L: masterL, R: masterR, normPeakDb: 20 * Math.log10(peak * normGain), rmsDb };
}

function writeWavFile(filePath, L, R) {
  const numChannels = 2;
  const bitsPerSample = 16;
  const byteRate = SAMPLE_RATE * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = TOTAL_SAMPLES * blockAlign;
  const buffer = Buffer.allocUnsafe(44 + dataSize);

  // RIFF chunk
  buffer.write('RIFF', 0, 4, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 4, 'ascii');

  // fmt subchunk
  buffer.write('fmt ', 12, 4, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(numChannels, 22);
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(bitsPerSample, 34);

  // data subchunk
  buffer.write('data', 36, 4, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < TOTAL_SAMPLES; i++) {
    // TPDF dither at 1 LSB
    const ditherL = (rng() - rng()) / 32768;
    const ditherR = (rng() - rng()) / 32768;
    const sL = Math.max(-1, Math.min(1, L[i] + ditherL));
    const sR = Math.max(-1, Math.min(1, R[i] + ditherR));
    const intL = Math.max(-32768, Math.min(32767, Math.round(sL * 32767)));
    const intR = Math.max(-32768, Math.min(32767, Math.round(sR * 32767)));
    buffer.writeInt16LE(intL, offset);
    buffer.writeInt16LE(intR, offset + 2);
    offset += 4;
  }

  fs.writeFileSync(filePath, buffer);
  return buffer.length;
}

// ============================================================================
// MAIN EXECUTION
// ============================================================================
const t0 = Date.now();
composeTrack();
const { L, R, normPeakDb, rmsDb } = mixAndMaster();

const wavPath = path.join(__dirname, 'track.wav');
const metaPath = path.join(__dirname, 'meta.json');

const bytesWritten = writeWavFile(wavPath, L, R);
fs.writeFileSync(metaPath, JSON.stringify(META, null, 2) + '\n', 'utf8');

const elapsedSec = ((Date.now() - t0) / 1000).toFixed(2);
const mb = (bytesWritten / (1024 * 1024)).toFixed(2);
console.log(
  `Rendered "${META.title}" (${BPM} BPM, ${TOTAL_SEC.toFixed(2)}s) -> ${wavPath} (${mb} MB, peak ${normPeakDb.toFixed(2)} dBFS, RMS ${rmsDb.toFixed(2)} dBFS) in ${elapsedSec}s`
);
