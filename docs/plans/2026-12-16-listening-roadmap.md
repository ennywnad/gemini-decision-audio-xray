# Listening roadmap: next features for Lab and Bird Ear

_Dec 16, 2026 · status: proposed_

Every idea below follows the pattern the Lab already uses, so each one first answers
**which lane does the work**:

| Lane | Engine | Speed | Use it for |
| --- | --- | --- | --- |
| Edge | DSP in the browser | < 1 ms | Physics: pitch, tempo, energy, spectra |
| Fast | Gemini Decisions API | ~400 ms, 1×/s | Fixed-choice judgments with calibrated probabilities; gating |
| Slow | Generative model (Gemini, or local: Whisper / BirdNET / Ollama) | 2–5 s, gated | Open-ended answers: words, species, summaries |

Suggested order: **0 → 1 → 2 → 3 → 4 → 5**. Items 0–2 are small and make the existing pages better.
Items 3–5 are new experiences.

---

## 0. Prerequisite: higher sample rate for birds (S)

**Problem.** The worklet downsamples to 16 kHz, so both models only hear up to 8 kHz (the Nyquist
limit). Many songbirds sing at 6–10 kHz (kinglets, waxwings, warblers). The spectrogram shows them
because it reads the raw signal, but the models never hear the top of those songs.

**Plan.**
- Add `targetRate` to `pcm-worklet.js` (via `processorOptions`) and to `startCapture`. The Lab stays at 16 kHz.
  Bird Ear uses 32 kHz for the slow lane and keeps 16 kHz for the fast lane. Two ring buffers, one worklet.
- Check whether the Decisions API accepts 32 kHz WAV and whether its latency or token count changes.
  Record the numbers in the latency ladder.
- Show the cut-off on the spectrogram ("models hear below this line").

**Done when:** a kinglet or waxwing recording played from a tab gets identified, and the 8 kHz line is visible.

## 1. BirdNET local lane for Bird Ear (M)

**Why.** BirdNET (Cornell Lab / TU Chemnitz) is a free, local bird-sound classifier for about 6,500 species. It is built
for exactly this job and returns calibrated confidences. It's the "local model" counterpart to the
Whisper option in the Lab.

**Design.**
- Run a sidecar: the `birdnet` Python package (TFLite) behind a tiny HTTP server, `BIRDNET_URL` in `.env`.
  It needs **48 kHz, 3 s chunks** (depends on item 0) plus latitude/longitude and week-of-year for the range filter.
- Server: make `/api/bird-id` provider-aware, mirroring `/api/listen` (`gemini` | `local`), and add the provider
  picker to Bird Ear.
- **Best of both:** run BirdNET first (fast, local, calibrated). Call Gemini only for the description and ID tip,
  or when BirdNET's confidence is below 0.5. Show both answers side by side when they disagree.

**Open questions:** turn the 📍 text field into lat/lon (browser geolocation, with permission), or ask for coordinates?
Package the sidecar with Docker?

## 2. "What happened?" summaries (S)

**Why.** The ear already remembers a 30-minute timeline. A plain-language recap ("Mostly quiet; 4 min of
conversation, a child singing in G major around 6:10, music after that") makes that memory useful at a glance.

**Design.**
- Runs only on **text**: `memory.digest()` plus recent transcripts. No audio is sent, so it's cheap.
- New `/api/summary` with providers: Gemini Flash (cloud) or **Ollama** (`OLLAMA_URL`, local; Ollama is
  already installed on this Mac, e.g. `ollama run gemma3`).
- Trigger: a "Summarize" button, plus an optional auto-summary every 10 minutes in Ear mode. Summaries are stored
  in memory and show as feed entries.

**Done when:** both providers produce a summary from the same digest and the model map shows which one ran.

## 3. Tempo / BPM (S)

**Lane:** edge only (pure DSP).
- Onset strength from spectral flux on the existing 8192-point analyser, then autocorrelate a 6 s window
  and pick a BPM between 60 and 200 with octave correction (prefer 80–160).
- UI: BPM plus a pulsing metronome dot in the Pitch & key panel, and a "tempo" track on the memory timeline.
- Cross-check: add a Decisions `score` question ("How fast is the beat?") and show math vs model as with key.

## 4. Sing-this-note coach (M)

**For:** your son, as a game. It reuses the YIN pitch tracker, which is already accurate to about 1 cent on test tones.

**Design.** A new page (`/coach`) or a Lab mode:
1. Play a target note (Web Audio oscillator, in a comfortable range picked from a short warm-up).
2. The child sings; the edge lane scores **hold time within ±25¢**. A visual target band moves toward a goal.
3. Levels: single notes → two-note intervals → short tunes ("Twinkle", in the key they naturally pick).
4. The fast lane adds a fun layer: `vocal_mode` must be singing (no cheating by humming at a recorder),
   and `who_is_vocalizing = child` can unlock a kid theme.
- Everything except the optional Decisions call is local; this can work offline.

**Done when:** a 3-level run is playable on a phone, with stars per note and a progress history in localStorage.

## 5. Who's talking? Speaker enrollment (L, spike first)

**Goal:** label the feed and timeline with "Mom", "Kiddo", "Dad" instead of "adult (fem.)".
**Privacy:** enrollment clips stay in this browser. Make that explicit in the UI and add "forget voice".

**Two approaches to compare in a spike:**
- **A. Decisions API with reference clips.** The Decisions `input` accepts an *array* of content. Send the
  enrolled 3 s clips plus the live clip, and ask a `choice` question: "Which of the reference speakers is
  speaking in the final clip?" No model download, but every request carries more tokens. Measure latency
  and accuracy.
- **B. Local speaker embeddings.** An ECAPA-TDNN or WeSpeaker ONNX model (~20 MB) in the browser via
  `onnxruntime-web`. Enrollment gives one vector per person, and the live lane uses cosine similarity every
  1.5 s. Fast and private; needs a Web Worker and a one-time download.

**Spike plan:** enroll 3 voices, record 2 minutes of mixed conversation, and compare A and B on accuracy,
latency and cost. Show the result as a new row in the model map, because the spike itself is a good demo.

---

## Smaller polish noticed while building

- **Split sentences:** slow-lane segments are fixed at 6 s, so words get cut at the boundaries. Overlap
  segments by 1 s and de-duplicate the joined words.
- **Gate threshold for the Lab** (Bird Ear already has a slider).
- **Export** memory / life list as JSON or CSV.
- **Shared session module:** `lab-main.js` and `birds-main.js` repeat the start/stop/access code. Extract a
  `createSession({ lanes })` helper before adding a third page.
