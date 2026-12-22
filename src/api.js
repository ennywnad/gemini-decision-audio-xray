const CODE_KEY = "audio-xray:access-code";

export const accessCode = {
  get: () => localStorage.getItem(CODE_KEY) || "",
  set: (v) => localStorage.setItem(CODE_KEY, v),
  clear: () => localStorage.removeItem(CODE_KEY),
};

export class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

async function post(path, body, signal) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-access-code": accessCode.get() },
    body: JSON.stringify(body ?? {}),
    signal,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  if (!res.ok) throw new ApiError(res.status, data?.error || `http_${res.status}`);
  return data;
}

export async function getHealth() {
  const res = await fetch("/api/health");
  if (!res.ok) throw new ApiError(res.status, "health_failed");
  return res.json();
}

export const checkAccessCode = () => post("/api/auth");

/** @returns {Promise<{seq:number, latencyMs:number, answers:object|null, usage:object|null, promptFeedback:object|null}>} */
export const analyzeChunk = (seq, audioB64, signal, mode = "xray") => {
  const endpoint =
    mode === "ascii" ? "/api/ascii" : mode === "animals" ? "/api/animals" : mode === "lab" ? "/api/lab" : mode === "birds" ? "/api/birds" : mode === "coach" ? "/api/coach" : "/api/xray";
  return post(endpoint, { seq, audio: audioB64, mimeType: "audio/wav", mode }, signal);
};

/** Lab recap: a text-only summary of the memory log. provider: "gemini" | "ollama". */
export const summarize = (input, provider, signal) => post("/api/summary", { input, provider }, signal);

/** Lab "listen" lane: generative transcription / bird ID of a longer, gated segment. */
export const listenSegment = (seq, audioB64, context, provider, signal) =>
  post("/api/listen", { seq, audio: audioB64, context, provider }, signal);

/**
 * Bird Ear slow lane: species ID of a gated segment, streamed. provider: "both" | "birdnet" | "gemini".
 * The server answers in NDJSON: onEvent gets a {type: "birdnet"} event as soon as BirdNET has a species,
 * then the promise resolves with the {type: "final"} event once Gemini is done.
 */
export async function identifyBird(seq, audioB64, { region, hint, provider } = {}, signal, onEvent) {
  const res = await fetch("/api/bird-id", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-access-code": accessCode.get() },
    body: JSON.stringify({ seq, audio: audioB64, region, hint, provider, stream: true }),
    signal,
  });
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, data?.error || `http_${res.status}`);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      if (ev.type === "final") return ev;
      if (ev.type === "error") throw new ApiError(ev.status ?? 502, ev.error || "stream_error");
      onEvent?.(ev);
    }
  }
  throw new ApiError(502, "stream_ended_early");
}

/** ZIP code or "lat, lon" → coordinates + species BirdNET expects there this week. */
export async function locateBirdPlace(q) {
  const res = await fetch(`/api/bird-location?q=${encodeURIComponent(q)}`, { headers: { "x-access-code": accessCode.get() } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error || `http_${res.status}`);
  return data;
}
