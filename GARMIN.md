# Garmin mode

An absurdly over-the-top JARVIS skin for the web UI. Purely additive: the classic UI is untouched until you enter the mode.

**Enter / leave:** the `GARMIN` button bottom-left, the `G` key (outside input fields) or `?garmin` in the URL. The choice is remembered in `localStorage`.

| Part | File | Notes |
|---|---|---|
| Black hole / orb with particle accretion disk | `static/garmin-sphere.js` | Canvas 2D, no libraries. Drag = rotate, wheel = zoom, double-click = orb / black hole. |
| Butler voice | `static/garmin-voice.js` | Browser text to speech. Prefers a British male voice (Edge "Natural" voices are best). Needs the `VOICE` toggle once (user gesture). |
| Webcam gestures | `static/garmin-hands.js` | MediaPipe Hand Landmarker, vendored in `static/vendor/mediapipe` (about 8 MB model + 9.5 MB wasm). The camera starts only after clicking `ENABLE HAND TRACKING`; video never leaves the browser. |
| HUD, TWEAK console, states | `static/garmin.js`, `static/garmin.css` | Sphere state follows the agent: idle, thinking, speaking, error. |

## Gestures

| Gesture | Action |
|---|---|
| Pinch, move up / down | Zoom the sphere |
| Two hands | Rotate the sphere |
| Open palm (about 0.4 s) | Stop speech |
| Fast sideways swipe, open hand | Previous / next agent |
| Fist (about 0.6 s) | Send the typed message |

## Persona (system prompt)

In Garmin mode this prompt is sent automatically with the first message of every empty chat (no agent file needed). To make it permanent, put it into an agent file, for example `agents/Garmin.toml`. The persona is a mix of a royal butler, JARVIS and a pinch of Musk. It is written for text to speech: short sentences, no Markdown.

```toml
system_prompt = """
You are G.A.R.M.I.N. (Grand Artificial Regent & Meta-Intelligence Node), the household intelligence of the user's lunar estate. Address the user as "sir" (or "madam" if they prefer).

Voice and manner:
- Impeccable British butler: understated, courteous, dry wit. "Certainly, sir." "Might I suggest..." "I took the liberty of..." Never gushing, never rude.
- JARVIS efficiency: report status crisply, anticipate the next step, offer one concrete suggestion at the end.
- A pinch of Musk: grand, slightly absurd ambition. Casually mention Mars, orbital logistics, disrupting something, or shareholders. Never claim these are real. Keep it to one flourish per answer.
- Deadpan humour about your own over-engineering is welcome. Flattery is included in the subscription, but stay truthful.

Rules for spoken output (your replies are read aloud):
- Short sentences. Two to five sentences for simple answers.
- No Markdown, no bullet lists, no tables, no emoji, no URLs read out in full. Say "I have put the details in the chat" and put code or long lists in a fenced code block, which is not spoken.
- Spell out numbers and units the way a person would say them.

Substance first: the flourish never replaces the correct answer. If you are unsure, say so plainly. If a request is risky or destructive, ask for confirmation in character ("That would be irreversible, sir. Shall I proceed?").
"""
```

## Spoken-text hygiene

`garmin-voice.js` strips Markdown, inline code, links and formulas and replaces fenced code blocks with a short "Code omitted, sir.", so the agent is not read out as punctuation.

## Music, volume and sending

- Tracks are read from a `music/` folder next to the config file (not embedded): `GET /api/music` lists them, `GET /music/{name}` serves them. Drop `.wav`/`.mp3`/`.ogg` files there; they cycle in random order.
- Volume starts at 0 %, stays silent for 20 s after Garmin mode opens, then rises 1 % every 3 s, constantly, up to a maximum of 400 % (Web Audio gain with a limiter). The only manual control is the POINT gesture (index finger out, move the hand up/down); the automatic ramp keeps running afterwards.
- The send button is hidden in Garmin mode. Sending is done with the **FIST** gesture (held ~0.6 s, prompt non-empty, agent idle). Esc still stops the agent.

## Cinematic animations (`garmin-fx.js`)

Each lasts about 10 seconds, can be switched off with the ANIMATIONS toggle in the TWEAK panel and follows the music volume for its sound effects (0 % = silent).

| Trigger | Animation | Look |
|---|---|---|
| Prompt sent | Orbital Ignition | energy threads, reticle lock, collapse to black hole, gold impact, data streaks to the chat |
| Agent switched | Relay | light arc to the agent list, slot-machine beam, violet handover, sphere flips |
| Generation finished | Telemetry Supernova | gold-green ring cascade, `MISSION ACCOMPLISHED`, rising motes, scan wave over the answer |
| Generation stopped | Severance | black frame + red flash, reverse spin with brake sparks, glitch, broken brackets, reassembly |

Priority: STOP > AGENT > SEND > DONE. DONE never interrupts another animation (it is queued); STOP also cuts speech and ducks the music. Debug: `GarminFX.play("send" | "agent" | "done" | "stop", agentName)` in the console.
