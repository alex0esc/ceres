"use strict";

/* =====================================================================
   GARMIN voice: browser-native text to speech (Web Speech API).

   Picks the most butler-like British male voice available (Edge "Natural"
   voices are best, Chrome only ships a female UK voice), speaks sentence by
   sentence (long utterances get cut off in Chrome) and reports state so the
   sphere can react. Speech needs a user gesture once; enable() is called from
   the GARMIN toggle click.
   ===================================================================== */
(function () {
  const synth = window.speechSynthesis || null;
  const PREFER = [
    /Ryan.*Natural/i, /Thomas.*Natural/i, /Arthur/i, /Daniel/i, /Google UK English Male/i,
    /Microsoft George/i, /Oliver/i, /en[-_]GB.*male/i,
  ];

  const config = { enabled: false, rate: 0.96, pitch: 0.82, volume: 1, voiceName: "" };
  let voices = [];
  let queue = [];
  let speaking = false;
  let listeners = [];
  let currentText = "";

  function loadVoices() {
    if (!synth) return;
    voices = synth.getVoices() || [];
  }
  if (synth) {
    loadVoices();
    synth.addEventListener?.("voiceschanged", loadVoices);
  }

  function pickVoice() {
    if (!voices.length) loadVoices();
    if (config.voiceName) {
      const chosen = voices.find((v) => v.name === config.voiceName);
      if (chosen) return chosen;
    }
    for (const re of PREFER) {
      const hit = voices.find((v) => re.test(v.name) && /^en/i.test(v.lang));
      if (hit) return hit;
    }
    return voices.find((v) => /en[-_]GB/i.test(v.lang))
      || voices.find((v) => /^en/i.test(v.lang))
      || null;
  }

  // Strips Markdown, code, links and tool noise so only prose is spoken.
  function clean(text) {
    return String(text || "")
      .replace(/```[\s\S]*?```/g, " Code omitted, sir. ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/https?:\/\/\S+/g, " link ")
      .replace(/^\s{0,3}#{1,6}\s*/gm, "")
      .replace(/[*_~>|]+/g, " ")
      .replace(/^\s*[-+]\s+/gm, "")
      .replace(/\$\$?[^$]+\$\$?/g, " formula ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function split(text) {
    const parts = text.match(/[^.!?;:\n]+[.!?;:]*\s*/g) || [text];
    const out = [];
    for (let pi = 0; pi < parts.length; pi++) {
      const part = parts[pi];
      let s = part.trim();
      while (s.length > 190) {
        const cut = s.lastIndexOf(",", 190) > 60 ? s.lastIndexOf(",", 190) + 1 : s.lastIndexOf(" ", 190);
        out.push(s.slice(0, cut > 0 ? cut : 190).trim());
        s = s.slice(cut > 0 ? cut : 190).trim();
      }
      if (s) out.push(s);
      // Butler habit: every full stop is followed by a "sir" (not for decimals like 3.5 or "...").
      const full = /[^.]\.$/.test(s) && (/\.\s+$/.test(part) || pi === parts.length - 1);
      if (full && !/\bsir\.?$/i.test(s)) out.push("Sir.");
    }
    return out;
  }

  function emit(event, data) {
    for (const fn of listeners) {
      try { fn(event, data); } catch (err) { console.error(err); }
    }
  }

  function next() {
    if (!synth || !queue.length) {
      if (speaking) { speaking = false; currentText = ""; emit("end"); }
      return;
    }
    const part = queue.shift();
    const utter = new SpeechSynthesisUtterance(part);
    const voice = pickVoice();
    if (voice) { utter.voice = voice; utter.lang = voice.lang; } else utter.lang = "en-GB";
    utter.rate = config.rate;
    utter.pitch = config.pitch;
    utter.volume = config.volume;
    utter.onstart = () => { currentText = part; if (!speaking) { speaking = true; emit("start"); } emit("sentence", part); };
    utter.onboundary = () => emit("boundary");
    utter.onend = next;
    utter.onerror = (e) => { if (e.error === "interrupted" || e.error === "canceled") return; emit("error", e.error); next(); };
    speaking = true;
    synth.speak(utter);
  }

  function speak(text) {
    if (!synth || !config.enabled) return;
    const prose = clean(text);
    if (!prose) return;
    queue.push(...split(prose));
    if (!speaking) { emit("start"); next(); }
  }

  function stop() {
    queue = [];
    if (synth) synth.cancel();
    if (speaking) { speaking = false; currentText = ""; emit("end"); }
  }

  window.GarminVoice = {
    supported: !!synth,
    config,
    speak,
    stop,
    on(fn) { listeners.push(fn); },
    enable() {
      config.enabled = true;
      if (synth) {
        // Unlock audio inside the user gesture.
        const probe = new SpeechSynthesisUtterance(" ");
        probe.volume = 0;
        synth.speak(probe);
      }
    },
    disable() { config.enabled = false; stop(); },
    get speaking() { return speaking; },
    get current() { return currentText; },
    get voiceLabel() { const v = pickVoice(); return v ? v.name : "default"; },
    listVoices() { loadVoices(); return voices.filter((v) => /^en/i.test(v.lang)).map((v) => v.name); },
    greet() {
      speak("Good evening, sir. All systems nominal. Your discretion is included in the subscription.");
    },
  };
})();
