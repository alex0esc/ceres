/* =====================================================================
   Garmin mode - cinematic 10 second animations.

   SEND   "Orbital Ignition"    prompt leaves the composer, sphere collapses and fires
   AGENT  "Relay"               light arc to the agent list, slot-machine beam, violet handover
   DONE   "Telemetry Supernova" generation finished: gold-green ring cascade
   STOP   "Severance"           generation halted: reverse spin, red glitch, reassembly

   Priority: STOP > AGENT > SEND > DONE. DONE never interrupts anything (it is
   queued); a higher priority animation replaces a running one with a short
   blend. Everything is drawn on a click-through full-viewport canvas; the
   sphere is steered through GarminSphere.fx. Sound effects are synthesised
   with Web Audio and follow the music volume (gesture-controlled), so at 0%
   the effects are silent as well.
   ===================================================================== */
(function () {
  const DUR = 10;
  const COL = {
    cyan: [0, 240, 255], gold: [255, 209, 102], green: [0, 255, 157],
    violet: [190, 110, 255], red: [255, 51, 102], white: [255, 255, 255], orange: [255, 140, 80],
  };
  const PRIO = { stop: 4, agent: 3, send: 2, done: 1 };

  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
  const lerp = (a, b, t) => a + (b - a) * t;
  const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const seg = (t, a, b) => clamp((t - a) / (b - a));
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a).toFixed(3)})`;

  const api = { enabled: true };
  let cv = null, ctx = null, W = 0, H = 0, dpr = 1;
  let bannerEl = null;
  let run = null;
  let queued = null;
  let lastStop = 0;
  let switching = false;
  let raf = 0;
  let lastT = 0;

  const parts = [];
  const waves = [];
  const threads = [];
  const streaks = [];
  let flash = null; // {col, a, decay, age}
  let blackUntil = 0;

  function isActive() { return !!(window.Garmin && window.Garmin.active) && api.enabled; }
  const R = (sel) => { const e = document.querySelector(sel); return e ? e.getBoundingClientRect() : null; };

  // ---- DOM ---------------------------------------------------------------
  function ensure() {
    if (cv) return;
    cv = document.createElement("canvas");
    cv.id = "gm-fxcanvas";
    document.body.append(cv);
    ctx = cv.getContext("2d");
    const edge = document.createElement("div");
    edge.id = "gm-fxedge";
    bannerEl = document.createElement("div");
    bannerEl.id = "gm-banner";
    bannerEl.innerHTML = '<div class="gm-bn-t"></div><div class="gm-bn-s"></div>';
    document.body.append(edge, bannerEl);
    resize();
    window.addEventListener("resize", resize);
  }
  function resize() {
    if (!cv) return;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr;
    cv.style.width = W + "px"; cv.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function banner(title, sub, cls, ms) {
    ensure();
    bannerEl.className = "";
    bannerEl.querySelector(".gm-bn-t").textContent = title;
    bannerEl.querySelector(".gm-bn-s").textContent = sub || "";
    void bannerEl.offsetWidth;
    bannerEl.className = "show " + (cls || "");
    clearTimeout(banner._t);
    banner._t = setTimeout(hideBanner, ms || 3000);
  }
  function hideBanner() { if (bannerEl) bannerEl.classList.remove("show"); }

  const body = document.body;
  function cls(name, on) { body.classList.toggle(name, !!on); }
  function pulseClass(name, ms) { cls(name, true); setTimeout(() => cls(name, false), ms); }
  const FX_CLASSES = ["gm-fx-chroma", "gm-fx-glitch", "gm-fx-violet", "gm-fx-red", "gm-fx-green", "gm-fx-comp"];
  function clearClasses() { for (const c of FX_CLASSES) body.classList.remove(c); }

  // ---- sphere geometry -----------------------------------------------------
  function sphere() {
    const c = window.GarminSphere && GarminSphere.canvas;
    const r = c ? c.getBoundingClientRect() : { left: 0, top: 0, width: W, height: H };
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const S = Math.min(r.width, r.height) * 0.22 * GarminSphere.settings.scale * GarminSphere.fx.scale * GarminSphere.zoom;
    return { cx, cy, S, rect: r };
  }

  // ---- particles ---------------------------------------------------------------
  function spark(x, y, vx, vy, life, size, col, drag) {
    if (parts.length > 1800) parts.shift();
    parts.push({ x, y, vx, vy, life, max: life, size, col, drag: drag == null ? 0.985 : drag });
  }
  function burst(x, y, n, speed, col, life, size) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = speed * rnd(0.25, 1);
      spark(x, y, Math.cos(a) * s, Math.sin(a) * s, rnd(0.5, 1) * (life || 1.4), size || rnd(1.5, 3.2), col, 0.97);
    }
  }
  function ring(x, y, r0, r1, dur, col, w, flat, delay) {
    waves.push({ x, y, r0, r1, dur, col, w: w || 3, flat: flat == null ? 1 : flat, age: -(delay || 0) });
  }
  function flatness() { return Math.max(0.22, Math.abs(Math.sin(GarminSphere.pitch || 0.3))); }

  // ---- sound ----------------------------------------------------------------------
  let ac = null, noiseBuf = null;
  function audio() {
    if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (_) { return null; } }
    if (ac.state === "suspended") ac.resume();
    return ac;
  }
  function master() {
    const v = window.GarminMusic ? GarminMusic.volume : 0;
    return Math.min(1, v * 1.6) * 0.55;
  }
  function tone(f0, f1, dur, type, g, delay) {
    const m = master(); const a = m > 0.001 && audio(); if (!a) return;
    const t0 = a.currentTime + (delay || 0);
    const o = a.createOscillator(), gn = a.createGain();
    o.type = type || "sine";
    o.frequency.setValueAtTime(f0, t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t0 + dur);
    gn.gain.setValueAtTime(0.0001, t0);
    gn.gain.exponentialRampToValueAtTime(Math.max(0.0002, g * m), t0 + Math.min(0.03, dur / 3));
    gn.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(gn).connect(a.destination);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }
  function noise(dur, f0, f1, g, delay, kind, swell) {
    const m = master(); const a = m > 0.001 && audio(); if (!a) return;
    if (!noiseBuf) {
      noiseBuf = a.createBuffer(1, a.sampleRate * 2, a.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    const t0 = a.currentTime + (delay || 0);
    const s = a.createBufferSource(); s.buffer = noiseBuf; s.loop = true;
    const f = a.createBiquadFilter(); f.type = kind || "bandpass";
    f.frequency.setValueAtTime(f0, t0);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    const gn = a.createGain();
    gn.gain.setValueAtTime(swell ? 0.0001 : Math.max(0.0002, g * m), t0);
    if (swell) gn.gain.exponentialRampToValueAtTime(Math.max(0.0002, g * m), t0 + dur * 0.92);
    gn.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    s.connect(f).connect(gn).connect(a.destination);
    s.start(t0); s.stop(t0 + dur + 0.05);
  }
  const sfx = {
    riser(d) { noise(d, 300, 5000, 0.5, 0, "bandpass", true); tone(70, 700, d, "sawtooth", 0.18); },
    impact() { tone(130, 32, 1.3, "sine", 0.9); noise(0.7, 3500, 180, 0.55, 0, "lowpass"); tone(60, 30, 1.6, "triangle", 0.5); },
    whoosh(d) { noise(d, 400, 2600, 0.4, 0, "bandpass"); noise(d * 0.8, 2600, 300, 0.3, d * 0.5, "bandpass"); },
    glitch() { for (let i = 0; i < 7; i++) tone(rnd(300, 2400), rnd(100, 900), 0.05, "square", 0.22, i * 0.045); },
    arp() { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, f, 0.55, "triangle", 0.28, i * 0.09)); },
    swell(d) { noise(d, 200, 3500, 0.5, 0, "lowpass", true); },
    drop() { tone(520, 28, 1.1, "sawtooth", 0.5); noise(0.4, 2400, 120, 0.4, 0, "lowpass"); },
    click() { tone(1800, 1400, 0.04, "square", 0.18); },
    ping() { tone(880, 880, 0.9, "sine", 0.35); tone(1320, 1320, 0.9, "sine", 0.18, 0.05); },
  };

  // ---- animations ---------------------------------------------------------------------
  // fx(t) returns sphere overrides; ev(t, dt, S) fires events; draw(t, S) paints the overlay.
  function neutral() {
    return { scale: 1, spin: 1, hole: GarminSphere.settings.blackhole, jets: GarminSphere.settings.jets, suck: 0 };
  }
  const once = (k, tm, fn) => { if (run.t >= tm && !run.fired[k]) { run.fired[k] = 1; fn(); } };
  const every = (k, period, fn) => {
    run.acc[k] = (run.acc[k] || 0) + run.dt;
    while (run.acc[k] >= period) { run.acc[k] -= period; fn(); }
  };
  const speak = (text, onlyIfQuiet) => {
    if (!window.GarminVoice) return;
    if (onlyIfQuiet && GarminVoice.speaking) return;
    GarminVoice.speak(text);
  };

  function dashedRing(cx, cy, r, rot, col, a, w) {
    ctx.strokeStyle = rgba(col, a); ctx.lineWidth = w || 1.5;
    ctx.setLineDash([r * 0.08, r * 0.05]);
    ctx.beginPath(); ctx.arc(cx, cy, r, rot, rot + Math.PI * 2); ctx.stroke();
    ctx.setLineDash([]);
    for (let i = 0; i < 4; i++) {
      const a2 = rot * 0.5 + i * Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a2) * (r - 10), cy + Math.sin(a2) * (r - 10));
      ctx.lineTo(cx + Math.cos(a2) * (r + 14), cy + Math.sin(a2) * (r + 14));
      ctx.stroke();
    }
  }
  function glitchBars(intensity, cols) {
    const n = Math.floor(10 * intensity);
    for (let i = 0; i < n; i++) {
      const y = rnd(0, H), h = rnd(3, 34), dx = rnd(-40, 40);
      ctx.fillStyle = rgba(cols[i % cols.length], rnd(0.04, 0.16) * intensity);
      ctx.fillRect(dx, y, W, h);
    }
  }
  function bracket(x, y, len, dirx, diry, col, a, gap) {
    ctx.strokeStyle = rgba(col, a); ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x + dirx * len, y); ctx.lineTo(x, y); ctx.lineTo(x, y + diry * len * (gap ? 0.45 : 1));
    ctx.stroke();
  }

  const ANIMS = {};

  // ---- SEND: Orbital Ignition ----
  ANIMS.send = {
    fx(t) {
      const n = neutral();
      let spin = 1;
      if (t < 1.2) spin = lerp(1, 0.04, ease(seg(t, 0, 1.2)));
      else if (t < 2.2) spin = 0.04;
      else if (t < 2.8) spin = lerp(0.04, 5, ease(seg(t, 2.2, 2.8)));
      else if (t < 4.5) spin = lerp(5, 2.2, seg(t, 2.8, 4.5));
      else spin = lerp(2.2, 1, ease(seg(t, 4.5, 8)));
      let hole = n.hole;
      if (t < 2.8) hole = lerp(n.hole, 1, ease(seg(t, 1.0, 2.4)));
      else if (t < 5.5) hole = 1;
      else hole = lerp(1, n.hole, ease(seg(t, 5.5, 8)));
      let scale = 1;
      if (t < 1) scale = 1;
      else if (t < 2.4) scale = lerp(1, 0.78, ease(seg(t, 1, 2.4)));
      else if (t < 2.8) scale = 0.78;
      else if (t < 3.0) scale = lerp(0.78, 1.3, seg(t, 2.8, 3.0));
      else scale = lerp(1.3, 1, easeOut(seg(t, 3.0, 4.6)));
      let jets = n.jets;
      if (t < 2.8) jets = lerp(n.jets, 1.8, seg(t, 2, 2.8));
      else if (t < 4.5) jets = 3;
      else jets = lerp(3, n.jets, seg(t, 4.5, 7));
      return { scale, spin, hole, jets, suck: t > 1.2 && t < 2.8 ? seg(t, 1.2, 2.8) : 0 };
    },
    tint(t) { return t >= 2.8 && t < 8 ? "gold" : null; },
    ev(t, dt, s) {
      once("a", 0, () => {
        cls("gm-fx-comp", true); setTimeout(() => cls("gm-fx-comp", false), 700);
        sfx.riser(2.8);
        const c = R("#composer");
        const sx = c ? c.left + c.width / 2 : W * 0.75, sy = c ? c.top + c.height / 2 : H * 0.9;
        for (let i = 0; i < 9; i++) {
          const spread = (i - 4) * (c ? c.width / 12 : 30);
          threads.push({
            sx: sx + spread, sy, ex: s.cx + rnd(-20, 20), ey: s.cy + rnd(-20, 20),
            cx: lerp(sx, s.cx, 0.5) + rnd(-160, 160), cy: lerp(sy, s.cy, 0.5) - rnd(80, 220),
            t0: 0.1 + i * 0.07, dur: 1.0, col: i % 2 ? COL.cyan : COL.white, hit: false,
          });
        }
      });
      once("b", 0.3, () => banner("UPLINK LOCKED", "PAYLOAD ENCODED · CHANNEL SECURED", "cyan", 1800));
      once("click", 1.2, () => sfx.click());
      once("boom", 2.8, () => {
        sfx.impact(); GarminSphere.pulse(2.2);
        for (let i = 0; i < 3; i++) ring(s.cx, s.cy, s.S * 0.6, Math.max(W, H) * 0.7, 1.8, i === 1 ? COL.gold : COL.cyan, 4 - i, flatness(), i * 0.12);
        burst(s.cx, s.cy, 170, 520, COL.gold, 1.6);
        pulseClass("gm-fx-chroma", 260);
      });
      once("voice", 3.0, () => speak("Certainly, sir. Launching payload."));
      once("tx", 3.0, () => banner("TRANSMITTING TO CORE", "LATENCY 0ms · THROUGHPUT ∞", "gold", 3200));
      if (t > 3.6 && t < 7.4) {
        every("st", 0.045, () => {
          const chat = R("#chat");
          const tx = chat ? chat.left : W * 0.75;
          streaks.push({ x: s.cx + rnd(-s.S, s.S), y: s.cy + rnd(-s.S * 0.5, s.S * 0.9), tx, v: rnd(1100, 1900), len: rnd(60, 160), col: Math.random() < 0.5 ? COL.gold : COL.cyan });
        });
      }
    },
    draw(t, s) {
      if (t > 1.3 && t < 3.3) {
        const lock = seg(t, 2.4, 2.8);
        const r = s.S * lerp(1.6, 1.08, ease(lock));
        const a = seg(t, 1.3, 1.9) * (1 - seg(t, 2.9, 3.3));
        dashedRing(s.cx, s.cy, r, t * 2.4, t < 2.8 ? COL.cyan : COL.gold, a * 0.9);
      }
    },
  };

  // ---- AGENT: Relay ----
  ANIMS.agent = {
    fx(t) {
      const n = neutral();
      let spin = 1;
      if (t > 2.6) spin = lerp(-1.6, 1, ease(seg(t, 2.6, 5)));
      const scale = t > 2.6 ? lerp(1.15, 1, easeOut(seg(t, 2.6, 3.4))) : 1;
      const jets = t > 2.6 ? lerp(2.5, n.jets, seg(t, 2.6, 5)) : n.jets;
      return { scale, spin, hole: n.hole, jets, suck: 0 };
    },
    tint(t) { return t >= 2.6 && t < 8.5 ? "violet" : null; },
    ev(t, dt, s) {
      const items = Array.from(document.querySelectorAll("#left-sidebar .agent-item"));
      run.items = items;
      if (run.targetIdx == null) {
        run.targetIdx = Math.max(0, items.findIndex((i) => i.dataset.agent === run.arg));
      }
      once("a", 0, () => sfx.whoosh(1.0));
      once("go", 0.8, () => {
        const total = Math.max(1, items.length) * 2 + run.targetIdx;
        run.total = total; run.lastIdx = -1;
      });
      if (run.total != null && t > 0.8 && t < 2.6) {
        const idx = Math.floor(lerp(0, run.total, easeOut(seg(t, 0.8, 2.5)))) % Math.max(1, items.length);
        if (idx !== run.lastIdx) { run.lastIdx = idx; sfx.click(); }
      }
      once("snap", 2.6, () => {
        sfx.glitch(); sfx.impact();
        flash = { col: COL.violet, a: 0.42, decay: 2, age: 0 };
        pulseClass("gm-fx-chroma", 400); pulseClass("gm-fx-glitch", 350);
        GarminSphere.steer({ dyaw: Math.PI }); GarminSphere.pulse(1.8);
        ring(s.cx, s.cy, s.S, Math.max(W, H) * 0.6, 1.5, COL.violet, 4, flatness());
        burst(s.cx, s.cy, 90, 420, COL.violet, 1.5);
        cls("gm-fx-violet", true);
      });
      once("name", 2.8, () => banner("AGENT: " + String(run.arg || "").toUpperCase(), "HANDOVER COMPLETE · CONTEXT SYNCED", "violet", 4200));
      once("voice", 3.0, () => speak("Handing over to " + (run.arg || "the next agent") + ", sir."));
      once("end", 8, () => cls("gm-fx-violet", false));
    },
    draw(t, s) {
      const items = run.items || [];
      // light arc from the sphere to the agent list
      const side = R("#left-sidebar");
      if (t < 1.0 && side) {
        const p = easeOut(seg(t, 0, 0.9));
        const ex = side.right - 20, ey = side.top + side.height * 0.3;
        const cx2 = (s.cx + ex) / 2, cy2 = Math.min(s.cy, ey) - 140;
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = rgba(COL.gold, 0.9 * (1 - seg(t, 0.8, 1.0))); ctx.lineWidth = 3;
        ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const q = Math.max(0, p - 0.35) + (i / 24) * Math.min(0.35, p);
          const x = (1 - q) * (1 - q) * s.cx + 2 * (1 - q) * q * cx2 + q * q * ex;
          const y = (1 - q) * (1 - q) * s.cy + 2 * (1 - q) * q * cy2 + q * q * ey;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      if (t > 0.8 && t < 4.2 && items.length && run.total != null) {
        const idx = t < 2.6 ? Math.floor(lerp(0, run.total, easeOut(seg(t, 0.8, 2.5)))) % items.length : run.targetIdx;
        const el = items[idx];
        if (el) {
          const r = el.getBoundingClientRect();
          const a = (t < 3.4 ? 1 : 1 - seg(t, 3.4, 4.2)) * (t > 2.6 ? 1 : 0.8);
          const col = t < 2.6 ? COL.gold : COL.violet;
          ctx.globalCompositeOperation = "lighter";
          ctx.fillStyle = rgba(col, 0.16 * a); ctx.fillRect(r.left, r.top, r.width, r.height);
          ctx.strokeStyle = rgba(col, 0.9 * a); ctx.lineWidth = 2; ctx.strokeRect(r.left + 1, r.top + 1, r.width - 2, r.height - 2);
          // beam
          ctx.fillStyle = rgba(col, 0.55 * a); ctx.fillRect(r.left, r.top + r.height / 2 - 1, W * 0.1 + (t - 0.8) * 20, 2);
        }
      }
      if (t > 2.6 && t < 3.0) glitchBars(1 - seg(t, 2.6, 3.0), [COL.violet, COL.cyan]);
    },
  };

  // ---- DONE: Telemetry Supernova ----
  ANIMS.done = {
    fx(t) {
      const n = neutral();
      let scale = 1;
      if (t < 1.0) scale = lerp(1, 0.68, ease(seg(t, 0, 1.0)));
      else if (t < 1.25) scale = lerp(0.68, 1.35, seg(t, 1.0, 1.25));
      else scale = lerp(1.35, 1, easeOut(seg(t, 1.25, 3.2)));
      const spin = t < 1 ? lerp(1, 3, ease(t)) : lerp(4, 1, easeOut(seg(t, 1, 4)));
      let jets = n.jets;
      if (t > 1 && t < 2.5) jets = 3; else if (t >= 2.5) jets = lerp(3, n.jets, seg(t, 2.5, 5));
      return { scale, spin, hole: n.hole, jets, suck: 0 };
    },
    tint(t) { return t >= 0.2 && t < 1.0 ? "gold" : t >= 1.0 && t < 8 ? "success" : null; },
    ev(t, dt, s) {
      once("a", 0, () => sfx.riser(1.0));
      if (t < 1.0) {
        every("in", 0.012, () => {
          const a = Math.random() * Math.PI * 2, r = s.S * rnd(2.2, 3.6);
          const x = s.cx + Math.cos(a) * r, y = s.cy + Math.sin(a) * r;
          spark(x, y, (s.cx - x) * 2.2, (s.cy - y) * 2.2, 0.45, rnd(1.5, 2.6), Math.random() < 0.5 ? COL.gold : COL.white, 1);
        });
      }
      once("boom", 1.0, () => {
        sfx.impact(); sfx.arp(); GarminSphere.pulse(2.4);
        for (let i = 0; i < 6; i++) ring(s.cx, s.cy, s.S * 0.8, Math.max(W, H) * 0.8, 2.2, i % 2 ? COL.green : COL.gold, 4.5 - i * 0.5, flatness(), i * 0.13);
        burst(s.cx, s.cy, 190, 560, COL.green, 1.8);
        burst(s.cx, s.cy, 80, 380, COL.gold, 1.6);
        pulseClass("gm-fx-chroma", 220);
        cls("gm-fx-green", true);
      });
      once("bn", 1.2, () => banner("MISSION ACCOMPLISHED", "100% SYNC · 0ms DRIFT", "green", 5200));
      once("voice", 1.4, () => speak("All systems nominal, sir.", true));
      once("endg", 7, () => cls("gm-fx-green", false));
      if (t > 1.2 && t < 6) {
        every("rise", 0.02, () => spark(rnd(0, W), H + 10, rnd(-10, 10), -rnd(90, 260), rnd(2, 3.6), rnd(1.2, 2.6), COL.green, 1));
      }
    },
    draw(t, s) {
      const chat = R("#chat");
      if (chat && t > 1.6 && t < 3.6) {
        const p = seg(t, 1.6, 3.6);
        const y = chat.top + chat.height * p;
        ctx.globalCompositeOperation = "lighter";
        const g = ctx.createLinearGradient(0, y - 90, 0, y);
        g.addColorStop(0, rgba(COL.green, 0)); g.addColorStop(1, rgba(COL.green, 0.22));
        ctx.fillStyle = g; ctx.fillRect(chat.left, Math.max(chat.top, y - 90), chat.width, Math.min(90, y - chat.top));
        ctx.fillStyle = rgba(COL.green, 0.85); ctx.fillRect(chat.left, y - 1, chat.width, 2);
      }
    },
  };

  // ---- STOP: Severance ----
  ANIMS.stop = {
    fx(t) {
      const n = neutral();
      let spin = 1, hole = n.hole, scale = 1, suck = 0, jets = n.jets;
      if (t >= 0.1 && t < 1.2) spin = lerp(-3, 0, easeOut(seg(t, 0.1, 1.2)));
      else if (t >= 1.2 && t < 3.4) spin = lerp(0, 0.3, seg(t, 1.2, 3.4));
      else if (t >= 3.4) spin = lerp(0.3, 1, ease(seg(t, 3.4, 5.6)));
      if (t >= 1.2 && t < 3.4) { hole = lerp(n.hole, 1, ease(seg(t, 1.2, 2.6))); scale = lerp(1, 0.74, ease(seg(t, 1.2, 2.8))); suck = seg(t, 1.2, 3.0) * 1.5; }
      else if (t >= 3.4) { hole = lerp(1, n.hole, ease(seg(t, 3.4, 5.4))); scale = lerp(0.74, 1, easeOut(seg(t, 3.4, 5.6))); }
      if (t >= 0.1 && t < 3.4) jets = lerp(n.jets, 0, seg(t, 0.1, 1.5));
      else if (t >= 3.4) jets = lerp(0, n.jets, seg(t, 3.4, 5.6));
      return { scale, spin, hole, jets, suck };
    },
    tint(t) { return t < 5.5 ? "error" : null; },
    ev(t, dt, s) {
      once("a", 0, () => {
        blackUntil = performance.now() + 70;
        flash = { col: COL.red, a: 0.55, decay: 2.2, age: 0 };
        if (window.GarminVoice) GarminVoice.stop();
        if (window.GarminMusic && GarminMusic.duck) GarminMusic.duck(0.12, 2600);
        sfx.drop(); sfx.glitch();
        cls("gm-fx-red", true); cls("gm-fx-glitch", true);
        GarminSphere.pulse(1.6);
      });
      once("bn", 0.3, () => banner("GENERATION HALTED", "USER OVERRIDE · LINK SEVERED", "red shake", 4800));
      once("voice", 0.6, () => speak("Halting, sir. As you wish."));
      once("noglitch", 1.4, () => cls("gm-fx-glitch", false));
      if (t > 0.1 && t < 1.2) {
        every("brake", 0.012, () => {
          const a = Math.random() * Math.PI * 2, r = s.S * 1.05;
          const tx = -Math.sin(a), ty = Math.cos(a);
          const v = rnd(250, 700);
          spark(s.cx + Math.cos(a) * r, s.cy + Math.sin(a) * r, -tx * v, -ty * v, rnd(0.3, 0.8), rnd(1.5, 3), Math.random() < 0.5 ? COL.orange : COL.red, 0.94);
        });
      }
      once("swell", 3.0, () => sfx.swell(2.4));
      if (t > 3.0 && t < 5.4) {
        every("asm", 0.01, () => {
          const a = Math.random() * Math.PI * 2, r = Math.max(W, H) * rnd(0.3, 0.6);
          const x = s.cx + Math.cos(a) * r, y = s.cy + Math.sin(a) * r;
          spark(x, y, (s.cx - x) * 1.6, (s.cy - y) * 1.6, 0.62, rnd(1.5, 2.8), Math.random() < 0.6 ? COL.cyan : COL.red, 1);
        });
      }
      once("restore", 5.5, () => {
        cls("gm-fx-red", false);
        sfx.ping(); GarminSphere.pulse(1.5);
        ring(s.cx, s.cy, s.S * 0.9, s.S * 3.4, 1.4, COL.cyan, 3, flatness());
      });
    },
    draw(t, s) {
      if (t > 0.1 && t < 1.4) glitchBars(Math.random() < 0.6 ? 1 : 0.3, [COL.red, COL.cyan]);
      if (t > 0.2 && t < 5.2) {
        const a = (t < 4.4 ? 1 : 1 - seg(t, 4.4, 5.2)) * (0.55 + 0.35 * Math.sin(t * 28));
        const m = 28, L = 90, j = () => (Math.random() < 0.2 ? rnd(-6, 6) : 0);
        ctx.globalCompositeOperation = "lighter";
        bracket(m + j(), m + j(), L, 1, 1, COL.red, a, false);
        bracket(W - m + j(), m + j(), L, -1, 1, COL.red, a, true);
        bracket(m + j(), H - m + j(), L, 1, -1, COL.red, a, true);
        bracket(W - m + j(), H - m + j(), L, -1, -1, COL.red, a, false);
      }
    },
  };

  // ---- engine ------------------------------------------------------------------------------
  function snapshot() {
    const f = GarminSphere.fx, st = GarminSphere.settings;
    return { scale: f.scale, spin: f.spin, hole: f.hole == null ? st.blackhole : f.hole, jets: f.jets == null ? st.jets : f.jets, suck: f.suck };
  }
  function resetSphere() {
    const f = GarminSphere.fx;
    f.scale = 1; f.spin = 1; f.hole = null; f.jets = null; f.suck = 0; f.tint = null;
  }

  function play(name, arg) {
    if (!isActive() || !ANIMS[name]) return;
    if (name === "done" && Date.now() - lastStop < 4500) return;
    if (run) {
      if (name === "done") { queued = { name, arg }; return; }
      if (PRIO[name] < PRIO[run.name] && run.t < 4) return;
    }
    ensure();
    const snap = run ? snapshot() : null;
    if (run) { clearClasses(); hideBanner(); }
    run = { name, arg, t: 0, dt: 0, fired: {}, acc: {}, snap };
    if (name === "stop") lastStop = Date.now();
    queued = name === "stop" ? null : queued;
    if (!raf) { lastT = performance.now(); raf = requestAnimationFrame(loop); }
  }

  function finish() {
    resetSphere();
    clearClasses();
    hideBanner();
    run = null;
    if (queued && isActive()) { const q = queued; queued = null; play(q.name, q.arg); }
  }

  function abort() {
    if (run) finish();
    queued = null;
    parts.length = 0; waves.length = 0; threads.length = 0; streaks.length = 0; flash = null;
    if (ctx) ctx.clearRect(0, 0, W, H);
  }

  function loop(now) {
    const dt = Math.min(0.05, (now - lastT) / 1000 || 0.016);
    lastT = now;
    if (run && !isActive()) { abort(); }
    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, W, H);

    let s = null;
    if (run) {
      run.t += dt; run.dt = dt;
      s = sphere();
      const A = ANIMS[run.name];
      const F = A.fx(run.t);
      const b = run.snap ? ease(clamp(run.t / 0.3)) : 1;
      const base = run.snap || F;
      const f = GarminSphere.fx;
      f.scale = lerp(base.scale, F.scale, b); f.spin = lerp(base.spin, F.spin, b);
      f.hole = lerp(base.hole, F.hole, b); f.jets = lerp(base.jets, F.jets, b); f.suck = lerp(base.suck, F.suck, b);
      f.tint = A.tint(run.t);
      A.ev(run.t, dt, s);
    }

    // persistent systems
    ctx.globalCompositeOperation = "lighter";
    for (let i = waves.length - 1; i >= 0; i--) {
      const w = waves[i]; w.age += dt;
      if (w.age < 0) continue;
      const p = w.age / w.dur;
      if (p >= 1) { waves.splice(i, 1); continue; }
      const r = lerp(w.r0, w.r1, easeOut(p));
      ctx.strokeStyle = rgba(w.col, (1 - p) * 0.85);
      ctx.lineWidth = w.w * (1 - p * 0.7) + 0.5;
      ctx.beginPath(); ctx.ellipse(w.x, w.y, r, r * w.flat, 0, 0, Math.PI * 2); ctx.stroke();
    }
    for (let i = threads.length - 1; i >= 0; i--) {
      const th = threads[i];
      const p = (run ? run.t : 99) - th.t0;
      if (p < 0) continue;
      const q = clamp(p / th.dur);
      if (q >= 1) { if (!th.hit) { th.hit = true; burst(th.ex, th.ey, 14, 220, th.col, 0.9, 2); } if (p > th.dur + 0.1) threads.splice(i, 1); continue; }
      const pt = (u) => ({
        x: (1 - u) * (1 - u) * th.sx + 2 * (1 - u) * u * th.cx + u * u * th.ex,
        y: (1 - u) * (1 - u) * th.sy + 2 * (1 - u) * u * th.cy + u * u * th.ey,
      });
      const e = ease(q);
      ctx.strokeStyle = rgba(th.col, 0.85); ctx.lineWidth = 2.2;
      ctx.beginPath();
      for (let k = 0; k <= 16; k++) { const u = Math.max(0, e - 0.3) + (k / 16) * Math.min(0.3, e); const c = pt(u); if (k === 0) ctx.moveTo(c.x, c.y); else ctx.lineTo(c.x, c.y); }
      ctx.stroke();
      const h = pt(e);
      ctx.fillStyle = rgba(COL.white, 0.95); ctx.fillRect(h.x - 2.5, h.y - 2.5, 5, 5);
      if (Math.random() < 0.5) spark(h.x, h.y, rnd(-40, 40), rnd(-40, 40), 0.4, 1.6, th.col, 0.95);
    }
    for (let i = streaks.length - 1; i >= 0; i--) {
      const st = streaks[i];
      st.x += st.v * dt;
      if (st.x >= st.tx) { burst(st.tx, st.y, 4, 160, st.col, 0.6, 1.8); streaks.splice(i, 1); continue; }
      const g = ctx.createLinearGradient(st.x - st.len, 0, st.x, 0);
      g.addColorStop(0, rgba(st.col, 0)); g.addColorStop(1, rgba(st.col, 0.9));
      ctx.fillStyle = g; ctx.fillRect(st.x - st.len, st.y - 1, st.len, 2);
    }
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i];
      p.life -= dt;
      if (p.life <= 0) { parts.splice(i, 1); continue; }
      const d = Math.pow(p.drag, dt * 60);
      p.vx *= d; p.vy *= d; p.x += p.vx * dt; p.y += p.vy * dt;
      ctx.fillStyle = rgba(p.col, (p.life / p.max) * 0.95);
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }

    if (run) {
      ANIMS[run.name].draw(run.t, s);
      if (run.t >= DUR) finish();
    }

    // full-screen flashes on top
    ctx.globalCompositeOperation = "source-over";
    if (performance.now() < blackUntil) { ctx.fillStyle = "rgba(0,0,0,0.92)"; ctx.fillRect(0, 0, W, H); }
    if (flash) {
      flash.age += dt;
      const a = flash.a * Math.max(0, 1 - flash.age * flash.decay);
      if (a <= 0.005) flash = null;
      else { ctx.fillStyle = rgba(flash.col, a); ctx.fillRect(0, 0, W, H); }
    }

    if (run || parts.length || waves.length || threads.length || streaks.length || flash) raf = requestAnimationFrame(loop);
    else { raf = 0; ctx.clearRect(0, 0, W, H); }
  }

  // ---- hooks into the existing UI --------------------------------------------------------------
  function wrap(name, fn) {
    const original = window[name];
    if (typeof original !== "function") return;
    window[name] = function (...args) {
      let ctxv;
      try { ctxv = fn.before ? fn.before(args) : undefined; } catch (_) { /* never break the app */ }
      const out = original.apply(this, args);
      try { if (fn.after) fn.after(args, ctxv, out); } catch (_) { /* never break the app */ }
      return out;
    };
  }

  function hook() {
    wrap("sendMessage", {
      before() {
        const text = (promptEl.value || "").trim();
        const has = text || stagedImages.length || stagedFiles.length;
        return !!has && !sending && !text.startsWith("/");
      },
      after(args, ok) { if (ok && isActive()) play("send"); },
    });
    wrap("selectAgent", {
      before(args) {
        switching = true;
        return !!args[0] && args[0] !== selectedAgent && !!selectedAgent;
      },
      after(args, change) { switching = false; if (change && isActive()) play("agent", args[0]); },
    });
    wrap("setWorkingState", {
      before() { return workingState; },
      after(args, prev) {
        if (switching || !isActive()) return;
        if (prev !== "idle" && workingState === "idle" && Date.now() - lastStop > 4500) play("done");
      },
    });
    wrap("interruptAgent", {
      before() { return workingState !== "idle"; },
      after(args, busy) { if (busy && isActive()) play("stop"); },
    });
  }

  api.play = play;
  api.abort = abort;
  Object.defineProperties(api, {
    running: { get() { return run ? run.name : ""; } },
    time: { get() { return run ? run.t : 0; } },
  });
  window.GarminFX = api;
  hook();
})();
