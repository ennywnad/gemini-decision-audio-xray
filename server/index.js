import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";
import { QUESTIONS, ASCII_QUESTIONS, ANIMAL_QUESTIONS, LAB_QUESTIONS, BIRD_QUESTIONS, COACH_QUESTIONS } from "./questions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const API_KEY = process.env.GEMINI_API_KEY;
const ACCESS_CODE = process.env.ACCESS_CODE || "";
const MODEL = process.env.DECISIONS_MODEL || "gemini-decision-1";
const LISTEN_MODEL = process.env.LISTEN_MODEL || "gemini-flash-latest";
// Optional local transcription: any OpenAI-compatible /v1/audio/transcriptions server
// (whisper.cpp `whisper-server`, Speaches, LocalAI, LM Studio…). Words only.
const LOCAL_TRANSCRIBE_URL = process.env.LOCAL_TRANSCRIBE_URL || "";
const LOCAL_TRANSCRIBE_MODEL = process.env.LOCAL_TRANSCRIBE_MODEL || "whisper-1";
// Optional BirdNET sidecar for Bird Ear (docker compose up -d birdnet).
const BIRDNET_URL = (process.env.BIRDNET_URL || "").replace(/\/$/, "");
const DEFAULT_LISTEN_PROVIDER =
  process.env.LISTEN_PROVIDER || (API_KEY ? "gemini" : LOCAL_TRANSCRIBE_URL ? "local" : "gemini");
const RATE_LIMIT_PER_MIN = Number(process.env.RATE_LIMIT_PER_MIN) || 90;
const MAX_AUDIO_B64 = 2_000_000; // ~1.5 MB of WAV — far above a 3 s 16 kHz clip

const ai = API_KEY ? new GoogleGenAI({ apiKey: API_KEY, apiVersion: "v1beta" }) : null;

if (!API_KEY) {
  console.warn("⚠️  GEMINI_API_KEY is not set — /api/xray will return 500.");
}
if (!ACCESS_CODE) {
  console.warn("⚠️  ACCESS_CODE is not set — the API is open to anyone who can reach this server.");
}

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true); // Cloud Run sits behind a proxy; req.ip uses X-Forwarded-For
app.use(express.json({ limit: "3mb" }));

// ── Per-IP sliding-window rate limiter (in-memory, per instance) ──────────
const hits = new Map();
function rateLimited(ip) {
  const now = Date.now();
  const windowStart = now - 60_000;
  const list = (hits.get(ip) || []).filter((t) => t > windowStart);
  list.push(now);
  hits.set(ip, list);
  return list.length > RATE_LIMIT_PER_MIN;
}
setInterval(() => {
  const cutoff = Date.now() - 60_000;
  for (const [ip, list] of hits) {
    if (!list.some((t) => t > cutoff)) hits.delete(ip);
  }
}, 60_000).unref();

function checkAccess(req, res) {
  if (ACCESS_CODE && req.get("x-access-code") !== ACCESS_CODE) {
    res.status(401).json({ error: "invalid_access_code" });
    return false;
  }
  return true;
}

app.get("/api/health", async (_req, res) => {
  res.json({
    birdnet: await birdnetStatus(),
    summaryProviders: await summaryProviders(),
    ok: true,
    model: MODEL,
    listenModel: LISTEN_MODEL,
    listenProviders: listenProviders(),
    defaultListenProvider: DEFAULT_LISTEN_PROVIDER,
    accessCodeRequired: Boolean(ACCESS_CODE),
  });
});

// Lets the UI validate an access code before starting the mic.
app.post("/api/auth", (req, res) => {
  if (!checkAccess(req, res)) return;
  res.json({ ok: true });
});

