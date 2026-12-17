import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";
import { QUESTIONS, ASCII_QUESTIONS, ANIMAL_QUESTIONS, LAB_QUESTIONS, BIRD_QUESTIONS } from "./questions.js";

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

app.get("/api/health", (_req, res) => {
  res.json({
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

app.post("/api/bird-id", async (req, res) => {
  if (!checkAccess(req, res)) return;
  if (rateLimited(req.ip)) return res.status(429).json({ error: "rate_limited" });
  if (!ai) return res.status(500).json({ error: "server_missing_api_key" });

  const { seq, audio, region = "", hint = "" } = req.body || {};
  if (typeof audio !== "string" || audio.length === 0 || audio.length > MAX_AUDIO_B64 * 2) {
    return res.status(400).json({ error: "invalid_audio" });
  }
  const month = new Date().toLocaleString("en-US", { month: "long" });
  const prompt = [
    "You are an expert field ornithologist identifying birds by sound from a short phone recording.",
    "Identify the bird that is most clearly audible. Ignore human speech, music, and people imitating birds.",
    "If no real bird is audible, set bird_heard to false and leave species empty.",
    "Be honest about uncertainty; prefer species that are common for the place and season.",
    `Season: ${month}.`,
    region ? `Location: ${String(region).slice(0, 80)}.` : "Location unknown.",
    hint ? `A fast classifier thinks it sounds like: ${String(hint).slice(0, 80)}.` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const t0 = performance.now();
  try {
    const out = await geminiJson(audio, prompt, BIRD_ID_SCHEMA);
    res.json({ seq, latencyMs: Math.round(performance.now() - t0), ...out });
  } catch (err) {
    const status = err?.statusCode ?? err?.status ?? 502;
    console.error("Bird ID error:", status, err?.message || err);
    res.status(status >= 400 && status < 600 ? status : 502).json({
      seq,
      latencyMs: Math.round(performance.now() - t0),
      error: err?.message || "upstream_error",
    });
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
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.listen(PORT, () => {
  console.log(`🩻 Audio X-Ray API listening on :${PORT} (model ${MODEL})`);
});
