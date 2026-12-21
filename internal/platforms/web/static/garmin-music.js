"use strict";

/* =====================================================================
   GARMIN music: endless spherical aura space phonk.

   Plays every file from GET /api/music in a loop (the files live in ./music
   next to the config, they are not embedded). There is deliberately no volume
   slider: the volume starts at 0 %, stays silent for ARM_DELAY_MS after Garmin
   mode opens, then climbs by 1 % every RAMP_MS. Only the POINT gesture (see
   garmin-hands.js) changes it by hand, and doing so stops the automatic ramp.
   While the butler speaks, the music ducks. The bass level drives the sphere.
   ===================================================================== */
(function () {
  const ARM_DELAY_MS = 20000;
  const RAMP_MS = 3000;
  const MAX_VOL = 4; // 400 %, reached through a Web Audio gain node
  const RAMP_STEP = 0.01;
  const DUCK = 0.35;

  let tracks = [];
  let index = 0;
  let audio = null;
  let ctx = null;
  let analyser = null;
  let freq = null;
  let openedAt = 0;
  let vol = 0;
  let gainNode = null;
  let nextRampAt = 0;
  let manual = false;
  let timer = 0;
  let raf = 0;
  let running = false;
  let blocked = false;
  let duck = 1;
  let extDuck = 1; // multiplier set by cinematic animations
  let extDuckUntil = 0;
  let level = 0;
  let lastBeat = 0;
  let status = "OFF";

  function title(file) {
    return file.replace(/\.[a-z0-9]+$/i, "").replace(/^\d+[-_ ]*/, "").replace(/[-_]+/g, " ").toUpperCase();
  }

  async function loadList() {
    try {
      const res = await fetch("/api/music", { credentials: "same-origin" });
      tracks = res.ok ? await res.json() : [];
    } catch (_) { tracks = []; }
  }

  // Perceptual curve: 1 % is faintly audible, 100 % = unity gain, 400 % = +12 dB.
  function curve(v) {
    if (v <= 0) return 0;
    return v <= 1 ? Math.pow(v, 0.55) : Math.pow(v, 0.6);
  }

  function apply() {
    if (!audio) return;
    const target = Math.min(MAX_VOL, vol * duck * extDuck);
    if (gainNode) { audio.volume = 1; gainNode.gain.value = curve(target); }
    else audio.volume = Math.max(0, Math.min(1, target));
  }

  function ensureGraph() {
    if (ctx || !audio) return;
    try {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      const src = ctx.createMediaElementSource(audio);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      freq = new Uint8Array(analyser.frequencyBinCount);
      gainNode = ctx.createGain();
      const lim = ctx.createDynamicsCompressor();
      lim.threshold.value = -6; lim.knee.value = 6; lim.ratio.value = 12; lim.attack.value = 0.003; lim.release.value = 0.15;
      src.connect(gainNode);
      gainNode.connect(lim);
      lim.connect(analyser);
      analyser.connect(ctx.destination);
    } catch (_) { ctx = null; analyser = null; }
  }

  function playCurrent() {
    if (!audio || !tracks.length) return;
    audio.src = "/music/" + encodeURIComponent(tracks[index % tracks.length]);
    status = "PLAYING";
    const attempt = audio.play();
    if (attempt && attempt.catch) {
      attempt.catch(() => {
        // Autoplay policy: wait for the first click or key press.
        blocked = true;
        status = "WAITING FOR INTERACTION";
        const retry = () => {
          window.removeEventListener("pointerdown", retry, true);
          window.removeEventListener("keydown", retry, true);
          blocked = false;
          if (running) { ensureGraph(); if (ctx) ctx.resume(); playCurrent(); }
        };
        window.addEventListener("pointerdown", retry, true);
        window.addEventListener("keydown", retry, true);
      });
    }
  }

  function next() {
    index = (index + 1) % Math.max(1, tracks.length);
    playCurrent();
  }

  function wake() {
    if (ctx && ctx.state === "suspended") ctx.resume();
    if (audio && running && !blocked && audio.paused && tracks.length) audio.play().catch(() => {});
  }
  ["pointerdown", "keydown", "touchstart"].forEach((e) => window.addEventListener(e, wake, true));

  function tick() {
    if (!running) return;
    const elapsed = Date.now() - openedAt;
    // Constant ramp: +1 % every 3 s (after the silent start), never stops, also after gestures.
    if (elapsed >= ARM_DELAY_MS && Date.now() >= nextRampAt) {
      if (!nextRampAt) nextRampAt = openedAt + ARM_DELAY_MS;
      while (Date.now() >= nextRampAt) { vol = Math.min(MAX_VOL, vol + RAMP_STEP); nextRampAt += RAMP_MS; }
    }
    if (ctx && ctx.state === "suspended") { ctx.resume(); if (ctx.state === "suspended") status = "CLICK ANYWHERE"; }
    else if (status === "CLICK ANYWHERE") status = "PLAYING";
    apply();
  }

  function frame() {
    if (!running) return;
    raf = requestAnimationFrame(frame);
    const speaking = !!(window.GarminVoice && window.GarminVoice.speaking);
    duck += ((speaking ? DUCK : 1) - duck) * 0.06;
    if (extDuck !== 1 && Date.now() > extDuckUntil) extDuck += (1 - extDuck) * 0.08;
    if (Math.abs(1 - extDuck) < 0.01) extDuck = 1;
    apply();
    if (!analyser || !audio || audio.paused) { level *= 0.9; publish(); return; }
    analyser.getByteFrequencyData(freq);
    let bass = 0;
    for (let i = 1; i < 7; i++) bass += freq[i];
    bass = bass / 6 / 255;
    level += (bass - level) * 0.35;
    const now = performance.now();
    if (bass > 0.78 && now - lastBeat > 260 && window.GarminSphere) {
      lastBeat = now;
      window.GarminSphere.pulse(0.45 * Math.max(0.2, vol * duck));
    }
    publish();
  }

  function publish() {
    if (window.GarminSphere && window.GarminSphere.setExternalEnergy) {
      window.GarminSphere.setExternalEnergy(level * Math.min(1, vol * 1.6) * 0.9);
    }
  }

  async function start() {
    if (running) return;
    running = true;
    openedAt = Date.now();
    vol = 0;
    manual = false;
    nextRampAt = 0;
    duck = 1;
    if (!audio) {
      audio = new Audio();
      audio.preload = "auto";
      audio.addEventListener("ended", next);
      audio.addEventListener("error", () => { if (running && tracks.length > 1) setTimeout(next, 800); });
    }
    audio.volume = 0;
    await loadList();
    if (!tracks.length) { status = "NO FILES IN ./music"; return; }
    index = Math.floor(Math.random() * tracks.length);
    ensureGraph();
    playCurrent();
    timer = window.setInterval(tick, 250);
    raf = requestAnimationFrame(frame);
  }

  function stop() {
    running = false;
    window.clearInterval(timer);
    cancelAnimationFrame(raf);
    if (audio) { audio.pause(); audio.removeAttribute("src"); audio.load(); }
    status = "OFF";
    level = 0;
    publish();
  }

  window.GarminMusic = {
    start,
    stop,
    // Used by the POINT gesture. Any manual change ends the automatic ramp.
    setVolume(v) {
      manual = true;
      vol = Math.max(0, Math.min(MAX_VOL, v));
      if (ctx && ctx.state === "suspended") ctx.resume();
      apply();
    },
    // Temporarily scale the music (used by the cinematic animations).
    duck(level, ms) { extDuck = Math.max(0, Math.min(1, level)); extDuckUntil = Date.now() + (ms || 1000); },
    get volume() { return vol; },
    get info() {
      const elapsed = Date.now() - openedAt;
      const arming = running && !manual && elapsed < ARM_DELAY_MS;
      return {
        status: blocked ? "CLICK ANYWHERE" : status,
        title: tracks.length ? title(tracks[index % tracks.length]) : "",
        volume: vol,
        arming,
        armIn: arming ? Math.ceil((ARM_DELAY_MS - elapsed) / 1000) : 0,
        manual,
      };
    },
  };
})();