async function handleDecisionRequest(req, res, defaultMode = "xray") {
  if (!checkAccess(req, res)) return;
  if (rateLimited(req.ip)) {
    return res.status(429).json({ error: "rate_limited" });
  }
  if (!ai) {
    return res.status(500).json({ error: "server_missing_api_key" });
  }

  const { seq, audio, mimeType = "audio/wav", mode = defaultMode } = req.body || {};
  if (typeof audio !== "string" || audio.length === 0 || audio.length > MAX_AUDIO_B64) {
    return res.status(400).json({ error: "invalid_audio" });
  }
  if (!["audio/wav", "audio/webm", "audio/ogg", "audio/mp4", "audio/m4a"].includes(mimeType)) {
    return res.status(400).json({ error: "unsupported_mime_type" });
  }

  const questions =
    mode === "ascii"
      ? ASCII_QUESTIONS
      : mode === "animals"
        ? ANIMAL_QUESTIONS
        : mode === "lab"
          ? LAB_QUESTIONS
          : mode === "birds"
            ? BIRD_QUESTIONS
            : mode === "coach"
              ? COACH_QUESTIONS
              : QUESTIONS;
  const t0 = performance.now();
  try {
    const result = await ai.decisions.create({
      model: MODEL,
      input: [{ type: "audio", data: audio, mime_type: mimeType }],
      questions,
    });
    const latencyMs = Math.round(performance.now() - t0);

    res.json({
      seq,
      latencyMs,
      answers: result.answers ?? null,
      usage: result.usage ?? null,
      promptFeedback: result.prompt_feedback ?? null,
    });
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    const status = err?.statusCode ?? err?.status ?? 502;
    console.error("Decisions SDK error:", status, err?.message || err);
    return res.status(status >= 400 && status < 600 ? status : 502).json({
      seq,
      latencyMs,
      error: err?.message || "upstream_error",
    });
  }
}

app.post("/api/xray", (req, res) => handleDecisionRequest(req, res, "xray"));
app.post("/api/ascii", (req, res) => handleDecisionRequest(req, res, "ascii"));
app.post("/api/animals", (req, res) => handleDecisionRequest(req, res, "animals"));
app.post("/api/lab", (req, res) => handleDecisionRequest(req, res, "lab"));
app.post("/api/birds", (req, res) => handleDecisionRequest(req, res, "birds"));
app.post("/api/coach", (req, res) => handleDecisionRequest(req, res, "coach"));

// ── Lab "listen" lane: a generative model hears a longer segment ──────────
// The Decisions API only classifies (yes/no, choice, score). Words, lyrics and species
// names need a generative model, so the lab sends gated ~6 s segments here.
const LISTEN_SCHEMA = {
  type: "object",
  properties: {
    transcript: {
      type: "string",
      description: "Verbatim words spoken or sung, in order. Empty string if no intelligible words.",
    },
    words_are: { type: "string", enum: ["speech", "lyrics", "none"] },
    sounds: {
      type: "array",
      items: { type: "string" },
      description: "Up to 4 short labels for notable non-speech sounds (e.g. 'dishes clinking', 'dog bark').",
    },
    note: {
      type: "string",
      description: "One short, friendly observation about this moment (max 14 words).",
    },
  },
  required: ["transcript", "words_are", "sounds", "note"],
};

function listenProviders() {
  const out = [];
  if (API_KEY) out.push({ id: "gemini", model: LISTEN_MODEL, where: "cloud", can: ["words", "lyrics", "sounds", "notes"] });
  if (LOCAL_TRANSCRIBE_URL) out.push({ id: "local", model: LOCAL_TRANSCRIBE_MODEL, where: "local", url: LOCAL_TRANSCRIBE_URL, can: ["words"] });
  return out;
}

/** One generative call: audio + prompt in, JSON (per schema) out. */
async function geminiJson(audio, prompt, schema) {
  const result = await ai.models.generateContent({
    model: LISTEN_MODEL,
    contents: [{ role: "user", parts: [{ inlineData: { mimeType: "audio/wav", data: audio } }, { text: prompt }] }],
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: schema,
      temperature: 0.2,
      thinkingConfig: { thinkingBudget: 0 },
    },
  });
  let parsed = null;
  try {
    parsed = JSON.parse(result.text ?? "null");
  } catch {}
  return { model: LISTEN_MODEL, result: parsed, usage: result.usageMetadata ?? null };
}

