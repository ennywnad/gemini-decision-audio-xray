# Listening roadmap: next features for Lab and Bird Ear

_Dec 16, 2026 · status: in progress (items 0–4 done)_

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

## 0. Prerequisite: higher sample rate for birds (S) — done

**Problem.** The worklet downsamples to 16 kHz, so both models only hear up to 8 kHz (the Nyquist
limit). Many songbirds sing at 6–10 kHz (kinglets, waxwings, warblers). The spectrogram shows them
because it reads the raw signal, but the models never hear the top of those songs.

**Built.**
- `pcm-worklet.js` takes `processorOptions.rates` and emits several rates from one pass;
  `startCapture({ hiRate })` delivers the extra stream through `onHiSamples` (capped at the device rate).
  The Lab is unchanged. Bird Ear's fast lane stays at 16 kHz; its slow-lane segments are kept at 32 kHz.
- `ListenLoop` takes `sampleRate` and `encodeForModel`, so the replay clip and the uploaded audio can differ.
- Species ID still receives 16 kHz (see findings). Replay clips are 32 kHz, and each hearing has a
  **▶ ½ speed** button (an octave lower, for human ears).
- The spectrogram shows a dashed "models hear below 8 kHz" line.

**Findings (measured Dec 16, 2026).**
- **The Gemini models resample to 16 kHz themselves.** A 3 s clip costs the same tokens at 16, 32 or 48 kHz
  (Decisions: 90 audio tokens; Flash: 25/s). A steady 12 kHz tone sent at 32 or 48 kHz scores
  `any_sound = 0.23` on the Decisions API, the same as digital silence (0.20). Sending 32 kHz to Gemini
  only doubles the upload, so we don't.
- **Gemini Flash can't identify high-pitched singers.** Five Wikimedia Commons recordings (3× Golden-crowned
  Kinglet, Cedar Waxwing, Blackpoll Warbler; 36–55 % of their energy is above 8 kHz), two runs each:
  - at 16 kHz: 0/10 correct, usually "no bird heard";
  - **½-speed trick** (32 kHz samples labelled as 16 kHz, prompt explains the octave shift): 0/10 correct,
    and now often confidently wrong ("Tufted Titmouse, high", "Common Chaffinch, high"), at ~2× the tokens.
    The model hears the bird but can't undo the shift. Not shipped: it would put wrong species on the life list.
- The fast lane is borderline on these birds: `bird_present` 0.2–0.6 per 3 s window, so a 0.5 gate opens
  only some of the time.

**Done when** was met by item 1, not by Gemini: no Gemini setup we tried could identify a kinglet, and BirdNET,
fed the 32 kHz stream, does.

## 1. BirdNET local lane for Bird Ear (M) — done

**Built.**
- `birdnet/`: a Docker sidecar (Python 3.12, `birdnet==1.7.0`, BirdNET 3.0 acoustic + geo models on ONNX, Apache-2.0).
  Standard-library HTTP server, one warm prediction session, `GET /health`, `GET /locate`, `POST /identify`.
  Models and US ZIP centroids (Census 2025 Gazetteer) are baked into the image, so it runs offline and no ZIP leaves
  the machine. `docker compose up -d birdnet`; `BIRDNET_URL` in `.env`.
- BirdNET 3.0's native rate is **32 kHz**, exactly item 0's slow-lane stream, so the browser sends the clip unchanged.
- `/api/bird-id` takes `provider`: `both` (default when the sidecar is up), `birdnet`, `gemini`. In `both`,
  BirdNET runs first; Gemini gets a 16 kHz copy plus BirdNET's top scores and writes the description and tip.
  `both` falls back to Gemini when the container is down; `birdnet` returns 503.
