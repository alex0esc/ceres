"use strict";

/* =====================================================================
   GARMIN hands: needlessly elaborate webcam gestures (MediaPipe Hand Landmarker).

   Everything is vendored under /static/vendor/mediapipe, nothing is loaded from
   a CDN and the video never leaves the browser. The camera only starts after
   an explicit click on ENABLE HAND TRACKING.

     PINCH    thumb + index together, move up/down  -> zoom the sphere
     2 HANDS  both hands visible                    -> rotate (angle + height)
     PALM     open hand held ~0.4 s                 -> stop speech
     SWIPE    fast sideways flick of an open hand   -> previous / next agent
     POINT    index finger up, move up / down       -> music volume
     FIST     closed hand held ~0.6 s               -> send the typed message
   ===================================================================== */
(function () {
  const BASE = "/static/vendor/mediapipe";
  const LINKS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];
  const TIPS = [8, 12, 16, 20];
  const PIPS = [6, 10, 14, 18];

  let landmarker = null;
  let loading = false;
  let stream = null;
  let running = false;
  let video = null;
  let overlay = null;
  let octx = null;
  let lastVideoTime = -1;
  let lastDetect = 0;

  const hold = { palm: 0, fist: 0 };
  const cooldown = { palm: 0, fist: 0, swipe: 0 };
  let pinchRef = null;
  let volRef = null;
  let twoRef = null;
  let swipeTrack = null;
  let shownGesture = "";

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  function analyse(lm) {
    const palm = dist(lm[0], lm[9]) || 0.001;
    const extended = TIPS.map((t, i) => dist(lm[t], lm[0]) > dist(lm[PIPS[i]], lm[0]) * 1.08);
    const count = extended.filter(Boolean).length;
    const pinch = dist(lm[4], lm[8]) / palm;
    return {
      palmOpen: count === 4 && pinch > 0.5,
      point: extended[0] && !extended[1] && !extended[2] && !extended[3] && pinch > 0.45,
      tipY: lm[8].y,
      fist: count === 0 && dist(lm[8], lm[0]) < palm * 1.35,
      pinching: pinch < 0.28,
      pinchPoint: { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 },
      wrist: lm[0],
      center: lm[9],
    };
  }

  function setGesture(name) {
    if (name === shownGesture) return;
    shownGesture = name;
    if (window.Garmin) window.Garmin.setGesture(name);
  }

  function draw(hands) {
    const w = overlay.width, h = overlay.height;
    octx.clearRect(0, 0, w, h);
    octx.lineWidth = 2;
    for (const lm of hands) {
      octx.strokeStyle = "rgba(255,209,102,.9)";
      octx.shadowColor = "#ffd166"; octx.shadowBlur = 8;
      octx.beginPath();
      for (const [a, b] of LINKS) { octx.moveTo(lm[a].x * w, lm[a].y * h); octx.lineTo(lm[b].x * w, lm[b].y * h); }
      octx.stroke();
      octx.fillStyle = "#00f0ff"; octx.shadowColor = "#00f0ff";
      for (const p of lm) { octx.beginPath(); octx.arc(p.x * w, p.y * h, 2.6, 0, Math.PI * 2); octx.fill(); }
    }
    octx.shadowBlur = 0;
  }

  function onPalm(now) {
    if (now < cooldown.palm) return;
    cooldown.palm = now + 1800;
    if (window.GarminVoice) GarminVoice.stop();
    GarminSphere.pulse(1);
  }

  function onFist(now) {
    if (now < cooldown.fist) return;
    cooldown.fist = now + 2500;
    const prompt = document.getElementById("prompt");
    const send = document.getElementById("send-btn");
    if (prompt && send && prompt.value.trim() && typeof workingState === "string" && workingState === "idle") {
      send.click();
      GarminSphere.pulse(1.4);
    }
  }

  function onSwipe(dir, now) {
    if (now < cooldown.swipe) return;
    cooldown.swipe = now + 1200;
    if (typeof agents === "undefined" || !agents.length || typeof selectAgent !== "function") return;
    const idx = agents.findIndex((a) => a.name === currentAgentName);
    const next = agents[(idx + dir + agents.length) % agents.length];
    if (next) { selectAgent(next.name); GarminSphere.pulse(1); }
  }

  function interpret(hands, now) {
    if (!hands.length) {
      hold.palm = hold.fist = 0; pinchRef = null; twoRef = null; swipeTrack = null; volRef = null;
      setGesture("—");
      return;
    }
    const info = hands.map(analyse);

    if (hands.length >= 2) {
      const a = info[0].wrist, b = info[1].wrist;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const midY = (a.y + b.y) / 2;
      if (twoRef) {
        let d = angle - twoRef.angle;
        if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
        GarminSphere.steer({ dyaw: d * 2.2, dpitch: (midY - twoRef.midY) * 2.4 });
      }
      twoRef = { angle, midY };
      pinchRef = null;
      setGesture("2 HANDS · ROTATE");
      return;
    }
    twoRef = null;

    const h = info[0];
    if (h.pinching) {
      if (!pinchRef) pinchRef = { y: h.pinchPoint.y, zoom: GarminSphere.zoom || 1 };
      const z = Math.max(0.5, Math.min(2.2, (pinchRef.zoom || 1) * Math.exp((pinchRef.y - h.pinchPoint.y) * 3)));
      GarminSphere.steer({ zoom: z });
      setGesture("PINCH · ZOOM");
      hold.palm = hold.fist = 0;
      return;
    }
    pinchRef = null;

    if (h.point) {
      // POINT: raise or lower the index finger to set the music volume.
      if (window.GarminMusic) {
        if (!volRef) volRef = { y: h.tipY, vol: GarminMusic.volume };
        const v = Math.max(0, Math.min(4, volRef.vol + (volRef.y - h.tipY) * 9.6));
        GarminMusic.setVolume(v);
        setGesture("POINT · VOLUME " + Math.round(v * 100) + "%");
      }
      hold.palm = hold.fist = 0; swipeTrack = null;
      return;
    }
    volRef = null;

    if (h.palmOpen) {
      // Swipe: open hand moving fast sideways.
      if (!swipeTrack) swipeTrack = { x: h.center.x, t: now };
      const dt = now - swipeTrack.t;
      if (dt > 450) swipeTrack = { x: h.center.x, t: now };
      else if (Math.abs(h.center.x - swipeTrack.x) > 0.34 && dt < 400) {
        // The preview is mirrored, so a swipe to the user's right moves x down.
        onSwipe(h.center.x < swipeTrack.x ? 1 : -1, now);
        swipeTrack = null; hold.palm = 0;
        setGesture("SWIPE · AGENT");
        return;
      }
      if (!hold.palm) hold.palm = now;
      if (now - hold.palm > 420) { onPalm(now); setGesture("OPEN PALM · STOP"); }
      else setGesture("OPEN PALM");
      hold.fist = 0;
      return;
    }
    hold.palm = 0; swipeTrack = null;

    if (h.fist) {
      if (!hold.fist) hold.fist = now;
      if (now - hold.fist > 600) { onFist(now); setGesture("FIST · SEND"); }
      else setGesture("FIST");
      return;
    }
    hold.fist = 0;
    setGesture("HAND DETECTED");
  }

  function loop() {
    if (!running) return;
    requestAnimationFrame(loop);
    const now = performance.now();
    if (now - lastDetect < 40 || !video || video.readyState < 2 || video.currentTime === lastVideoTime) return;
    lastDetect = now;
    lastVideoTime = video.currentTime;
    let result;
    try { result = landmarker.detectForVideo(video, now); } catch (err) { console.error(err); return; }
    const hands = result.landmarks || [];
    draw(hands);
    interpret(hands, now);
  }

  async function ensureModel(label) {
    if (landmarker) return;
    if (loading) throw new Error("loading");
    loading = true;
    try {
      if (label) label.textContent = "LOADING MODEL…";
      const mod = await import(BASE + "/vision_bundle.js");
      const fileset = await mod.FilesetResolver.forVisionTasks(BASE + "/wasm");
      const make = (delegate) => mod.HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: BASE + "/hand_landmarker.task", delegate },
        runningMode: "VIDEO",
        numHands: 2,
      });
      try { landmarker = await make("GPU"); } catch (_) { landmarker = await make("CPU"); }
    } finally { loading = false; }
  }

  async function start() {
    const rec = document.getElementById("gm-cam-rec");
    const off = document.getElementById("gm-cam-off");
    const btn = document.querySelector('[data-act="cam"]');
    video = document.getElementById("gm-video");
    overlay = document.getElementById("gm-hand");
    octx = overlay.getContext("2d");
    try {
      await ensureModel(off);
      if (off) off.textContent = "REQUESTING CAMERA…";
      stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false });
    } catch (err) {
      console.error(err);
      if (off) off.textContent = err && err.name === "NotAllowedError" ? "CAMERA DENIED" : "CAMERA UNAVAILABLE";
      return;
    }
    video.srcObject = stream;
    await video.play().catch(() => {});
    overlay.width = 320; overlay.height = 240;
    off.classList.add("hidden");
    rec.textContent = "● REC"; rec.classList.add("live");
    if (btn) btn.textContent = "DISABLE HAND TRACKING";
    running = true;
    lastVideoTime = -1;
    requestAnimationFrame(loop);
  }

  function stop() {
    running = false;
    if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
    if (video) video.srcObject = null;
    if (octx) octx.clearRect(0, 0, overlay.width, overlay.height);
    const rec = document.getElementById("gm-cam-rec");
    const off = document.getElementById("gm-cam-off");
    const btn = document.querySelector('[data-act="cam"]');
    if (rec) { rec.textContent = "OFF"; rec.classList.remove("live"); }
    if (off) { off.textContent = "CAMERA OFF"; off.classList.remove("hidden"); }
    if (btn) btn.textContent = "ENABLE HAND TRACKING";
    setGesture("—");
    hold.palm = hold.fist = 0; pinchRef = twoRef = swipeTrack = volRef = null;
  }

  window.GarminHands = {
    get active() { return running; },
    toggle() { return running ? (stop(), false) : (start(), true); },
  };
})();