async function listenWithGemini(audio, context) {
  const prior = String(context).slice(-300);
  const prompt = [
    "You are an attentive ear listening to a short audio segment from a home microphone.",
    "Transcribe any words exactly (speech or song lyrics). Do not invent words you cannot hear.",
    prior ? `For continuity, the words heard just before this segment were: "${prior}"` : "",
  ]
    .filter(Boolean)
    .join("\n");
  return geminiJson(audio, prompt, LISTEN_SCHEMA);
}

async function listenWithLocal(audio, context) {
  const form = new FormData();
  form.append("file", new Blob([Buffer.from(audio, "base64")], { type: "audio/wav" }), "segment.wav");
  form.append("model", LOCAL_TRANSCRIBE_MODEL);
  form.append("response_format", "json");
  if (context) form.append("prompt", String(context).slice(-200));
  const r = await fetch(LOCAL_TRANSCRIBE_URL, { method: "POST", body: form, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) {
    const err = new Error(`local_transcriber_${r.status}`);
    err.status = 502;
    throw err;
  }
  const data = await r.json();
  const text = String(data.text ?? "").trim();
  // Whisper hallucinates short stock phrases on silence/noise; drop the usual suspects.
  const junk = /^(\[.*\]|\(.*\)|thank you\.?|thanks for watching!?|you)$/i.test(text);
  return {
    model: LOCAL_TRANSCRIBE_MODEL,
    result: {
      transcript: junk ? "" : text,
      words_are: text && !junk ? "speech" : "none",
      sounds: [],
      note: "",
    },
    usage: null,
  };
}

app.post("/api/listen", async (req, res) => {
  if (!checkAccess(req, res)) return;
  if (rateLimited(req.ip)) return res.status(429).json({ error: "rate_limited" });

  const { seq, audio, context = "", provider = DEFAULT_LISTEN_PROVIDER } = req.body || {};
  if (typeof audio !== "string" || audio.length === 0 || audio.length > MAX_AUDIO_B64 * 2) {
    return res.status(400).json({ error: "invalid_audio" });
  }
  if (provider === "gemini" && !ai) return res.status(500).json({ error: "server_missing_api_key" });
  if (provider === "local" && !LOCAL_TRANSCRIBE_URL) {
    return res.status(400).json({ error: "local_transcriber_not_configured" });
  }
  if (provider !== "gemini" && provider !== "local") return res.status(400).json({ error: "unknown_provider" });

  const t0 = performance.now();
  try {
    const out = provider === "local" ? await listenWithLocal(audio, context) : await listenWithGemini(audio, context);
    res.json({ seq, provider, latencyMs: Math.round(performance.now() - t0), ...out });
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    const status = err?.statusCode ?? err?.status ?? 502;
    console.error(`Listen (${provider}) error:`, status, err?.message || err);
    res.status(status >= 400 && status < 600 ? status : 502).json({
      seq,
      provider,
      latencyMs,
      error: err?.cause?.code === "ECONNREFUSED" ? "local_transcriber_unreachable" : err?.message || "upstream_error",
    });
  }
});

// ── Lab recap: "what happened?" from the memory digest (text only) ──────────
// The browser condenses its 30-minute memory into a few KB of text (minute-by-minute fast-lane
// tallies plus timestamped transcripts). No audio is sent, so a local LLM can do this as well as a
// cloud one: the same input goes to whichever provider is picked.
const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    headline: { type: "string", description: "The gist in at most 10 words, e.g. 'Quiet afternoon, then a singalong'." },
    recap: {
      type: "string",
      description: "2 to 4 plain sentences on what happened, in time order, with clock times for notable moments.",
    },
    moments: {
      type: "array",
      maxItems: 4,
      items: {
        type: "object",
        properties: {
          time: { type: "string", description: "Clock time as written in the log, e.g. '6:10 PM'." },
          what: { type: "string", description: "What happened then (max 12 words)." },
        },
        required: ["time", "what"],
      },
      description: "Up to 4 notable moments, in time order. Empty if nothing stood out.",
    },
  },
  required: ["headline", "recap", "moments"],
};