- Location: the 📍 field takes a ZIP (or "lat, lon"). The geo model keeps only species expected there in the
  current week (BirdNET's 48-week year); the hearing card lists what was skipped.
- Life list: a BirdNET score ≥ 0.5 only. Gemini's species is shown as a suggestion ("Gemini heard it differently: …")
  and reaches the life list only when BirdNET isn't configured at all.
- UI: provider picker, ZIP feedback ("47.61, -122.34 · 366 species expected this week"), BirdNET score bars per
  hearing, BirdNET node in the pipeline, a row in the latency ladder and the model map.

**Measured (Dec 16, 2026, Colima VM with 2 CPUs and 2 GB).** Same five Commons recordings as item 0, ZIP 98101:

| | Correct | Wrong IDs on the life list | Latency |
| --- | --- | --- | --- |
| BirdNET only | 3/5 | 0 | ~110 ms |
| BirdNET + Gemini | 3/5 | 0 (2 wrong Gemini fallbacks kept off) | 3–13 s |
| Gemini only | 0/5 | 3 (all "high") | 3–7 s |

The ZIP filter fixed one kinglet clip (it dropped the European Cirl Bunting and Flamecrest that outscored it). The
Blackpoll Warbler isn't expected in Seattle in December, so it was filtered out, which is correct for that ZIP.
End to end in the browser (kinglet recording as a fake mic): identified 3 times in 25 s, scores 0.82–0.93.
Image 1.8 GB, container ~510 MB RAM, ready in under a second.

**Streaming (added the same day).** `/api/bird-id` with `stream: true` answers in NDJSON: a `birdnet` line the
moment BirdNET has a species, then a `final` line when Gemini is done. One upload. Each hearing card shows the race
on one time axis (Gemini's bar grows live while it writes), and the latency ladder measures both in the browser.
Typical: species on screen after 0.12–0.15 s, Gemini's words after 3–3.5 s (about 25× longer).

**Follow-up.** Overlap segments by 1 s so a song cut at the boundary still gets a full 3 s window.

## 2. "What happened?" summaries (S) — done

**Why.** The ear already remembers a 30-minute timeline. A plain-language recap ("Mostly quiet; 4 min of
conversation, a child singing in G major around 6:10, music after that") makes that memory useful at a glance.

**What was built.**
- `src/lab/recap.js` condenses memory into plain text: overall shares, minute-by-minute runs (sound source · voice ·
  speaking/singing · mood · key, identical minutes merged, gaps marked "not listening"), then up to 60 timestamped
  transcripts. A full half hour is 1–3 KB, about 550 tokens. No audio is sent.
- `POST /api/summary {input, provider}` with `gemini` (`SUMMARY_MODEL`, default `LISTEN_MODEL`) or `ollama`
  (`OLLAMA_URL`, `OLLAMA_MODEL`). Both get the same prompt and JSON schema: headline, 2–4 sentence recap, up to 4
  timed moments. Ollama's load/prompt/generate timings are returned. `/api/health` lists `summaryProviders`
  with whether Ollama is running and has the model.
- Lab Memory panel: **📝 What happened?** button, a *Written by* picker (Gemini, Ollama, or both side by side), and
  an optional recap every 10 min in Ear mode (skipped if the last 10 min were mostly quiet). Comparing both shows
  a response-time race like Bird Ear's, plus "the exact text both models got". Recaps are saved in memory and
  get a pointer in the feed. The model map, latency ladder and "on the wire" section show which model ran.

**Results** (same synthetic 30-min log, M5 Max, 48 GB):

| Model | Where | Time | Notes |
| --- | --- | --- | --- |
| gemini-flash-latest | cloud | 2.8–3.5 s | Tight, accurate, uses the log's times |
| qwen3.6:35b-a3b (MoE, ~3B active) | Ollama | 5–6 s warm; ~30 s first call after loading | Good once told "no greeting, ≤ 4 sentences" |
| gemma4:31b (dense) | Ollama | > 60 s | 8 tok/s and ~1 min just to read the input; too slow for this |

Lesson learned: running `ollama serve` while the Ollama app is open starts a second server; each loads its own
copy of the model, which doubles memory use and slows both down. Use one or the other.

## 3. Tempo / BPM (S) — done

**Lane:** edge only (pure DSP), with a fast-lane cross-check.

**What was built.**
- `src/lab/tempo.js` runs on the **16 kHz worklet stream**, not the 8192-point analyser the roadmap first named:
  the pitch code's 30 Hz `setInterval` jitters, while the sample stream gives exact 16 ms hops.
  - Onset strength: log-compressed spectral flux of a 512-point FFT, hop 256 (62.5 frames/s), plus a bass-only
    (≤ 250 Hz) flux used to place beats on kicks rather than off-beat hi-hats.
  - Tempo: detrend, half-wave rectify and lightly blur the last 6 s, autocorrelate over 60–200 BPM, weight toward
    120 BPM (log-Gaussian prior), add the 2× lag, octave-correct toward 80–160, parabolic interpolation.
    The blur matters: without it a non-integer period (128 BPM = 29.3 hops) loses to a cleaner 1.5-beat peak.
  - Rejects non-beats with two gates: peak strength ≥ 0.35 and **repeat** ≥ 0.16 (the beat must line up again
    2 and 3 periods on; drums score ≥ 0.21, speech-like bursts ≤ 0.13).
  - Phase: a comb at the period over the last 4 s gives the last beat time, so the UI can flash on the beat.
- UI: BPM readout, a dot that flashes on predicted beats and a 1-2-3-4 counter in the Pitch & key panel; a Tempo
  node in the pipeline and a row in the model map; a Tempo track on the memory timeline; BPM per minute in the
  recap text.
- Cross-check: a 10th Decisions question, `beat_speed` (score 0–4: no beat, slow < 80, moderate 80–110,
  upbeat 110–140, fast > 140), with its own card and a "tempo: math vs model" verdict.

**Results.**
- Synthetic bench (12 s each): correct BPM for 85–155 rock, four-on-the-floor 124, swing 100, kick-only 90,
  drumless chords 100, quiet and noisy 120. 62/72 report double and 174/190 report half (the intended 80–160
  preference). Beat phase within 12 ms. No beat reported for silence, white noise or speech-like bursts.
- Locks on after ~4.5 s; follows a 120 → 96 change in ~3.5 s.
- In the browser (fake mic, 112 then 92 BPM): 112 at 4.5 s, 92 within ~5 s of the change, dot flashes on time.
  The Decisions model's `beat_speed` hovered at 2.0–2.5 ("moderate", sometimes "upbeat") for both tempos:
  it hears that there is a beat, but can't tell 112 from 92. The math is the better tool here.
- Side finding: the slow lane's Gemini Flash "heard" Here Comes the Sun lyrics in a synthetic drum-and-bass loop
  with no vocals. Worth a guard later (e.g. require the fast lane's speech/singing evidence before trusting lyrics).

## 4. Sing-this-note coach (M) — done

**For:** kids learning to sing in tune, as a game. It reuses the YIN pitch tracker, which is already accurate to about 1 cent on test tones.

**What was built:** a new page, `/coach` (`coach.html`, `src/coach-main.js`, `src/coach/game.js`, `src/styles/coach.css`).
- Warm-up finds a home note (median of 2.5 s of voiced frames, rounded, clamped to 45–79 MIDI). All targets are
  semitone offsets from it, so the game fits any voice.
- The coach plays each target with a soft 3-harmonic tone; frames during the tone (+250 ms) are ignored.
- Scoring per note: cumulative hold time inside the band (wobbles pause, don't reset); ★ pass, ★★ pass within 4 s
  of first voice, ★★★ also ≤ 10¢ mean error. Octave-folded, so a child echoing a lower tone an octave up counts.
- Levels: 5 single notes (±25¢, 1.5 s) → 4 two-note jumps (±30¢, 1 s) → Twinkle's first phrase (do do so so la la so,
  ±40¢, 0.5 s per note). Unlocks in order; best score per level and the last 50 runs in `localStorage`.
- Fast lane: `COACH_QUESTIONS` (`vocal_mode`, `who_is_vocalizing`) at `/api/coach`, polled only while singing.
  **Changed from the plan:** it doesn't block humming ("no cheating"). A cloud classifier misfiring on a kid's
  voice would make the game feel unfair, so it gives badges and a 🎤 mark per note instead, and 3 confident
  "child singing" answers unlock a space theme (toggle on the home screen).

**Tested:** rule unit tests (stars, octave folding, wobble, timeout, warm-up median, unlocks, storage), and a full
3-level run in a 390 × 844 viewport with a fake singer (an oscillator steered to each target): perfect → ★★★,
15¢ sharp → ★★, octave up → ★★★, skipped → 0, 4.5 s wrong then right → ★; 60¢ flat for 3 s then fixed → ★.
No console errors. Not yet tried on a real phone or with a real child's voice: iOS may route the coach's tone to
the earpiece while the mic is open, so check the volume there first.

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
