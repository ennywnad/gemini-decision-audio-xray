// "What happened?" recaps: turn the ear's 30-minute memory into a few KB of plain text for a
// language model. No audio leaves the browser for this; the same text goes to Gemini or Ollama,
// so the two can be compared on identical input.

import { WINDOW_MS } from "./memory.js";
import { SOURCE_LABELS, WHO_LABELS, MODE_LABELS } from "./lab-insights.js";

const MAX_HEARD = 60; // most recent transcript entries to include
const MAX_TEXT = 220; // characters per transcript entry

const hm = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const hms = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
const label = (map, k) => (k ? (map[k] ?? k.replace(/_/g, " ")).toLowerCase() : null);

/** Most common non-null value of a field, with its share of the minute. */
function dominant(ticks, field) {
  const n = new Map();
  for (const t of ticks) if (t[field]) n.set(t[field], (n.get(t[field]) || 0) + 1);
  let best = null;
  for (const [k, c] of n) if (!best || c > best[1]) best = [k, c];
  return best && best[1] / ticks.length >= 0.25 ? best[0] : null;
}

/** One line describing a minute of fast-lane ticks, e.g. "live voice · child · singing · joyful · G major". */
function describeMinute(ticks) {
  const src = dominant(ticks, "src");
  if (!src || src === "quiet_room") return "quiet";
  const who = dominant(ticks.filter((t) => t.who !== "none"), "who");
  const mode = dominant(ticks.filter((t) => t.mode && t.mode !== "none"), "mode");
  const parts = [label(SOURCE_LABELS, src), label(WHO_LABELS, who), label(MODE_LABELS, mode)];
  const mood = dominant(ticks, "mood");
  if (mood) parts.push(mood);
  const key = dominant(ticks, "key");
  if (key && (mode === "singing" || src === "recorded_music")) parts.push(key);
  const beats = ticks.map((t) => t.bpm).filter(Boolean).sort((a, b) => a - b);
  if (beats.length >= ticks.length / 3) parts.push(`~${beats[beats.length >> 1]} BPM`);
  const energy = ticks.reduce((s, t) => s + (t.energy || 0), 0) / ticks.length;
  if (energy >= 3) parts.push("loud"); // energy is a 0–4 score
  return parts.filter(Boolean).join(" · ");
}

/**
 * @param {{ticks: object[], heard: object[]}} data memory.data
 * @returns {{text: string, seconds: number, entries: number, from: number, to: number} | null}
 */
export function buildRecapInput(data, now = Date.now()) {
  const since = now - WINDOW_MS;
  const ticks = data.ticks.filter((t) => t.t >= since);
  const heard = data.heard.filter((h) => h.t >= since).slice(-MAX_HEARD);
  if (!ticks.length && !heard.length) return null;

  // Minute buckets, then runs of identical minutes collapsed into one line.
  const minutes = new Map();
  for (const t of ticks) {
    const m = Math.floor(t.t / 60000);
    if (!minutes.has(m)) minutes.set(m, []);
    minutes.get(m).push(t);
  }
  const runs = [];
  let prevMinute = null;
  for (const [m, list] of [...minutes].sort((a, b) => a[0] - b[0])) {
    const what = list.length < 5 ? "barely listening" : describeMinute(list);
    const last = runs.at(-1);
    if (prevMinute != null && m - prevMinute > 1) runs.push({ from: prevMinute + 1, to: m - 1, what: "not listening" });
    if (last && last.what === what && last.to === m - 1) last.to = m;
    else runs.push({ from: m, to: m, what });
    prevMinute = m;
  }
  const at = (m) => hm(m * 60000);
  const span = (r) => (r.from === r.to ? at(r.from) : `${at(r.from)}–${at(r.to)} (${r.to - r.from + 1} min)`);

  const count = (pred) => ticks.filter(pred).length;
  const pct = (n) => `${ticks.length ? Math.round((n / ticks.length) * 100) : 0}%`;
  const from = Math.min(ticks[0]?.t ?? Infinity, heard[0]?.t ?? Infinity);

  const lines = [
    `Log from ${hm(from)} to ${hm(now)}. About ${Math.round(ticks.length / 60)} min of audio was classified (one sample per second).`,
    `Overall: talking ${pct(count((t) => t.mode === "speaking"))}, singing or humming ${pct(
      count((t) => t.mode === "singing" || t.mode === "humming_whistling"),
    )}, recorded music ${pct(count((t) => t.src === "recorded_music"))}, quiet ${pct(count((t) => t.src === "quiet_room"))}.`,
    "",
    "Minute by minute (sound source · voice · speaking/singing · mood · key · tempo):",
    ...runs.map((r) => `${span(r)}  ${r.what}`),
    "",
    heard.length ? "Words, lyrics and sounds transcribed (6 s clips):" : "No words or sounds were transcribed.",
    ...heard.map((h) => {
      const bits = [];
      if (h.text) bits.push(`${h.kind === "lyrics" ? "sung" : "said"}: "${h.text.slice(0, MAX_TEXT)}${h.text.length > MAX_TEXT ? "…" : ""}"`);
      if (h.sounds?.length) bits.push(`sounds: ${h.sounds.join(", ")}`);
      if (h.note) bits.push(`note: ${h.note}`);
      return `${hms(h.t)}  ${bits.join(" | ")}`;
    }),
  ];
  return { text: lines.join("\n"), seconds: ticks.length, entries: heard.length, from, to: now };
}
