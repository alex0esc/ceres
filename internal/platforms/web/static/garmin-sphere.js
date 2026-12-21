"use strict";

/* =====================================================================
   GARMIN sphere: a shaded orb that morphs into a black hole.

   Pure canvas 2D, no libraries. The accretion disk is a particle system in
   3D (Keplerian speeds, slow inflow, respawn at the rim) projected with a
   perspective camera. Lensing is faked: particles behind the hole get a
   second, fainter image bent over the shadow, which gives the typical
   "halo over the top" look. State drives colour, speed and pulses.
   ===================================================================== */
(function () {
  const TAU = Math.PI * 2;
  const COLOR_BINS = 24;

  const PALETTE = {
    idle: { hot: [255, 209, 102], cool: [0, 240, 255], core: [0, 240, 255] },
    thinking: { hot: [200, 150, 255], cool: [0, 240, 255], core: [168, 85, 247] },
    speaking: { hot: [255, 209, 102], cool: [255, 244, 214], core: [255, 209, 102] },
    error: { hot: [255, 51, 102], cool: [255, 120, 90], core: [255, 51, 102] },
    success: { hot: [255, 224, 130], cool: [0, 255, 157], core: [0, 255, 157] },
    violet: { hot: [255, 120, 255], cool: [150, 110, 255], core: [168, 85, 247] },
    gold: { hot: [255, 235, 160], cool: [255, 190, 70], core: [255, 209, 102] },
  };

  // Transient overrides driven by the cinematic animations (garmin-fx.js).
  const fx = { scale: 1, spin: 1, hole: null, jets: null, suck: 0, tint: null };
  function holeNow() { return fx.hole == null ? settings.blackhole : fx.hole; }
  function jetsNow() { return fx.jets == null ? settings.jets : fx.jets; }

  const settings = {
    particles: 9000,
    glow: 1.4,
    scale: 1.0,
    spin: 1.0,
    blackhole: 0.0, // 0 = shaded orb, 1 = black hole
    lensing: 1.0,
    jets: 1.0,
    stars: 1.0,
  };

  const view = { yaw: 0.4, pitch: 0.3, zoom: 1 };
  const target = { yaw: 0.4, pitch: 0.3, zoom: 1 };
  let userActiveUntil = 0;

  let canvas = null;
  let ctx = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let state = "idle";
  let colorMix = { hot: [255, 209, 102], cool: [0, 240, 255], core: [0, 240, 255] };
  let energy = 0; // smoothed speech/thinking energy 0..1
  let energyTarget = 0;
  let extEnergy = 0; // music bass, set from garmin-music.js
  let pulses = [];
  let running = false;
  let lastT = 0;
  let time = 0;

  // Particle storage (typed arrays, grown on demand).
  let N = 0;
  let pr, pa, pw, py, ps, pc; // radius, angle, angular speed, height, size, colour seed
  let stars = [];
  let jetP = [];

  const bins = [];
  for (let i = 0; i < COLOR_BINS; i++) bins.push([]);

  function rnd(a, b) { return a + Math.random() * (b - a); }

  function rOuter() { return 3.3; }
  function rInner() { return 1.18; }

  function spawnOne(i, fresh) {
    const t = Math.random();
    // More mass near the hole (power law) with a long thin tail.
    const r = rInner() + (rOuter() - rInner()) * Math.pow(t, fresh ? 2.1 : 1.1);
    pr[i] = r;
    pa[i] = Math.random() * TAU;
    pw[i] = 0.9 / Math.pow(r, 1.5) * rnd(0.9, 1.1);
    py[i] = (Math.random() - 0.5) * 0.035 * r * (Math.random() < 0.06 ? 5 : 1);
    ps[i] = Math.random() < 0.06 ? rnd(2.2, 3.4) : rnd(1.0, 1.9);
    pc[i] = Math.random();
  }

  function ensureParticles() {
    const want = Math.max(500, Math.round(settings.particles));
    if (want === N) return;
    const keep = Math.min(N, want);
    const nr = new Float32Array(want), na = new Float32Array(want), nw = new Float32Array(want);
    const ny = new Float32Array(want), ns = new Float32Array(want), nc = new Float32Array(want);
    if (N) { nr.set(pr.subarray(0, keep)); na.set(pa.subarray(0, keep)); nw.set(pw.subarray(0, keep)); ny.set(py.subarray(0, keep)); ns.set(ps.subarray(0, keep)); nc.set(pc.subarray(0, keep)); }
    pr = nr; pa = na; pw = nw; py = ny; ps = ns; pc = nc;
    for (let i = keep; i < want; i++) spawnOne(i, true);
    N = want;
  }

  function ensureStars() {
    if (stars.length) return;
    for (let i = 0; i < 260; i++) stars.push({ x: Math.random(), y: Math.random(), z: Math.random(), tw: Math.random() * TAU });
  }

  function mixColor(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }
  function rgba(c, a) { return `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`; }

  function resize() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.max(100, rect.width);
    height = Math.max(100, rect.height);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function setState(next) {
    if (!PALETTE[next]) next = "idle";
    state = next;
    if (next === "thinking") energyTarget = 0.7;
    else if (next === "speaking") energyTarget = 0.9;
    else if (next === "error") energyTarget = 0.5;
    else energyTarget = 0.12;
  }

  function pulse(strength) {
    pulses.push({ t: 0, s: strength || 1 });
    if (pulses.length > 10) pulses.shift();
    energy = Math.min(1, energy + 0.25 * (strength || 1));
  }

  function project(x, y, z, cam) {
    // Rotate by yaw (around Y) then pitch (around X).
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
    const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    const x1 = x * cy - z * sy;
    const z1 = x * sy + z * cy;
    const y1 = y * cp - z1 * sp;
    const z2 = y * sp + z1 * cp;
    const f = cam / (cam + z2);
    return { x: x1 * f, y: y1 * f, z: z2, f };
  }

  function drawStars(cx, cy, dt) {
    if (settings.stars <= 0) return;
    ctx.globalCompositeOperation = "lighter";
    for (const s of stars) {
      s.tw += dt * (1 + s.z * 2);
      const a = (0.25 + 0.5 * s.z) * (0.6 + 0.4 * Math.sin(s.tw)) * settings.stars;
      const px = ((s.x * width + view.yaw * 14 * (0.2 + s.z)) % width + width) % width;
      const py2 = ((s.y * height + view.pitch * 10 * (0.2 + s.z)) % height + height) % height;
      ctx.fillStyle = `rgba(210,225,255,${a.toFixed(3)})`;
      const sz = 0.6 + s.z * 1.3;
      ctx.fillRect(px, py2, sz, sz);
    }
  }

  function drawBackGlow(cx, cy, S) {
    const hot = colorMix.hot, cool = colorMix.cool;
    const g1 = ctx.createRadialGradient(cx, cy, S * 0.3, cx, cy, S * 3.6);
    g1.addColorStop(0, rgba(cool, 0.22 * settings.glow));
    g1.addColorStop(0.35, rgba(hot, 0.07 * settings.glow));
    g1.addColorStop(1, "rgba(0,0,0,0)");
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = g1;
    ctx.fillRect(0, 0, width, height);
  }

  function drawShadedOrb(cx, cy, S, alpha) {
    if (alpha <= 0.01) return;
    const core = colorMix.core;
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = alpha;
    const g = ctx.createRadialGradient(cx - S * 0.35, cy - S * 0.38, S * 0.05, cx, cy, S * 1.02);
    g.addColorStop(0, "rgba(232,255,255,0.98)");
    g.addColorStop(0.14, rgba(core, 0.9));
    g.addColorStop(0.42, "rgba(11,58,83,0.96)");
    g.addColorStop(0.74, "rgba(5,12,23,0.98)");
    g.addColorStop(1, "rgba(2,4,9,1)");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, S, 0, TAU); ctx.fill();
    // wireframe latitudes/longitudes
    ctx.save();
    ctx.beginPath(); ctx.arc(cx, cy, S - 1, 0, TAU); ctx.clip();
    ctx.strokeStyle = rgba(core, 0.32);
    ctx.lineWidth = 1;
    for (let k = -2; k <= 2; k++) {
      ctx.beginPath();
      ctx.ellipse(cx, cy + k * S * 0.34 * Math.cos(view.pitch), S * Math.sqrt(Math.max(0.05, 1 - Math.pow(k * 0.34, 2))), Math.abs(S * 0.3 * Math.sin(view.pitch)) + 2, 0, 0, TAU);
      ctx.stroke();
    }
    for (let k = 0; k < 6; k++) {
      const ang = view.yaw + (k * Math.PI) / 6;
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.abs(S * Math.cos(ang)) + 1, S, 0, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
    // rim light
    ctx.strokeStyle = rgba(core, 0.85);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, S, 0, TAU); ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function drawHoleCore(cx, cy, S, alpha) {
    if (alpha <= 0.01) return;
    const hot = colorMix.hot;
    const rh = S * 0.92; // event horizon shadow
    ctx.globalAlpha = alpha;
    // Photon ring: thin bright circle with a soft halo.
    ctx.globalCompositeOperation = "lighter";
    for (let i = 0; i < 4; i++) {
      ctx.strokeStyle = rgba(hot, (0.5 / (i + 1)) * settings.glow * (0.8 + energy * 0.6));
      ctx.lineWidth = 1.2 + i * 3.4;
      ctx.beginPath(); ctx.arc(cx, cy, rh * 1.05 + i * 0.5, 0, TAU); ctx.stroke();
    }
    ctx.strokeStyle = `rgba(255,255,255,${(0.75 * Math.min(1, settings.glow)).toFixed(2)})`;
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.arc(cx, cy, rh * 1.045, 0, TAU); ctx.stroke();
    // Shadow (drawn with source-over so it hides the back particles behind it).
    ctx.globalCompositeOperation = "source-over";
    const g = ctx.createRadialGradient(cx, cy, rh * 0.2, cx, cy, rh * 1.02);
    g.addColorStop(0, "rgba(0,0,0,1)");
    g.addColorStop(0.82, "rgba(0,0,0,1)");
    g.addColorStop(1, "rgba(0,0,0,0.92)");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, rh, 0, TAU); ctx.fill();
    ctx.globalAlpha = 1;
  }

  function colorForBin(b) {
    const t = b / (COLOR_BINS - 1);
    return mixColor(colorMix.hot, colorMix.cool, t);
  }

  function drawParticles(cx, cy, S, dt, pass) {
    // pass 'back' draws particles behind the hole plane, 'front' the others.
    const cam = 6.0;
    const hole = holeNow();
    const lens = settings.lensing * hole;
    const speed = settings.spin * fx.spin * (1 + energy * 1.6) * dt * 1.4;
    for (let b = 0; b < COLOR_BINS; b++) bins[b].length = 0;

    for (let i = 0; i < N; i++) {
      if (pass === "back") {
        pa[i] += pw[i] * speed;
        pr[i] -= (0.0006 + energy * 0.0016 + fx.suck * 0.012) * dt * 60 * 0.35; // slow inflow
        if (pr[i] < rInner() * (0.98 + 0.04 * (1 - hole))) spawnOne(i, false), pr[i] = rOuter() * rnd(0.85, 1);
      }
      const r = pr[i];
      const x = Math.cos(pa[i]) * r;
      const z = Math.sin(pa[i]) * r;
      const y = py[i] * (1 + Math.sin(time * 0.7 + pc[i] * 9) * 0.25);
      const p = project(x, y, z, cam);
      const behind = p.z > 0;
      if (hole < 0.5 && r > 2.5) continue; // orb mode: keep the ring compact
      if (pass === "back" ? !behind : behind) continue;

      // Brightness: Doppler beaming (side moving toward camera brighter), falloff outward.
      const vx = -Math.sin(pa[i]);
      const dop = 0.65 + 0.35 * (vx * Math.cos(view.yaw) - Math.cos(pa[i]) * Math.sin(view.yaw)) * 1.0;
      const heat = 1 - (r - rInner()) / (rOuter() - rInner());
      const a = Math.min(1, (0.4 + heat * 1.1) * dop * p.f * settings.glow * (0.7 + pc[i] * 0.5) * (0.4 + 0.6 * hole));
      const bin = Math.max(0, Math.min(COLOR_BINS - 1, Math.round((1 - Math.pow(heat, 0.8)) * (COLOR_BINS - 1))));
      const sx = cx + p.x * S;
      const sy = cy + p.y * S;
      const sz = ps[i] * p.f * (0.8 + energy * 0.4);
      bins[bin].push(sx, sy, sz, a);

      // Lensed image of the back of the disk, bent over/under the shadow.
      if (pass === "back" && lens > 0.02 && r < 2.1) {
        const lx = Math.cos(pa[i]) * r * 0.98;
        const ly = -Math.sqrt(Math.max(0, r * r - lx * lx)) * (0.55 + 0.35 * Math.abs(Math.sin(view.pitch)));
        const flip = z < 0 ? 1 : -1;
        const lp = project(0, 0, 0, cam);
        const lxs = cx + (lx * Math.cos(view.yaw * 0.0) ) * S * lp.f;
        const lys = cy + ly * S * (z < 0 ? 1 : -0.62) * lp.f;
        bins[bin].push(lxs, lys, sz * 0.9, a * 0.55 * lens);
      }
    }

    ctx.globalCompositeOperation = "lighter";
    for (let b = 0; b < COLOR_BINS; b++) {
      const arr = bins[b];
      if (!arr.length) continue;
      const col = colorForBin(b);
      for (let k = 0; k < arr.length; k += 4) {
        ctx.fillStyle = rgba(col, arr[k + 3].toFixed(2));
        const sz = arr[k + 2];
        ctx.fillRect(arr[k] - sz * 0.5, arr[k + 1] - sz * 0.5, sz, sz);
      }
    }
  }

  function drawJets(cx, cy, S, dt) {
    const jv = jetsNow();
    if (jv <= 0.02) return;
    const target = Math.round(160 * jv);
    while (jetP.length < target) jetP.push({ t: Math.random(), side: Math.random() < 0.5 ? 1 : -1, a: Math.random() * TAU, w: rnd(0.02, 0.12) });
    if (jetP.length > target) jetP.length = target;
    const cam = 6.0;
    ctx.globalCompositeOperation = "lighter";
    for (const j of jetP) {
      j.t += dt * (0.25 + energy * 0.9);
      if (j.t > 1) { j.t = 0; j.a = Math.random() * TAU; j.w = rnd(0.02, 0.12); }
      const h = 0.9 + j.t * 3.2;
      const spread = j.w * (0.4 + j.t * 1.6);
      const p = project(Math.cos(j.a + j.t * 6) * spread, h * j.side, Math.sin(j.a + j.t * 6) * spread, cam);
      const a = (1 - j.t) * 0.55 * jv * settings.glow;
      ctx.fillStyle = rgba(colorMix.cool, a.toFixed(2));
      const sz = 1.4 * p.f * (1 - j.t * 0.5);
      ctx.fillRect(cx + p.x * S - sz / 2, cy + p.y * S - sz / 2, sz, sz);
    }
  }

  function drawPulses(cx, cy, S, dt) {
    ctx.globalCompositeOperation = "lighter";
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      p.t += dt * 0.9;
      if (p.t >= 1) { pulses.splice(i, 1); continue; }
      const r = S * (1.05 + p.t * 2.6);
      ctx.strokeStyle = rgba(colorMix.hot, ((1 - p.t) * 0.45 * p.s).toFixed(3));
      ctx.lineWidth = 2 + (1 - p.t) * 4;
      ctx.beginPath(); ctx.ellipse(cx, cy, r, r * Math.max(0.22, Math.abs(Math.sin(view.pitch))), 0, 0, TAU); ctx.stroke();
    }
  }


  // ---- Figma "orb" decoration: tick wheel, rings, orbits, floor ----------
  const ORBITS = [
    { rx: 1.62, ry: 0.42, rot: -0.28, col: "cool", w: 2.2, dash: null },
    { rx: 1.48, ry: 0.34, rot: 0.38, col: "hot", w: 1.8, dash: [8, 5] },
    { rx: 1.56, ry: 0.56, rot: 0.14, col: "pu", w: 1.5, dash: [3, 6] },
  ];

  function orbitArc(cx, cy, S, o, front, alpha) {
    const c = o.col === "pu" ? [192, 132, 252] : colorMix[o.col];
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(o.rot + Math.sin(time * 0.15) * 0.04);
    ctx.setLineDash(o.dash || []);
    ctx.lineDashOffset = -time * 14;
    ctx.lineCap = "round";
    ctx.globalCompositeOperation = "lighter";
    const passes = front ? 3 : 1;
    for (let i = 0; i < passes; i++) {
      ctx.strokeStyle = rgba(c, (front ? [0.22, 0.45, 0.95][i] : 0.22) * alpha * Math.min(1.3, settings.glow));
      ctx.lineWidth = front ? o.w + (2 - i) * 3 : o.w;
      ctx.beginPath();
      ctx.ellipse(0, 0, o.rx * S, o.ry * S * (0.55 + Math.abs(Math.sin(view.pitch)) * 1.1), 0, front ? 0 : Math.PI, front ? Math.PI : TAU);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawFloor(cx, cy, S, alpha) {
    const fy = cy + S * 1.42;
    const w = S * 3.6;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = alpha;
    // cast shadow + reflection glow
    const g = ctx.createRadialGradient(cx, fy, 0, cx, fy, S * 1.5);
    g.addColorStop(0, rgba(colorMix.cool, 0.28 * settings.glow));
    g.addColorStop(0.5, rgba(colorMix.hot, 0.08 * settings.glow));
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.translate(cx, fy); ctx.scale(1, 0.18); ctx.translate(-cx, -fy);
    ctx.fillStyle = g; ctx.fillRect(cx - S * 2, fy - S * 2, S * 4, S * 4);
    ctx.restore();
    // perspective grid
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "lighter";
    const rows = 8;
    for (let i = 0; i < rows; i++) {
      const f = Math.pow((i + 1) / rows, 1.8);
      const y = fy - S * 0.14 + f * S * 0.62;
      ctx.strokeStyle = rgba(colorMix.cool, (0.1 + f * 0.3) * 0.9);
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx - w * (0.3 + f * 0.7) / 2, y); ctx.lineTo(cx + w * (0.3 + f * 0.7) / 2, y); ctx.stroke();
    }
    for (let k = -6; k <= 6; k++) {
      ctx.strokeStyle = k === 0 ? rgba(colorMix.hot, 0.35) : rgba(colorMix.cool, 0.2);
      ctx.beginPath(); ctx.moveTo(cx + k * S * 0.14, fy - S * 0.14); ctx.lineTo(cx + k * S * 0.5, fy + S * 0.48); ctx.stroke();
    }
    ctx.restore();
  }

  function drawWheel(cx, cy, S, alpha) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "lighter";
    const rot = time * 0.08 * settings.spin;
    ctx.rotate(rot);
    for (let d = 0; d < 360; d += 5) {
      const a = (d * Math.PI) / 180;
      const major90 = d % 90 === 0, major30 = d % 30 === 0;
      const r1 = S * (major30 ? 1.3 : d % 15 === 0 ? 1.34 : 1.37);
      const r2 = S * 1.42;
      ctx.strokeStyle = major90 ? rgba(colorMix.hot, 0.95) : major30 ? rgba(colorMix.cool, 0.9) : "rgba(143,155,196,.45)";
      ctx.lineWidth = major90 ? 2 : 1;
      ctx.beginPath(); ctx.moveTo(Math.cos(a) * r1, Math.sin(a) * r1); ctx.lineTo(Math.cos(a) * r2, Math.sin(a) * r2); ctx.stroke();
    }
    ctx.rotate(-rot);
    const rings = [
      [1.5, colorMix.cool, 0.34, [2, 6], 1], [1.25, [192, 132, 252], 0.4, [12, 8], 1.4], [1.16, colorMix.hot, 0.65, [38, 18, 12, 18], 1.8],
    ];
    for (const [r, c, a, dash, lw] of rings) {
      ctx.setLineDash(dash);
      ctx.lineDashOffset = -time * (r > 1.3 ? -6 : 18);
      ctx.strokeStyle = rgba(c, a * Math.min(1.3, settings.glow));
      ctx.lineWidth = lw;
      ctx.beginPath(); ctx.arc(0, 0, S * r, 0, TAU); ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.font = "500 10px IBM Plex Mono, monospace";
    ctx.fillStyle = rgba(colorMix.hot, 0.95);
    ctx.textAlign = "center";
    ctx.fillText("000°", 0, -S * 1.5 - 6);
    ctx.fillText("180°", 0, S * 1.5 + 14);
    ctx.fillStyle = rgba(colorMix.cool, 0.95);
    ctx.fillText("090°", S * 1.5 + 22, 4);
    ctx.fillText("270°", -S * 1.5 - 22, 4);
    ctx.restore();
  }

  function flare(x, y, size, col, alpha) {
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    const g = ctx.createRadialGradient(x, y, 0, x, y, size);
    g.addColorStop(0, rgba([255, 255, 255], alpha));
    g.addColorStop(0.25, rgba(col, alpha * 0.55));
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - size, y - size, size * 2, size * 2);
    ctx.strokeStyle = rgba([255, 255, 255], alpha * 0.9);
    ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(x - size * 1.5, y); ctx.lineTo(x + size * 1.5, y); ctx.moveTo(x, y - size * 0.7); ctx.lineTo(x, y + size * 0.7); ctx.stroke();
    ctx.restore();
  }

  function drawOrbBack(cx, cy, S, alpha) {
    if (alpha <= 0.01) return;
    drawFloor(cx, cy, S, alpha);
    drawWheel(cx, cy, S, alpha);
    for (const o of ORBITS) orbitArc(cx, cy, S, o, false, alpha);
  }

  function drawOrbFront(cx, cy, S, alpha) {
    if (alpha <= 0.01) return;
    for (const o of ORBITS) orbitArc(cx, cy, S, o, true, alpha);
    ctx.globalAlpha = alpha;
    flare(cx - S * 0.42, cy - S * 0.88, S * 0.2, colorMix.cool, 0.85);
    const sat = time * 0.35;
    flare(cx + Math.cos(sat) * S * 1.6, cy + Math.sin(sat) * S * 0.55 - S * 0.2, S * 0.12, colorMix.hot, 0.8);
    ctx.globalAlpha = 1;
  }

  function frame(t) {
    if (!running) return;
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (t - lastT) / 1000 || 0.016);
    lastT = t;
    time += dt;
    ensureParticles();

    // Ease the camera towards the targets; idle slow drift unless the user is steering.
    const steering = performance.now() < userActiveUntil;
    if (!steering) target.yaw += dt * 0.07 * settings.spin;
    view.yaw += (target.yaw - view.yaw) * Math.min(1, dt * 6);
    view.pitch += (target.pitch - view.pitch) * Math.min(1, dt * 6);
    view.zoom += (target.zoom - view.zoom) * Math.min(1, dt * 6);

    // Colour and energy easing.
    const pal = PALETTE[fx.tint] || PALETTE[state];
    for (const k of ["hot", "cool", "core"]) colorMix[k] = mixColor(colorMix[k], pal[k], Math.min(1, dt * 3));
    energyTarget = state === "speaking" ? 0.55 + 0.35 * Math.abs(Math.sin(time * 6.3) * Math.sin(time * 2.1)) : energyTarget;
    energyTarget = Math.max(energyTarget, extEnergy);
    energy += (energyTarget - energy) * Math.min(1, dt * 3);

    const cx = width * 0.5;
    const cy = height * 0.5;
    const S = Math.min(width, height) * 0.22 * settings.scale * fx.scale * view.zoom * (1 + energy * 0.03);

    ctx.globalCompositeOperation = "source-over";
    ctx.clearRect(0, 0, width, height);
    drawStars(cx, cy, dt);
    drawBackGlow(cx, cy, S);
    drawJets(cx, cy, S, dt);

    const bh = holeNow();
    drawOrbBack(cx, cy, S, 1 - bh);
    drawParticles(cx, cy, S, dt, "back");
    drawShadedOrb(cx, cy, S * 0.98, 1 - bh);
    drawHoleCore(cx, cy, S, bh);
    drawParticles(cx, cy, S, dt, "front");
    drawOrbFront(cx, cy, S, 1 - bh);
    drawPulses(cx, cy, S, dt);
    ctx.globalCompositeOperation = "source-over";
  }

  // ---- pointer steering -------------------------------------------------
  function bindPointer() {
    let drag = null;
    canvas.addEventListener("pointerdown", (e) => {
      drag = { x: e.clientX, y: e.clientY };
      canvas.setPointerCapture(e.pointerId);
      userActiveUntil = performance.now() + 2500;
    });
    canvas.addEventListener("pointermove", (e) => {
      if (!drag) return;
      target.yaw += (e.clientX - drag.x) * 0.008;
      target.pitch = Math.max(0.05, Math.min(1.5, target.pitch + (e.clientY - drag.y) * 0.006));
      drag = { x: e.clientX, y: e.clientY };
      userActiveUntil = performance.now() + 2500;
    });
    const end = () => { drag = null; };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      target.zoom = Math.max(0.5, Math.min(2.2, target.zoom * (e.deltaY < 0 ? 1.08 : 0.93)));
    }, { passive: false });
    canvas.addEventListener("dblclick", () => { settings.blackhole = settings.blackhole > 0.5 ? 0 : 1; });
  }

  function start(el) {
    if (running) return;
    canvas = el;
    ctx = canvas.getContext("2d");
    ensureStars();
    resize();
    bindPointer();
    window.addEventListener("resize", resize);
    if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas);
    running = true;
    lastT = performance.now();
    requestAnimationFrame(frame);
  }

  function stop() { running = false; }

  window.GarminSphere = {
    start, stop, resize, setState, pulse, settings, fx,
    get canvas() { return canvas; },
    get colors() { return colorMix; },
    steer(o) {
      if (typeof o.yaw === "number") target.yaw = o.yaw;
      if (typeof o.dyaw === "number") target.yaw += o.dyaw;
      if (typeof o.dpitch === "number") target.pitch = Math.max(0.05, Math.min(1.5, target.pitch + o.dpitch));
      if (typeof o.zoom === "number") target.zoom = Math.max(0.5, Math.min(2.2, o.zoom));
      userActiveUntil = performance.now() + 1500;
    },
    setExternalEnergy(v) { extEnergy = Math.max(0, Math.min(1, v)); },
    get zoom() { return target.zoom; },
    get pitch() { return view.pitch; },
    get state() { return state; },
    get energy() { return energy; },
  };
})();