const SUMMARY_PROMPT = `You are summarizing what a home listening device heard over the last half hour.
Below is its log: minute-by-minute tallies from an audio classifier (what made the sound, whose voice,
speaking or singing, mood, musical key) and timestamped transcripts of words and lyrics.
Write a short, friendly recap for the person who lives there.
- Only state what the log supports. Never invent words, names or events.
- Voice types ("child", "adult (fem.)") are guesses about how a voice sounds; don't name people.
- Use the log's clock times. Round long stretches ("about 10 minutes of talking").
- If the log is mostly silence, say so briefly.
- No greeting, no sign-off, third person, at most 4 sentences in the recap.`;

/** Model text → JSON, or a clear error instead of a JSON.parse stack. */
function parseSummary(text, who) {
  try {
    return JSON.parse(text || "null");
  } catch {
    throw new HttpError(502, { error: `${who}_bad_json` });
  }
}

const SUMMARY_MODEL = process.env.SUMMARY_MODEL || LISTEN_MODEL;
const OLLAMA_URL = (process.env.OLLAMA_URL || "").replace(/\/$/, "");
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || "qwen3.6:35b-a3b"; // MoE, ~3B active: fast on a Mac
const MAX_SUMMARY_INPUT = 24_000; // characters; the browser sends ~2–8 KB

let ollamaCache = { at: 0, value: null };
async function ollamaStatus() {
  if (!OLLAMA_URL) return { available: false, reason: "not_configured" };
  if (Date.now() - ollamaCache.at < 15_000) return ollamaCache.value;
  let value;
  try {
    const r = await fetch(`${OLLAMA_URL}/api/tags`, { signal: AbortSignal.timeout(1500) });
    const names = ((await r.json()).models ?? []).map((m) => m.name);
    const has = names.includes(OLLAMA_MODEL) || names.includes(`${OLLAMA_MODEL}:latest`);
    value = has ? { available: true } : { available: false, reason: "model_not_pulled" };
  } catch {
    value = { available: false, reason: "unreachable" };
  }
  ollamaCache = { at: Date.now(), value };
  return value;
}

async function summaryProviders() {
  const out = [];
  if (API_KEY) out.push({ id: "gemini", model: SUMMARY_MODEL, where: "cloud", available: true });
  if (OLLAMA_URL) out.push({ id: "ollama", model: OLLAMA_MODEL, where: "local", ...(await ollamaStatus()) });
  return out;
}

async function summarizeWithGemini(input) {
  const result = await ai.models.generateContent({
    model: SUMMARY_MODEL,
    contents: [{ role: "user", parts: [{ text: `${SUMMARY_PROMPT}\n\n${input}` }] }],
    config: {
      responseMimeType: "application/json",
      responseJsonSchema: SUMMARY_SCHEMA,
      temperature: 0.3,
      thinkingConfig: { thinkingBudget: 0 },
    },
  });
  const u = result.usageMetadata ?? {};
  return {
    model: SUMMARY_MODEL,
    result: parseSummary(result.text, "gemini"),
    tokens: { input: u.promptTokenCount ?? null, output: u.candidatesTokenCount ?? null },
  };
}

async function summarizeWithOllama(input) {
  const r = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: OLLAMA_MODEL,
      messages: [
        { role: "system", content: SUMMARY_PROMPT },
        { role: "user", content: input },
      ],
      format: SUMMARY_SCHEMA,
      stream: false,
      think: false,
      keep_alive: "15m", // auto-recaps come every 10 min; keep the model loaded between them
      options: { temperature: 0.3, num_ctx: 8192 },
    }),
    signal: AbortSignal.timeout(180_000), // a cold load of a 20 GB model takes a while
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(502, { error: data.error ? `ollama: ${data.error}` : `ollama_${r.status}` });
  return {
    model: OLLAMA_MODEL,
    result: parseSummary(data.message?.content, "ollama"),
    tokens: { input: data.prompt_eval_count ?? null, output: data.eval_count ?? null },
    // Ollama reports where the time went; a cold start shows up as loadMs.
    timing: {
      loadMs: Math.round((data.load_duration ?? 0) / 1e6),
      promptMs: Math.round((data.prompt_eval_duration ?? 0) / 1e6),
      genMs: Math.round((data.eval_duration ?? 0) / 1e6),
    },
  };
}

