# 🩻 Audio X-Ray

Mobile-first live audio analyzer for the **Gemini Decisions API**. Speak, and 7 calibrated
decisions (language, speaker profile, sentiment, clarity, acoustic events, and more)
update every second from a single API call. The decision latency is shown in large type.

## How it works

- **Sources:** the **Mic** (`getUserMedia`) or a **Tab** (`getDisplayMedia`; desktop Chrome/Edge, tick "Share tab audio"). The Tab button is hidden on browsers that can't share a tab.
- An **AudioWorklet** downsamples the audio to 16 kHz mono and stores it in a 3 s ring buffer.
- Every **1 s**, the last 3 s is encoded as WAV and sent to `/api/xray`. At most 2 requests are in flight; ticks are skipped if the API falls behind.
- The **Express proxy** calls `ai.decisions.create()` via `@google/genai` with all 7 questions (see `server/questions.js`) and measures the upstream latency.
- Responses carry a sequence number, and stale ones are dropped.
- **Auto-stop**: once sound has been heard, 3 s of silence (low RMS audio level) ends the session. If no sound is heard within 10 s, it also stops.
- **✦ Fluid ASCII Art (`/ascii.html` or `/ascii`)**: a real-time 2D Eulerian fluid + curl-vorticity + Chladni standing-wave ASCII canvas driven by 60 fps WebAudio FFT analysis and 6 Gemini Decisions API questions (`ASCII_QUESTIONS` in `server/questions.js`) covering vocal tone & arousal, speaker count, spoken topic, music detection, and speaking vs. singing.

## Run locally

```bash
cp .env.example .env   # set GEMINI_API_KEY (and optionally ACCESS_CODE)
npm install
npm run dev
```

Open `https://localhost:5173`. To test on a phone on the same Wi-Fi, use the `Network:` URL Vite prints and accept the
self-signed certificate (mic access requires HTTPS).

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
