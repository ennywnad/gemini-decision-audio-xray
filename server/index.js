import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI } from "@google/genai";
import { QUESTIONS, ASCII_QUESTIONS, ANIMAL_QUESTIONS } from "./questions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const API_KEY = process.env.GEMINI_API_KEY;
const ACCESS_CODE = process.env.ACCESS_CODE || "";
const MODEL = process.env.DECISIONS_MODEL || "gemini-decision-1";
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
  res.json({ ok: true, model: MODEL, accessCodeRequired: Boolean(ACCESS_CODE) });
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
    mode === "ascii" ? ASCII_QUESTIONS : mode === "animals" ? ANIMAL_QUESTIONS : QUESTIONS;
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

// ── Production: serve the built Vite app ──────────────────────────────────
if (process.env.NODE_ENV === "production") {
  const dist = path.resolve(__dirname, "../dist");
  app.use(express.static(dist, { maxAge: "1h", index: false }));
  app.get(["/ascii", "/ascii.html"], (_req, res) => res.sendFile(path.join(dist, "ascii.html")));
  app.get(["/animals", "/animals.html"], (_req, res) => res.sendFile(path.join(dist, "animals.html")));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));
}

app.listen(PORT, () => {
  console.log(`🩻 Audio X-Ray API listening on :${PORT} (model ${MODEL})`);
});