app.post("/api/summary", async (req, res) => {
  if (!checkAccess(req, res)) return;
  if (rateLimited(req.ip)) return res.status(429).json({ error: "rate_limited" });
  const { input, provider = API_KEY ? "gemini" : "ollama" } = req.body || {};
  if (typeof input !== "string" || !input.trim() || input.length > MAX_SUMMARY_INPUT) {
    return res.status(400).json({ error: "invalid_input" });
  }
  if (provider === "gemini" && !ai) return res.status(500).json({ error: "server_missing_api_key" });
  if (provider === "ollama") {
    const st = await ollamaStatus();
    if (!st.available) return res.status(503).json({ provider, error: `ollama_${st.reason}` });
  }
  if (provider !== "gemini" && provider !== "ollama") return res.status(400).json({ error: "unknown_provider" });

  const t0 = performance.now();
  try {
    const out = provider === "ollama" ? await summarizeWithOllama(input) : await summarizeWithGemini(input);
    if (!out.result?.recap) throw new HttpError(502, { error: "empty_summary" });
    res.json({ provider, where: provider === "ollama" ? "local" : "cloud", latencyMs: Math.round(performance.now() - t0), inputChars: input.length, ...out });
  } catch (err) {
    const latencyMs = Math.round(performance.now() - t0);
    if (err instanceof HttpError) return res.status(err.status).json({ provider, latencyMs, ...err.body });
    if (provider === "ollama") ollamaCache.at = 0; // re-check reachability next time
    const status = err?.statusCode ?? err?.status ?? 502;
    console.error(`Summary (${provider}) error:`, status, err?.message || err);
    res.status(status >= 400 && status < 600 ? status : 502).json({
      provider,
      latencyMs,
      error: err?.cause?.code === "ECONNREFUSED" ? "ollama_unreachable" : err?.message || "upstream_error",
    });
  }
});

// ── Bird Ear slow lane: species ID of a gated segment ─────────────────────
const BIRD_ID_SCHEMA = {
  type: "object",
  properties: {
    bird_heard: { type: "boolean", description: "True only if a real, live bird is audible." },
    species: { type: "string", description: "Most likely species (common name), or empty string." },
    scientific_name: { type: "string", description: "Scientific name of that species, or empty string." },
    confidence: { type: "string", enum: ["none", "low", "medium", "high"] },
    alternatives: {
      type: "array",
      items: { type: "string" },
      description: "Up to 3 other plausible species (common names), most likely first.",
    },
    sound_description: {
      type: "string",
      description: "What the bird sound is like, e.g. 'clear rising whistle, repeated 3 times' (max 14 words).",
    },
    tip: {
      type: "string",
      description: "One short tip to confirm the ID by ear or eye (max 18 words), or empty string.",
    },
  },
  required: ["bird_heard", "species", "scientific_name", "confidence", "alternatives", "sound_description", "tip"],
};

// ── BirdNET sidecar (optional, local) ──────────────────────────────────────
// A Docker container running BirdNET 3.0 (see birdnet/ and docker-compose.yml). It hears up to
// 15 kHz at 32 kHz, where Gemini resamples to 16 kHz and misses high singers like kinglets.
let birdnetCache = { at: 0, value: null };
async function birdnetStatus() {
  if (!BIRDNET_URL) return { available: false, reason: "not_configured" };
  if (Date.now() - birdnetCache.at < 15_000) return birdnetCache.value;
  let value;
  try {
    const r = await fetch(`${BIRDNET_URL}/health`, { signal: AbortSignal.timeout(1500) });
    const h = await r.json();
    value = { available: r.ok, model: h.model, classes: h.classes, sampleRate: h.sampleRate, zips: h.zips };
  } catch {
    value = { available: false, reason: "unreachable" };
  }
  birdnetCache = { at: Date.now(), value };
  return value;
}

