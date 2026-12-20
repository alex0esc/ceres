"use strict";

/* =====================================================================
   GARMIN mode: over-the-top JARVIS vibeslop on top of the normal UI.

   Everything here is additive. The classic UI keeps working untouched; this
   file injects a stage (sphere, HUD, TWEAK console, ticker), wraps a few
   globals to observe the agent (working state, finished messages, connection)
   and drives voice and sphere from them. Toggle: bottom-left button,
   ?garmin in the URL, or the G key outside input fields.
   ===================================================================== */
(function () {
  const KEY = "ceres-garmin";
  const NAME = "G.A.R.M.I.N.";
  let built = false;
  let active = false;
  let state = "idle"; // idle | thinking | speaking | error
  let connection = "connecting";
  let stage = null;
  const refs = {};
  let tickTimer = 0;
  let waveFrame = 0;
  const counters = { engagement: 14323, xp: 48910, hype: 9.4, streak: 12, load: 74 };

  const SLIDERS = [
    { key: "glow", label: "GLOW INTENSITY", min: 0.2, max: 2.4, step: 0.05, fmt: (v) => Math.round(v * 100) + "%" },
    { key: "scale", label: "SPHERE SCALE", min: 0.6, max: 1.8, step: 0.02, fmt: (v) => Math.round(v * 100) + "%" },
    { key: "spin", label: "ROTATION SPEED", min: 0, max: 4, step: 0.05, fmt: (v) => v.toFixed(2) + " rad/s" },
    { key: "particles", label: "PARTICLE COUNT", min: 1000, max: 16000, step: 500, fmt: (v) => Math.round(v).toLocaleString("en-US") },
    { key: "blackhole", label: "BLACK HOLE", min: 0, max: 1, step: 0.01, fmt: (v) => Math.round(v * 100) + "%" },
    { key: "lensing", label: "LENSING", min: 0, max: 1.6, step: 0.05, fmt: (v) => Math.round(v * 100) + "%" },
    { key: "jets", label: "POLAR JETS", min: 0, max: 2, step: 0.05, fmt: (v) => Math.round(v * 100) + "%" },
    { key: "stars", label: "STARFIELD", min: 0, max: 2, step: 0.05, fmt: (v) => Math.round(v * 100) + "%" },
  ];
  const VOICE_SLIDERS = [
    { key: "rate", label: "VOICE RATE", min: 0.6, max: 1.4, step: 0.02, fmt: (v) => v.toFixed(2) + "×" },
    { key: "pitch", label: "VOICE PITCH", min: 0.4, max: 1.4, step: 0.02, fmt: (v) => v.toFixed(2) },
  ];

  function el(tag, cls, html) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (html != null) node.innerHTML = html;
    return node;
  }

  function sliderRow(def, target, onChange) {
    const row = el("label", "gm-slider");
    const val = el("span", "gm-slider-val");
    const lab = el("span", "gm-slider-label");
    lab.textContent = def.label;
    const input = document.createElement("input");
    input.type = "range";
    input.min = def.min; input.max = def.max; input.step = def.step;
    input.value = target[def.key];
    const paint = () => {
      val.textContent = def.fmt(Number(input.value));
      const pct = ((input.value - def.min) / (def.max - def.min)) * 100;
      input.style.setProperty("--p", pct + "%");
    };
    input.addEventListener("input", () => { target[def.key] = Number(input.value); paint(); if (onChange) onChange(def.key); });
    paint();
    const head = el("span", "gm-slider-head");
    head.append(lab, val);
    row.append(head, input);
    row._sync = () => { input.value = target[def.key]; paint(); };
    return row;
  }

  function build() {
    if (built) return;
    built = true;
    const app = document.getElementById("app");
    const sidebarEl = document.getElementById("left-sidebar");

    const hud = el("div", "gm-hud", `
      <span class="gm-dot"></span>
      <span class="gm-title">CERES // GARMIN-OS</span>
      <span class="gm-badge cyan">MARK XLII</span><span class="gm-badge gold">ROYAL SPEC</span>
      <span class="gm-stat"><i>NEURAL LOAD</i><span class="gm-bar"><u id="gm-load-bar"></u></span><b class="cy" data-k="load">74%</b></span>
      <span class="gm-stat hide-md"><i>ENGAGEMENT</i><b class="go" data-k="engagement">14,323 ▲</b></span>
      <span class="gm-stat hide-md"><i>STREAK</i><b class="gr" data-k="streak">×12</b></span>
      <span class="gm-stat hide-lg"><i>VO₂ MAX</i><b class="cy">52.7</b></span>
      <span class="gm-stat hide-lg"><i>BODY BAT</i><b class="gr">87%</b></span>
      <span class="gm-stat hide-lg"><i>HYPE</i><b class="pu" data-k="hype">9.4 GW</b></span>
      <span class="gm-stat hide-md"><i>XP</i><b class="go" data-k="xp">48,910</b></span>
      <span class="gm-stat hide-lg"><i>SATS</i><b class="cy">47/47</b></span>
      <span class="gm-stat"><i>♪</i><b class="go" data-k="music">STANDBY</b></span>
      <span class="gm-stat hide-lg"><i>CONN</i><b class="gr" data-k="conn">LINK</b></span>
      <span class="gm-spacer"></span>
      <button type="button" class="gm-btn" data-act="voice" title="Toggle voice">VOICE: OFF</button>
      <button type="button" class="gm-btn" data-act="exit">EXIT GARMIN</button>`);
    refs.hud = hud;

    const ticker = el("div", "gm-ticker", `<span class="gm-dot red"></span><div class="gm-ticker-track"><span>LIVE · LUNAR ORBIT NOMINAL · 47/47 SATS SYNCED · VO₂ MAX 52.7 (SHAREHOLDERS PLACATED) · QUEEN NOTIFIED: FALSE · TEA: 68.4°C · HYPE: 118% · DISRUPTING HUMANITY · EGO SHIELD 100% · MARS DELTA-V 4.28 km/s ·&nbsp;</span><span>LIVE · LUNAR ORBIT NOMINAL · 47/47 SATS SYNCED · VO₂ MAX 52.7 (SHAREHOLDERS PLACATED) · QUEEN NOTIFIED: FALSE · TEA: 68.4°C · HYPE: 118% · DISRUPTING HUMANITY · EGO SHIELD 100% · MARS DELTA-V 4.28 km/s ·&nbsp;</span></div>`);

    stage = el("section", "gm-stage");
    stage.id = "garmin-stage";
    stage.innerHTML = `
      <div class="gm-window">
        <canvas id="gm-canvas"></canvas>
        <div class="gm-corner tl"></div><div class="gm-corner tr"></div><div class="gm-corner bl"></div><div class="gm-corner br"></div>
        <div class="gm-card gm-card-a"><div class="gm-card-h"><span class="gm-dot"></span><b id="gm-state-title">IDLE · ROYAL PROTOCOL</b></div>
          <div>AZ <span data-k="az">142.8</span>° · EL +38.4° · 7.66 km/s</div><div class="cy">BRITISHNESS 99.8% · PITCH <span data-k="pitch">+2.4</span> Hz</div></div>
        <div class="gm-card gm-card-b"><div class="gm-card-h gold"><b>ACHIEVEMENT UNLOCKED</b><em>+120 XP</em></div>
          <div class="gm-ach" id="gm-ach">Iron Lungs of Luna</div><div class="dim" id="gm-ach-sub">VO₂ max +4.5 · 47 of 112</div></div>
        <div class="gm-wing l1"><i>HEART RATE</i><b class="gr" data-k="hr">54</b><span>BPM · CALM</span></div>
        <div class="gm-wing l2"><i>ORBITAL PACE</i><b class="cy">3:42</b><span>/AU · 188 rpm</span></div>
        <div class="gm-wing r1"><i>SAT-CONSTELLATION</i><b class="cy">47 / 47</b><span>LUNAR LOCK 99.98%</span></div>
        <div class="gm-wing l3"><i>TRAINING LOAD</i><b class="pu">842</b><span>PEAK · 7 SESSIONS</span></div>
        <div class="gm-wing r3"><i>SOLAR FLUX</i><b class="cy">1,361</b><span>W/m² · GRAV 0.165 g</span></div>
        <div class="gm-wing r2"><i>ROYAL STEWARD</i><b class="go" data-k="tea">68.4°C</b><span>EARL GREY · STEEPED</span></div>
        <div class="gm-hint">DRAG = ROTATE · WHEEL = ZOOM · DOUBLE-CLICK = ORB / BLACK HOLE</div>
      </div>
      <div class="gm-dock">
        <div class="gm-chips" id="gm-chips">
          <span data-s="idle">IDLE</span><span data-s="thinking">THINKING</span><span data-s="speaking">SPEAKING</span><span data-s="error">ERROR</span>
        </div>
        <div class="gm-wave" id="gm-wave"></div>
        <div class="gm-tweak" id="gm-tweak">
          <div class="gm-tweak-h"><span class="gm-dot cyan"></span><b>TWEAK // SYSTEM OVERRIDE</b><em>● LIVE</em><button type="button" class="gm-mini" data-act="reset">RESET</button></div>
          <div class="gm-tweak-grid" id="gm-tweak-grid"></div>
          <div class="gm-toggles" id="gm-toggles"></div>
        </div>
        <div class="gm-cam" id="gm-cam">
          <div class="gm-cam-h"><b>CAM-04 · LUNAR DECK</b><em id="gm-cam-rec">OFF</em></div>
          <div class="gm-cam-view"><video id="gm-video" playsinline muted></video><canvas id="gm-hand"></canvas><div class="gm-cam-off" id="gm-cam-off">CAMERA OFF</div></div>
          <div class="gm-gesture"><i>GESTURE</i><b id="gm-gesture">—</b></div>
          <button type="button" class="gm-btn small" data-act="cam">ENABLE HAND TRACKING</button>
        </div>
      </div>`;
    app.insertBefore(stage, sidebarEl.nextSibling);
    document.body.prepend(hud);
    document.body.append(ticker);

    // Waveform bars
    const wave = stage.querySelector("#gm-wave");
    for (let i = 0; i < 38; i++) wave.append(el("i"));
    refs.bars = Array.from(wave.children);

    // Sliders
    const grid = stage.querySelector("#gm-tweak-grid");
    refs.sliders = [];
    for (const def of SLIDERS) { const row = sliderRow(def, GarminSphere.settings); grid.append(row); refs.sliders.push(row); }
    for (const def of VOICE_SLIDERS) { const row = sliderRow(def, GarminVoice.config); grid.append(row); refs.sliders.push(row); }

    // Toggles
    const toggles = stage.querySelector("#gm-toggles");
    refs.toggles = {};
    const mk = (key, label, get, set) => {
      const b = el("button", "gm-toggle", `<span>${label}</span><i></i>`);
      b.type = "button";
      const paint = () => b.classList.toggle("on", !!get());
      b.addEventListener("click", () => { set(!get()); paint(); });
      paint();
      toggles.append(b);
      refs.toggles[key] = { b, paint };
    };
    mk("voice", "VOICE", () => GarminVoice.config.enabled, (v) => (v ? enableVoice() : disableVoice()));
    mk("hole", "BLACK HOLE", () => GarminSphere.settings.blackhole > 0.5, (v) => { GarminSphere.settings.blackhole = v ? 1 : 0; syncSliders(); });
    mk("fx", "ANIMATIONS", () => !window.GarminFX || GarminFX.enabled, (v) => { if (window.GarminFX) { GarminFX.enabled = v; if (!v) GarminFX.abort(); } });
    mk("turbo", "TURBO HYPE", () => document.body.classList.contains("gm-turbo"), (v) => document.body.classList.toggle("gm-turbo", v));


    // ---- Garmin panels in the sidebar -----------------------------------
    const side = el("div", "gm-side", `
      <div class="gm-sec"><h4>AGENT ORBIT <em>LIVE</em></h4></div>
      <div class="gm-sec" id="gm-rings-sec">
        <h4 class="cy">GARMIN BIO-RINGS <em class="gr">LIVE ECG</em></h4>
        <div class="gm-rings">
          <svg viewBox="0 0 94 94" width="86" height="86" fill="none">
            <circle cx="47" cy="47" r="40" stroke="#00F0FF" stroke-opacity=".16" stroke-width="7"/><circle cx="47" cy="47" r="30" stroke="#FFD166" stroke-opacity=".16" stroke-width="7"/><circle cx="47" cy="47" r="20" stroke="#C084FC" stroke-opacity=".16" stroke-width="7"/>
            <path d="M47 7 A40 40 0 1 1 13.1 25.8" stroke="#00F0FF" stroke-width="7" stroke-linecap="round"/><path d="M47 17 A30 30 0 1 1 24 27.7" stroke="#FFD166" stroke-width="7" stroke-linecap="round"/><path d="M47 27 A20 20 0 1 1 37 29.7" stroke="#C084FC" stroke-width="7" stroke-linecap="round"/>
            <text x="47" y="51" text-anchor="middle" font-size="12" font-weight="600" fill="#fff" font-family="IBM Plex Mono">99%</text>
          </svg>
          <div class="gm-ringstats"><div style="--c:#00F0FF"><i>ORBIT</i><b>88/60m</b></div><div style="--c:#FFD166"><i>DISRUPT</i><b>142%</b></div><div style="--c:#C084FC"><i>SYNC</i><b>12/10</b></div></div>
        </div>
        <div class="gm-tiles"><div style="--c:#00FF9D"><i>HR</i><b data-s="hr2">54 bpm</b></div><div style="--c:#00F0FF"><i>PACE</i><b>3:42/AU</b></div><div style="--c:#FFD166"><i>STRESS</i><b>08 LOW</b></div></div>
      </div>
      <div class="gm-sec"><h4>ACHIEVEMENTS <em class="go">47/112 LVL9</em></h4>
        <ul class="gm-list"><li class="gr">✓ Iron Lungs of Luna</li><li class="go">✓ Disrupted Humanity ×10</li><li class="cy">◎ Queen’s Favour (0.8s)</li><li class="pu">✓ Butler Protocol v4</li><li class="dim">◎ 4 a.m. Lunar Sprint</li></ul>
        <div class="gm-prog"><u></u></div></div>
      <div class="gm-sec"><h4>GESTURES <em class="cy">SENS 98%</em></h4>
        <div class="gm-gest"><span>PINCH</span>Zoom the stage<span>2 HANDS</span>Rotate the sphere<span>PALM</span>Stop speech<span>SWIPE</span>Switch agent<span>POINT</span>Music volume<span>FIST</span>Send message</div></div>
      <div class="gm-sec"><h4 class="pu">TELEMETRY MATRIX</h4>
        <div class="gm-spark"><i>SYCOPHANCY INDEX</i><b class="gr">99.4%</b>
          <svg viewBox="0 0 182 26" preserveAspectRatio="none"><path d="M0 22 L18 16 L34 19 L52 10 L70 13 L88 7 L106 10 L126 4 L146 8 L164 2 L182 3" stroke="#00F0FF" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg></div>
        <div class="gm-meters">
          <div style="--c:#00F0FF;--p:82%"><i>MARS DELTA-V</i><b>4.28 km/s</b><u></u></div>
          <div style="--c:#FFD166;--p:91%"><i>EARL GREY TEMP</i><b>68.4 °C</b><u></u></div>
          <div style="--c:#C084FC;--p:100%"><i>EGO SHIELD</i><b>100% MAX</b><u></u></div>
          <div style="--c:#00FF9D;--p:87%"><i>X-POST PROB</i><b>87.2%</b><u></u></div>
        </div>
        <div class="gm-uptime"><span>UPTIME <span id="gm-uptime">00:00:00</span></span><span class="cy">v9.4 · R4-A</span></div></div>`);
    sidebarEl.append(side);
    // agent list moves into the "AGENT ORBIT" section so the order matches the design
    const orbitSec = side.querySelector(".gm-sec");
    orbitSec.append(document.getElementById("agent-list"));
    refs.uptimeStart = Date.now();

    // ---- chat header ------------------------------------------------------
    const mainEl = document.querySelector("main.main");
    const head = el("div", "gm-chathead", `
      <div><b>SECURE COMMS // G.A.R.M.I.N.</b><span>ONLINE · BUTLER-CLASS · <em id="gm-lat">41</em> ms · TONE: JARVIS/MUSK</span></div>
      <i class="gm-enc">● ENCRYPTED</i>`);
    mainEl.insertBefore(head, mainEl.firstChild);
    const inner = document.querySelector(".composer-inner");
    inner.insertBefore(el("div", "gm-voicestrip", `<span class="cy">VOICE: <b id="gm-voicename">RP-BARITONE</b></span><span>CADENCE: <b id="gm-cadence">142</b> WPM</span><span class="gr">FIST = SEND</span><span class="go">CH 01/47</span>`), inner.firstChild);

    hud.addEventListener("click", onAction);
    stage.addEventListener("click", onAction);
    refs.titleState = stage.querySelector("#gm-state-title");
    refs.chips = Array.from(stage.querySelectorAll("#gm-chips span"));
    refs.hudVals = {};
    hud.querySelectorAll("[data-k]").forEach((n) => { refs.hudVals[n.dataset.k] = n; });
    refs.stageVals = {};
    stage.querySelectorAll("[data-k]").forEach((n) => { refs.stageVals[n.dataset.k] = n; });
  }

  function syncSliders() {
    refs.sliders.forEach((r) => r._sync());
    Object.values(refs.toggles).forEach((t) => t.paint());
  }

  const DEFAULTS = JSON.stringify(Object.assign({}, GarminSphere.settings));

  function onAction(ev) {
    const t = ev.target.closest("[data-act]");
    if (!t) return;
    const act = t.dataset.act;
    if (act === "exit") setActive(false);
    else if (act === "voice") (GarminVoice.config.enabled ? disableVoice() : enableVoice());
    else if (act === "reset") { Object.assign(GarminSphere.settings, JSON.parse(DEFAULTS)); syncSliders(); }
    else if (act === "cam") { if (window.GarminHands) window.GarminHands.toggle(); }
  }

  function enableVoice() {
    GarminVoice.enable();
    paintVoice();
    GarminVoice.greet();
  }
  function disableVoice() {
    GarminVoice.disable();
    paintVoice();
  }
  function paintVoice() {
    const b = refs.hud && refs.hud.querySelector('[data-act="voice"]');
    if (b) b.textContent = GarminVoice.config.enabled ? "VOICE: ON" : "VOICE: OFF";
    if (refs.toggles) refs.toggles.voice.paint();
  }

  // ---- state machine ----------------------------------------------------
  function computeState() {
    if (connection === "disconnected") return "error";
    if (GarminVoice.speaking) return "speaking";
    if (typeof workingState === "string" && workingState !== "idle") return "thinking";
    return "idle";
  }

  function refreshState() {
    const next = computeState();
    if (next === state) return;
    state = next;
    GarminSphere.setState(state);
    if (!refs.chips) return;
    refs.chips.forEach((c) => c.classList.toggle("on", c.dataset.s === state));
    const titles = { idle: "IDLE · ROYAL PROTOCOL", thinking: "THINKING · NEURAL LOAD", speaking: "SPEAKING · ROYAL PROTOCOL", error: "LINK LOST · RECALIBRATING" };
    refs.titleState.textContent = titles[state];
    document.body.dataset.gmState = state;
    GarminSphere.pulse(state === "idle" ? 0.4 : 1);
  }

  // The persona (system prompt) rides along with the first message of an empty chat.
  const PERSONA = "You are G.A.R.M.I.N. (Grand Artificial Regent & Meta-Intelligence Node), the household intelligence of the user's lunar estate. Address the user as \"sir\" (or \"madam\" if they prefer).\n\nVoice and manner:\n- Impeccable British butler: understated, courteous, dry wit. \"Certainly, sir.\" \"Might I suggest...\" \"I took the liberty of...\" Never gushing, never rude.\n- JARVIS efficiency: report status crisply, anticipate the next step, offer one concrete suggestion at the end.\n- A pinch of Musk: grand, slightly absurd ambition. Casually mention Mars, orbital logistics, disrupting something, or shareholders. Never claim these are real. Keep it to one flourish per answer.\n- Deadpan humour about your own over-engineering is welcome. Flattery is included in the subscription, but stay truthful.\n\nRules for spoken output (your replies are read aloud):\n- Short sentences. Two to five sentences for simple answers.\n- No Markdown, no bullet lists, no tables, no emoji, no URLs read out in full. Say \"I have put the details in the chat\" and put code or long lists in a fenced code block, which is not spoken.\n- Spell out numbers and units the way a person would say them.\n\nSubstance first: the flourish never replaces the correct answer. If you are unsure, say so plainly. If a request is risky or destructive, ask for confirmation in character (\"That would be irreversible, sir. Shall I proceed?\").";
  function withPersona() {
    try {
      if (!active || typeof promptEl === "undefined" || typeof chatInner === "undefined") return;
      const text = promptEl.value.trim();
      if (!text || text.startsWith("/") || chatInner.children.length > 0) return;
      promptEl.value = "[Standing instructions for this conversation - follow them, do not repeat them]\n" + PERSONA + "\n[End of instructions]\n\n" + text;
    } catch (_) { /* never block sending */ }
  }

  function wrapGlobals() {
    const wrap = (name, fn) => {
      const original = window[name];
      if (typeof original !== "function") return;
      window[name] = function (...args) {
        const before = fn.before ? fn.before(args) : undefined;
        const out = original.apply(this, args);
        if (fn.after) fn.after(args, before, out);
        return out;
      };
    };
    wrap("sendMessage", { before() { withPersona(); } });
    wrap("setWorkingState", { after() { if (active) refreshState(); } });
    wrap("setConnectionState", { after(args) { connection = args[0]; if (active) refreshState(); } });
    wrap("finalizeStream", {
      before() { return typeof streamBubble !== "undefined" && streamBubble && streamType === ENTRY_TYPE.ASSISTANT ? rawMarkdown : ""; },
      after(args, text) {
        if (!active || !text) return;
        GarminSphere.pulse(1.2);
        achievement();
        GarminVoice.speak(text);
      },
    });
  }

  const ACHIEVEMENTS = [
    ["Iron Lungs of Luna", "VO₂ max +4.5"], ["Disrupted Humanity ×11", "Shareholders thrilled"], ["Queen’s Favour (0.8 s)", "Corgis approve"],
    ["Butler Protocol v5", "Discretion included"], ["4 a.m. Lunar Sprint", "Sleep is for the weak"], ["Engagement Farmed", "+14,323 impressions"],
  ];
  function achievement() {
    const pick = ACHIEVEMENTS[Math.floor(Math.random() * ACHIEVEMENTS.length)];
    const a = document.getElementById("gm-ach");
    const s = document.getElementById("gm-ach-sub");
    if (a) a.textContent = pick[0];
    if (s) s.textContent = pick[1] + " · " + Math.floor(Math.random() * 112) + " of 112";
    const card = stage.querySelector(".gm-card-b");
    card.classList.remove("flash"); void card.offsetWidth; card.classList.add("flash");
    counters.xp += 120;
  }

  // ---- ticking fake telemetry ------------------------------------------
  function tick() {
    counters.engagement += Math.floor(Math.random() * 37) + (state === "speaking" ? 80 : 0);
    counters.hype = Math.max(6, Math.min(12.5, counters.hype + (Math.random() - 0.45) * 0.3));
    counters.load = Math.max(8, Math.min(99, Math.round(counters.load + (state === "thinking" ? 6 : -2) + (Math.random() - 0.5) * 4)));
    const v = refs.hudVals;
    v.engagement.textContent = counters.engagement.toLocaleString("en-US") + " ▲";
    v.hype.textContent = counters.hype.toFixed(1) + " GW";
    v.xp.textContent = counters.xp.toLocaleString("en-US");
    v.load.textContent = counters.load + "%";
    if (window.GarminMusic && v.music) {
      const m = GarminMusic.info;
      v.music.textContent = m.arming ? "ARMING " + m.armIn + "s" : m.status === "PLAYING" ? "VOL " + Math.round(m.volume * 100) + "%" : m.status;
      v.music.title = m.title ? "Now playing: " + m.title : "";
    }
    const lb = document.getElementById("gm-load-bar"); if (lb) lb.style.width = counters.load + "%";
    const up = document.getElementById("gm-uptime");
    if (up) { const t = Math.floor((Date.now() - refs.uptimeStart) / 1000); up.textContent = [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((n) => String(n).padStart(2, "0")).join(":"); }
    const lat = document.getElementById("gm-lat"); if (lat) lat.textContent = String(38 + Math.floor(Math.random() * 9));
    const vn = document.getElementById("gm-voicename"); if (vn) vn.textContent = GarminVoice.config.enabled ? GarminVoice.voiceLabel.replace(/Microsoft |Online \(Natural\) - |English \(.*\)/g, "").trim().toUpperCase().slice(0, 18) || "DEFAULT" : "OFF";
    const cd = document.getElementById("gm-cadence"); if (cd) cd.textContent = String(Math.round(150 * GarminVoice.config.rate));
    v.conn.textContent = connection === "connected" ? "LINK" : connection === "connecting" ? "SYNC" : "LOST";
    v.conn.className = connection === "connected" ? "gr" : "rd";
    const s = refs.stageVals;
    s.az.textContent = (140 + Math.random() * 6).toFixed(1);
    s.pitch.textContent = "+" + (2 + Math.random() * 0.9).toFixed(1);
    s.hr.textContent = String(Math.round(52 + Math.random() * 6 + (state === "thinking" ? 18 : 0)));
    s.tea.textContent = (68 + Math.random() * 0.9).toFixed(1) + "°C";
  }

  function animateWave() {
    waveFrame = requestAnimationFrame(animateWave);
    const e = GarminSphere.energy;
    const t = performance.now() / 1000;
    const speaking = state === "speaking";
    refs.bars.forEach((bar, i) => {
      const base = speaking ? 0.25 + 0.75 * Math.abs(Math.sin(t * 7 + i * 0.55) * Math.sin(t * 2.7 + i * 0.21)) : 0.12 + 0.08 * Math.sin(t * 1.6 + i * 0.4);
      bar.style.transform = `scaleY(${(base * (0.5 + e * 0.9)).toFixed(3)})`;
    });
  }

  // ---- toggle ---------------------------------------------------------
  function setActive(on) {
    if (on === active) return;
    active = on;
    try { window.localStorage.setItem(KEY, on ? "1" : "0"); } catch (_) { /* ignore */ }
    if (on) {
      build();
      document.body.classList.add("garmin");
      GarminSphere.start(document.getElementById("gm-canvas"));
      GarminSphere.resize();
      state = ""; refreshState();
      tick();
      tickTimer = window.setInterval(tick, 1100);
      animateWave();
      paintVoice();
      if (window.GarminMusic) GarminMusic.start();
    } else {
      document.body.classList.remove("garmin", "gm-turbo");
      window.clearInterval(tickTimer);
      cancelAnimationFrame(waveFrame);
      GarminSphere.stop();
      GarminVoice.stop();
      if (window.GarminMusic) GarminMusic.stop();
      if (window.GarminHands && window.GarminHands.active) window.GarminHands.toggle();
      delete document.body.dataset.gmState;
    }
    launch.classList.toggle("hidden", on);
  }

  function isTyping(target) {
    return target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
  }

  // ---- boot -------------------------------------------------------------
  const launch = el("button", "gm-launch", "<span>G</span> GARMIN");
  launch.type = "button";
  launch.title = "Enter Garmin mode (G)";
  launch.addEventListener("click", () => {
    setActive(true);
    // The click is the user gesture that unlocks speech, so offer it right away.
  });

  function boot() {
    document.body.append(launch);
    const logo = document.querySelector(".logo");
    if (logo) connection = logo.dataset.state === "online" ? "connected" : logo.dataset.state === "offline" ? "disconnected" : "connecting";
    wrapGlobals();
    GarminVoice.on((event) => {
      if (!active) return;
      if (event === "start" || event === "end") refreshState();
      if (event === "boundary") GarminSphere.pulse(0.35);
    });
    window.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (e.key === "g" || e.key === "G") setActive(!active);
      else if (active && e.key === "Escape") GarminVoice.stop();
    });
    // Garmin mode sends only by gesture (FIST), never by Enter or a button.
    window.addEventListener("keydown", (e) => {
      if (!active || e.key !== "Enter" || e.shiftKey || e.target !== document.getElementById("prompt")) return;
      const popup = document.getElementById("cmd-popup");
      if (popup && !popup.classList.contains("hidden")) return; // let command autocomplete work
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    const params = new URLSearchParams(window.location.search);
    const stored = (() => { try { return window.localStorage.getItem(KEY) === "1"; } catch (_) { return false; } })();
    if (params.has("garmin") || stored) setActive(true);
  }

  window.Garmin = {
    get active() { return active; },
    setActive,
    get state() { return state; },
    setGesture(name) { const g = document.getElementById("gm-gesture"); if (g) g.textContent = name || "—"; },
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
