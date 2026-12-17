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
    mode === "ascii" ? "/api/ascii" : mode === "animals" ? "/api/animals" : mode === "lab" ? "/api/lab" : mode === "birds" ? "/api/birds" : "/api/xray";
  return post(endpoint, { seq, audio: audioB64, mimeType: "audio/wav", mode }, signal);
};

/** Lab "listen" lane: generative transcription / bird ID of a longer, gated segment. */
export const listenSegment = (seq, audioB64, context, provider, signal) =>
  post("/api/listen", { seq, audio: audioB64, context, provider }, signal);

/** Bird Ear slow lane: species ID of a gated segment. */
export const identifyBird = (seq, audioB64, { region, hint } = {}, signal) =>
  post("/api/bird-id", { seq, audio: audioB64, region, hint }, signal);