async function birdnetIdentify(audio, location) {
  const r = await fetch(`${BIRDNET_URL}/identify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ audio, location }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const err = new Error(data.error || `birdnet_${r.status}`);
    err.status = 502;
    throw err;
  }
  return data;
}

app.get("/api/bird-location", async (req, res) => {
  if (!checkAccess(req, res)) return;
  if (!(await birdnetStatus()).available) return res.status(503).json({ error: "birdnet_unavailable" });
  try {
    const r = await fetch(`${BIRDNET_URL}/locate?q=${encodeURIComponent(String(req.query.q ?? "").slice(0, 80))}`, {
      signal: AbortSignal.timeout(3000),
    });
    res.status(r.status).json(await r.json());
  } catch {
    res.status(502).json({ error: "birdnet_unreachable" });
  }
});

/** Base64 PCM16 mono WAV → base64 16 kHz WAV (box filter). Gemini resamples to 16 kHz anyway. */
function wavTo16k(b64) {
  const buf = Buffer.from(b64, "base64");
  let off = 12;
  let rate = 0;
  while (off + 8 <= buf.length) {
    const id = buf.toString("ascii", off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === "fmt ") rate = buf.readUInt32LE(off + 12);
    if (id === "data") {
      if (!rate || rate <= 16000) return b64;
      const pcm = new Int16Array(buf.buffer.slice(buf.byteOffset + off + 8, buf.byteOffset + off + 8 + size));
      const ratio = rate / 16000;
      const outLen = Math.floor(pcm.length / ratio);
      const out = Buffer.alloc(44 + outLen * 2);
      for (let o = 0; o < outLen; o++) {
        const a = Math.floor(o * ratio);
        const b = Math.min(pcm.length, Math.floor((o + 1) * ratio));
        let sum = 0;
        for (let i = a; i < b; i++) sum += pcm[i];
        out.writeInt16LE(Math.round(sum / Math.max(1, b - a)), 44 + o * 2);
      }
      out.write("RIFF", 0);
      out.writeUInt32LE(36 + outLen * 2, 4);
      out.write("WAVEfmt ", 8);
      out.writeUInt32LE(16, 16);
      out.writeUInt16LE(1, 20);
      out.writeUInt16LE(1, 22);
      out.writeUInt32LE(16000, 24);
      out.writeUInt32LE(32000, 28);
      out.writeUInt16LE(2, 32);
      out.writeUInt16LE(16, 34);
      out.write("data", 36);
      out.writeUInt32LE(outLen * 2, 40);
      return out.toString("base64");
    }
    off += 8 + size + (size & 1);
  }
  return b64;
}

// BirdNET scores aren't probabilities, but these cut-offs match how its authors suggest reading them.
const bnLabel = (score) => (score >= 0.8 ? "high" : score >= 0.5 ? "medium" : score >= 0.25 ? "low" : "none");
const sameBird = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

class HttpError extends Error {
  constructor(status, body) {
    super(body.error);
    this.status = status;
    this.body = body;
  }
}

/** The answer the UI shows, built from BirdNET's detections and (optionally) Gemini's JSON. */
function birdAnswer({ birdnet, g, bnOk }) {
  const top = birdnet?.detections?.[0];
  const bnHeard = top && top.confidence >= 0.25;
  let result;
  let source;
  if (bnHeard) {
    source = "birdnet";
    const agrees = !g?.species || sameBird(g.species, top.species);
    result = {
      bird_heard: true,
      species: top.species,
      scientific_name: top.scientific_name,
      confidence: bnLabel(top.confidence),
      alternatives: birdnet.detections.slice(1, 4).map((d) => d.species),
      sound_description: g?.sound_description ?? "",
      tip: agrees ? (g?.tip ?? "") : "",
    };
  } else if (g) {
    source = "gemini";
    result = g;
  } else {
    source = "birdnet";
    result = { bird_heard: false, species: "", scientific_name: "", confidence: "none", alternatives: [], sound_description: "", tip: "" };
  }
  // Gemini alone goes on the life list only when BirdNET isn't set up at all: measured on kinglet, waxwing and
  // warbler recordings, it named the wrong species 5 times out of 5, three of them with "high" confidence.
  const lifeListOk =
    result.bird_heard && (source === "birdnet" ? top.confidence >= 0.5 : !bnOk && ["medium", "high"].includes(result.confidence));
  return { result, source, lifeListOk };
}

/**
 * Species ID for one gated segment: BirdNET first (local, ~100 ms), then Gemini for the words.
 * Calls onBirdnet(partial) the moment BirdNET answers, so a streaming client can show the species
 * while Gemini is still writing. Throws HttpError before any partial for request-level problems.
 */
async function identifyBirdSegment({ seq, audio, region = "", hint = "", provider }, onBirdnet) {
  const t0 = performance.now();
  const bnOk = (await birdnetStatus()).available;
  provider ??= bnOk && ai ? "both" : bnOk ? "birdnet" : "gemini";
  if (!["both", "birdnet", "gemini"].includes(provider)) throw new HttpError(400, { error: "unknown_provider" });
  if (provider !== "gemini" && !bnOk) {
    if (provider === "birdnet") throw new HttpError(503, { error: "birdnet_unavailable" });
    provider = "gemini"; // "both" degrades to Gemini alone
  }
  if (provider !== "birdnet" && !ai) throw new HttpError(500, { error: "server_missing_api_key" });
  const place = String(region).slice(0, 80);

  // 1. BirdNET: local, hears the high songs.
  let birdnet = null;
  let birdnetError = null;
  if (provider !== "gemini") {
    try {
      const tb = performance.now();
      birdnet = { ...(await birdnetIdentify(audio, place)), roundTripMs: Math.round(performance.now() - tb) };
    } catch (err) {
      birdnetError = err?.cause?.code === "ECONNREFUSED" ? "birdnet_unreachable" : err.message;
      console.error("BirdNET error:", birdnetError);
      if (provider === "birdnet") throw new HttpError(502, { seq, error: birdnetError });
    }
    if (birdnet) {
      onBirdnet?.({
        seq,
        provider,
        latencyMs: Math.round(performance.now() - t0),
        model: birdnet.model,
        birdnet,
        ...birdAnswer({ birdnet, g: null, bnOk }),
        geminiPending: provider === "both",
      });
    }
  }
  const top = birdnet?.detections?.[0];
  const bnHeard = top && top.confidence >= 0.25;

  // 2. Gemini: description + tip, using BirdNET's scores as evidence; or the whole answer without BirdNET.
  let gemini = null;
  if (provider !== "birdnet") {
    const month = new Date().toLocaleString("en-US", { month: "long" });
    const where = birdnet?.location
      ? `Location: ${place} (${birdnet.location.lat.toFixed(2)}, ${birdnet.location.lon.toFixed(2)}).`
      : place
        ? `Location: ${place}.`
        : "Location unknown.";
    const evidence = bnHeard
      ? [
          `A local bird-sound classifier (BirdNET 3.0) scored this clip: ${birdnet.detections
            .slice(0, 3)
            .map((d) => `${d.species} ${d.confidence.toFixed(2)}`)
            .join("; ")}.`,
          "BirdNET hears up to 15 kHz; you only hear up to 8 kHz, so it is more reliable for high-pitched songs.",
          "Unless you clearly hear a different bird, use its top species, and write the description and tip for that species.",
        ].join("\n")
      : "";
    const prompt = [
      "You are an expert field ornithologist identifying birds by sound from a short phone recording.",
      "Identify the bird that is most clearly audible. Ignore human speech, music, and people imitating birds.",
      "If no real bird is audible, set bird_heard to false and leave species empty.",
      "Be honest about uncertainty; prefer species that are common for the place and season.",
      `Season: ${month}.`,
      where,
      hint ? `A fast classifier thinks it sounds like: ${String(hint).slice(0, 80)}.` : "",
      evidence,
    ]
      .filter(Boolean)
      .join("\n");
    try {
      const tg = performance.now();
      gemini = { ...(await geminiJson(wavTo16k(audio), prompt, BIRD_ID_SCHEMA)), latencyMs: Math.round(performance.now() - tg) };
    } catch (err) {
      const status = err?.statusCode ?? err?.status ?? 502;
      console.error("Bird ID (Gemini) error:", status, err?.message || err);
      if (!birdnet) {
        throw new HttpError(status >= 400 && status < 600 ? status : 502, {
          seq,
          latencyMs: Math.round(performance.now() - t0),
          error: err?.message || "upstream_error",
        });
      }
    }
  }

  // 3. One answer. BirdNET wins when it heard something; Gemini alone is a suggestion.
  const g = gemini?.result ?? null;
  return {
    seq,
    provider,
    latencyMs: Math.round(performance.now() - t0),
    model: [birdnet && birdnet.model, gemini && gemini.model].filter(Boolean).join(" + "),
    ...birdAnswer({ birdnet, g, bnOk }),
    birdnet,
    birdnetError,
    gemini: gemini && { model: gemini.model, latencyMs: gemini.latencyMs, result: g, usage: gemini.usage },
    usage: gemini?.usage ?? null,
  };
}

// With {stream: true} the answer arrives as NDJSON: a "birdnet" line as soon as BirdNET answers,
// then a "final" line once Gemini is done (or an "error" line). Each line carries t = ms since the
// request reached the server. Without it, one JSON object once everything is done.
app.post("/api/bird-id", async (req, res) => {
  if (!checkAccess(req, res)) return;
  if (rateLimited(req.ip)) return res.status(429).json({ error: "rate_limited" });
  const { seq, audio, region, hint, provider, stream = false } = req.body || {};
  if (typeof audio !== "string" || audio.length === 0 || audio.length > MAX_AUDIO_B64 * 2) {
    return res.status(400).json({ error: "invalid_audio" });
  }
  const params = { seq, audio, region, hint, provider };
  const fail = (err) => {
    if (err instanceof HttpError) return { status: err.status, body: err.body };
    console.error("Bird ID error:", err);
    return { status: 502, body: { seq, error: err?.message || "upstream_error" } };
  };

  if (!stream) {
    try {
      return res.json(await identifyBirdSegment(params));
    } catch (err) {
      const { status, body } = fail(err);
      return res.status(status).json(body);
    }
  }

  const t0 = performance.now();
  let started = false;
  const send = (obj) => {
    if (!started) {
      started = true;
      res.status(200).set({ "Content-Type": "application/x-ndjson", "Cache-Control": "no-cache", "X-Accel-Buffering": "no" });
      res.flushHeaders();
    }
    res.write(`${JSON.stringify({ ...obj, t: Math.round(performance.now() - t0) })}\n`);
  };
  try {
    const final = await identifyBirdSegment(params, (partial) => send({ type: "birdnet", ...partial }));
    send({ type: "final", ...final });
    res.end();
  } catch (err) {
    const { status, body } = fail(err);
    if (!started) return res.status(status).json(body); // nothing streamed yet: a normal HTTP error
    send({ type: "error", status, ...body });
    res.end();
  }
});

app.get("/api/birds/questions", (_req, res) => res.json(BIRD_QUESTIONS));

// The exact questions the fast lane asks, for the Lab's "what the model is asked" panel.
app.get("/api/lab/questions", (_req, res) => res.json(LAB_QUESTIONS));

// ── Production: serve the built Vite app ──────────────────────────────────
if (process.env.NODE_ENV === "production") {
  const dist = path.resolve(__dirname, "../dist");
  app.use(express.static(dist, { maxAge: "1h", index: false }));
  app.get(["/ascii", "/ascii.html"], (_req, res) => res.sendFile(path.join(dist, "ascii.html")));
  app.get(["/animals", "/animals.html"], (_req, res) => res.sendFile(path.join(dist, "animals.html")));
  app.get(["/lab", "/lab.html"], (_req, res) => res.sendFile(path.join(dist, "lab.html")));
  app.get(["/birds", "/birds.html"], (_req, res) => res.sendFile(path.join(dist, "birds.html")));
  app.get(["/coach", "/coach.html"], (_req, res) => res.sendFile(path.join(dist, "coach.html")));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.listen(PORT, () => {
  console.log(`🩻 Audio X-Ray API listening on :${PORT} (model ${MODEL})`);
});
