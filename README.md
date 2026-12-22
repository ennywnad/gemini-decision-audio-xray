# 🩻 Audio X-Ray

Mobile-first live audio analyzer for the **Gemini Decisions API**. Speak, and 7 calibrated
decisions (language, speaker profile, sentiment, clarity, acoustic events, and more)
update every second from a single API call. The decision latency is shown in large type.

> Started from [thorwebdev/gemini-decision-audio-xray](https://github.com/thorwebdev/gemini-decision-audio-xray)
> (X-Ray, Fluid ASCII and Wild Guess). This repo adds the 🧪 **Lab**, 🐦 **Bird Ear** and 🎤 **Sing Coach** pages.

## How it works

- **Sources:** the **Mic** (`getUserMedia`) or a **Tab** (`getDisplayMedia`; desktop Chrome/Edge, tick "Share tab audio"). The Tab button is hidden on browsers that can't share a tab.
- An **AudioWorklet** downsamples the audio to 16 kHz mono and stores it in a 3 s ring buffer.
- Every **1 s**, the last 3 s is encoded as WAV and sent to `/api/xray`. At most 2 requests are in flight; ticks are skipped if the API falls behind.
- The **Express proxy** calls `ai.decisions.create()` via `@google/genai` with all 7 questions (see `server/questions.js`) and measures the upstream latency.
- Responses carry a sequence number, and stale ones are dropped.
- **Auto-stop**: once sound has been heard, 3 s of silence (low RMS audio level) ends the session. If no sound is heard within 10 s, it also stops.
- **✦ Fluid ASCII Art (`/ascii.html` or `/ascii`)**: a real-time 2D Eulerian fluid + curl-vorticity + Chladni standing-wave ASCII canvas driven by 60 fps WebAudio FFT analysis and 6 Gemini Decisions API questions (`ASCII_QUESTIONS` in `server/questions.js`) covering vocal tone & arousal, speaker count, spoken topic, music detection, and speaking vs. singing.

## 🧪 Lab (`/lab.html` or `/lab`)

A copy of X-Ray to iterate on. It shows **which engine does what**, with one capture feeding three lanes:

| Lane | Engine | Cadence | What it gives |
| --- | --- | --- | --- |
| **Edge** | Plain DSP in the browser: YIN pitch + Krumhansl–Schmuckler key (`src/lab/edge-dsp.js`), spectral-flux beat tracker (`src/lab/tempo.js`) | ~30×/s (tempo: every 16 ms of audio), no network | Note, cents off, musical key, in-tune %, BPM with a beat-locked dot |
| **Fast** | Gemini Decisions API: 10 questions in 1 call (`LAB_QUESTIONS`) | 1×/s, 3 s window | Speaking vs singing, adult/child voice, sound source, major/minor, style, mood, energy, pitch steadiness, beat speed |
| **Slow** | Generative model, `gemini-flash-latest` **or a local Whisper server** (`/api/listen`) | 6 s segments, **gated** by the fast lane | Transcript / lyrics, word counts, sound labels |

- **Cascade gate:** a segment goes to the slow lane only if the fast lane heard words, singing or music. Silence and noise are never sent.
- **Math vs model:** the edge key's major/minor, in-tune % and BPM are shown next to the Decisions model's answers
  (major/minor, steadiness, beat speed).
- **Memory:** a 30-minute timeline, digest, word counter and bird list, saved in `localStorage`.
- **📝 What happened?** writes a short recap of that memory (`/api/summary`). It sends **text only**: minute-by-minute
  tallies plus the words heard, about 1–3 KB. Gemini or a local model through Ollama can write it; pick *both* to
  compare them on the same input, with a response-time race. Optional: a recap every 10 minutes in Ear mode.
- **How it works:** a live pipeline diagram, a model map, a latency ladder, and the raw questions and responses.
- **↺ Reset** (tap twice) clears the page and its memory **without stopping the mic**. The server keeps no session
  state, so nothing needs restarting. Stopping and starting the mic keeps your history, so you can resume.

### Local slow lane (Whisper)

Any OpenAI-compatible `/v1/audio/transcriptions` server works: whisper.cpp, Speaches, LocalAI or LM Studio. With whisper.cpp:

```bash
brew install whisper-cpp
# download a model, e.g. ggml-base.en.bin from huggingface.co/ggerganov/whisper.cpp
whisper-server -m ggml-base.en.bin --port 8178 --inference-path /v1/audio/transcriptions
```

Then set `LOCAL_TRANSCRIBE_URL=http://127.0.0.1:8178/v1/audio/transcriptions` in `.env`. A "🏠" option appears in the
Lab's *Slow lane* picker. The local lane returns words only.

### Local recaps (Ollama)

Run the Ollama app (or `ollama serve`, but not both: two servers each load their own copy of the model), then:

```bash
ollama pull qwen3.6:35b-a3b   # MoE with ~3B active parameters: ~5 s per recap on an M-series Mac
```

Set `OLLAMA_URL=http://127.0.0.1:11434` in `.env` (and `OLLAMA_MODEL` to use another model). On a 48 GB Mac, the
dense `gemma4:31b` took over a minute per recap; the MoE model took about 5 s once loaded.

## 🐦 Bird Ear (`/birds.html` or `/birds`)

The same three-lane pattern, tuned for birds:

- **Edge:** a live spectrogram (0–11 kHz) and a DSP chirp detector (a loud, narrow peak at 1.5–10 kHz).
- **Fast:** 6 Decisions questions every second (`BIRD_QUESTIONS`): bird present, family, song/call/alarm, how many,
  ID quality, background.
- **Slow:** `/api/bird-id` runs **only when the fast lane hears a bird** (adjustable threshold). With the BirdNET
  container running, BirdNET 3.0 names the species from the 32 kHz clip, filtered to what lives at your ZIP code this
  week, and Gemini adds a sound description and an ID tip. Without it, Gemini does the whole job. The answer is
  streamed: BirdNET's species shows in ~0.1 s, and each card shows a small race of when the species and Gemini's
  words reached the screen.
- Each hearing has ▶ replay and ▶ ½ speed (an octave lower, so high songs are easy to hear). IDs with a BirdNET score
  of 0.5 or more go on a life list saved in the browser. **🔎 Identify now** forces the last 6 s through; forced IDs
  are shown but kept off the life list.
- Why BirdNET: Gemini resamples audio to 16 kHz, so it can't hear above 8 kHz, where kinglets, waxwings and many
  warblers sing. On five such recordings Gemini named the right bird 0 times out of 20 tries; BirdNET got 3 of 5.
  Details in [the roadmap](docs/plans/2026-12-16-listening-roadmap.md).
- Why the gate matters: a synthetic whistle scored `bird_present = 0.11` on the Decisions API, but the generative
  model alone confidently named a species. The cascade keeps those guesses out.

## 🎤 Sing Coach (`/coach.html` or `/coach`)

A singing game for kids, built for a phone: hear a note, sing it back, earn stars.

- **Warm-up:** sing a comfy "laaa" and the median pitch becomes your home note. Every target is built around it.
- **Levels:** 1 echo a note (hold 1.5 s within ±25¢), 2 two-note jumps (1 s, ±30¢), 3 Twinkle in your own key
  (0.5 s per note, ±40¢). Each level opens when the one before it is finished.
- **Stars per note:** ★ held it, ★★ within 4 s of starting to sing, ★★★ also within ±10¢ on average. The right note in
  another octave counts. Wobbling out of the band pauses the ring but doesn't empty it.
- **All scoring is edge DSP** (the Lab's YIN pitch tracker), so the game works offline. The coach's own tone is ignored
  while it plays. Rules live in `src/coach/game.js`, separate from audio and DOM.
- **Optional fast lane** (`/api/coach`, 2 Decisions questions, 1×/s while singing): "is this singing, humming or
  talking?" and "child or adult voice?". They only add badges (🎤 on notes that were really sung) and unlock a
  space theme after a child's singing is heard a few times. They never change stars, so a misfire can't spoil a game.
  With `ACCESS_CODE` set, enter it on the Lab page first; without it the game still works.
- Progress (home note, runs, best scores) is saved in `localStorage`.

## Run locally

```bash
cp .env.example .env   # set GEMINI_API_KEY (and optionally ACCESS_CODE)
npm install
npm run dev
```

Open `https://localhost:5173`. To test on a phone on the same Wi-Fi, use the `Network:` URL Vite prints and accept the
self-signed certificate (mic access requires HTTPS).

### BirdNET for Bird Ear (Docker)

BirdNET runs in a container next to the dev server. On a Mac, [Colima](https://github.com/abiosoft/colima) is a light
way to run Docker (`brew install colima docker docker-compose docker-buildx`, then `colima start`).

```bash
docker compose up -d birdnet     # first build ~3 min: installs birdnet, bakes in the models and US ZIP centroids
docker compose logs -f birdnet   # "BirdNET 3.0 ready"
echo 'BIRDNET_URL=http://127.0.0.1:8790' >> .env   # then restart npm run dev
```

Enter a ZIP code in Bird Ear's 📍 field; it's looked up inside the container, never sent anywhere else. The image is
~1.8 GB and the container uses ~500 MB of RAM. `docker compose down` stops it. BirdNET 3.0 models are Apache-2.0
with the BirdNET team's acceptable use policy.

## Deploy to Cloud Run

```bash
gcloud run deploy audio-xray \
  --source . \
  --region us-central1 \
  --allow-unauthenticated \
  --set-env-vars ACCESS_CODE=choose-a-code \
  --set-secrets GEMINI_API_KEY=gemini-api-key:latest
```

Access is gated by `ACCESS_CODE` (checked via the `x-access-code` header) plus a per-IP limit of 90 req/min.
The rate limiter is in-memory per instance; add `--max-instances 1` for a strict limit.
