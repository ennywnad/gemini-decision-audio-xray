// Audio X-Ray Lab: one capture, three lanes.
//   edge  → src/lab/edge-dsp.js     (pitch + key, in browser, ~30 Hz)
//   fast  → src/live-loop.js        (Decisions API, 10 questions, 1 Hz)
//   slow  → src/lab/listen-loop.js  (generative / local ASR, 6 s segments, gated by the fast lane)

import { getHealth, checkAccessCode, accessCode, summarize } from "./api.js";
import { startCapture, canShareTab, SAMPLE_RATE } from "./audio/mic.js";
import { LiveLoop } from "./live-loop.js";
import { mountCards } from "./ui/cards.js";
import { mountHud } from "./ui/hud.js";
import { mountScope } from "./ui/scope.js";
import { requireAccessCode } from "./ui/access-gate.js";
import { armConfirm } from "./ui/confirm-button.js";
import { LAB_INSIGHTS, LAB_CATEGORIES } from "./lab/lab-insights.js";
import { createEdgeDsp } from "./lab/edge-dsp.js";
import { createTempo, bpmBucket } from "./lab/tempo.js";
import { ListenLoop, SEGMENT_SECONDS } from "./lab/listen-loop.js";
import { createMemory } from "./lab/memory.js";
import { buildRecapInput } from "./lab/recap.js";
import { mountPipeline, mountLadder } from "./lab/pipeline.js";
import { mountPitchTrace, mountChroma, renderDigest } from "./lab/views.js";
import { mountTimeline } from "./lab/timeline.js";

const $ = (id) => document.getElementById(id);
const micBtn = $("mic-btn");
const tabBtn = $("tab-btn");
const buttons = [micBtn, tabBtn];
const statusEl = $("status");
const subEl = $("substatus");
const toastEl = $("toast");
const optEar = $("opt-ear");
const optGate = $("opt-gate");
const optProvider = $("opt-provider");
const optRecap = $("opt-recap");
const optAutoRecap = $("opt-auto-recap");

const cards = mountCards($("cards"), { insights: LAB_INSIGHTS, categories: LAB_CATEGORIES });
const hud = mountHud($("hud"));
const scope = mountScope({ canvas: $("scope-wave"), levelTarget: document.body });
const pipeline = mountPipeline($("pipeline"));
const ladder = mountLadder($("ladder"));
const trace = mountPitchTrace($("pitch-trace"));
const chromaView = mountChroma($("chroma"));
const timeline = mountTimeline($("timeline"));
const memory = createMemory();

if (canShareTab()) tabBtn.hidden = false;

let state = "idle";
let activeSource = null;
let capture = null;
let fast = null;
let edge = null;
let tempo = null;
let listen = null;
let wakeLock = null;
let accessRequired = false;
let health = null;
let sessionStart = 0;

// Per-session counters
let skipped = 0;
let slowSent = 0;
let slowSkipped = 0;
let lastGateReason = "--";
let lastKey = null;
let lastTempo = null; // latest tempo result with a steady beat, or null
let lastPitchAt = 0;
let tickVoiced = 0; // edge frames since the last fast tick (feeds memory's in-tune)
let tickInTune = 0;
const recentFrames = []; // {t, voiced, inTune} for a 3 s in-tune window that matches the model's window

// ── Small helpers ───────────────────────────────────────────────────────────
function setState(next, source = activeSource) {
  state = next;
  activeSource = next === "idle" ? null : source;
  document.body.dataset.state = next;
  document.body.dataset.source = activeSource ?? "";
  for (const btn of buttons) {
    const mine = btn.dataset.source === activeSource;
    btn.setAttribute("aria-pressed", String(next === "live" && mine));
    btn.classList.toggle("is-active", mine && next !== "idle");
    btn.disabled = next === "starting" || next === "stopping" || (next === "live" && !mine);
  }
}

function setStatus(main, sub) {
  statusEl.textContent = main;
  if (sub != null) subEl.textContent = sub;
}

let toastTimer = 0;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.hidden = true), 4000);
}

function blink(id) {
  const el = $(id);
  el.classList.remove("on");
  void el.offsetWidth;
  el.classList.add("on");
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;

async function ensureAccess() {
  if (!accessRequired) return;
  if (accessCode.get()) {
    try {
      await checkAccessCode();
      return;
    } catch {
      accessCode.clear();
    }
  }
  await requireAccessCode();
}

// ── Slow-lane provider choice ───────────────────────────────────────────────
const PROVIDER_KEY = "audio-xray:lab-provider";
function provider() {
  return optProvider.value || null;
}
function providerInfo() {
  return health?.listenProviders?.find((p) => p.id === provider()) ?? null;
}
function renderProvider() {
  const p = providerInfo();
  const engine = p ? `${p.model}${p.where === "local" ? " · local" : ""}` : "off";
  pipeline.engine("slow.model", engine);
  pipeline.set("slow.proxy", p ? `→ ${p.id}` : "no provider");
  $("slow-tag").textContent = p
    ? `SLOW · ${p.model} · ${p.where} · every ${SEGMENT_SECONDS} s, gated`
    : "SLOW · no provider configured";
  $("slow-tag").classList.toggle("is-local", p?.where === "local");
  $("mm-slow-model").textContent = p ? p.model : "--";
  $("mm-slow-where").textContent = p?.where ?? "--";
}
optProvider.addEventListener("change", () => {
  localStorage.setItem(PROVIDER_KEY, optProvider.value);
  renderProvider();
});

// ── Cascade gate: fast-lane evidence accumulated over each slow segment ─────
const freshEvidence = () => ({ speech: 0, sing: 0, music: 0, loud: false });
let evidence = freshEvidence();

function absorbEvidence(a) {
  if (!a) return;
  const p = (q, k) => a[q]?.probabilities?.[k] ?? 0;
  evidence.speech = Math.max(evidence.speech, a.contains_speech?.noul ?? 0);
  evidence.sing = Math.max(evidence.sing, p("vocal_mode", "singing") + p("vocal_mode", "humming_whistling") + p("vocal_mode", "rap_chant"));
  evidence.music = Math.max(evidence.music, p("sound_source", "recorded_music"));
}

function gate() {
  const ev = evidence;
  evidence = freshEvidence();
  if (!provider()) return { send: false, reason: "no provider" };
  if (!ev.loud) return { send: false, reason: "silence" };
  if (!optGate.checked) return { send: true, reason: "gate off" };
  const reasons = [];
  if (ev.speech >= 0.5) reasons.push("words");
  if (ev.sing >= 0.5) reasons.push("singing");
  if (ev.music >= 0.5) reasons.push("music");
  return reasons.length ? { send: true, reason: reasons.join("+") } : { send: false, reason: "nothing to transcribe" };
}

// ── Edge lane rendering ─────────────────────────────────────────────────────
let edgeUiAt = 0;
function onEdgeFrame(f) {
  const now = performance.now();
  trace.push(f.pitch);
  recentFrames.push({ t: now, voiced: Boolean(f.pitch), inTune: f.pitch ? Math.abs(f.pitch.cents) <= 25 : false });
  while (recentFrames.length && now - recentFrames[0].t > 3000) recentFrames.shift();

  if (f.pitch) {
    lastPitchAt = now;
    tickVoiced++;
    if (Math.abs(f.pitch.cents) <= 25) tickInTune++;
    $("note-name").textContent = f.pitch.name;
    $("note-sub").textContent = `${f.pitch.cents >= 0 ? "+" : ""}${f.pitch.cents}¢ · ${f.pitch.hz.toFixed(1)} Hz`;
    $("cents-needle").style.setProperty("--c", f.pitch.cents / 50);
    $("cents-needle").classList.toggle("in-tune", Math.abs(f.pitch.cents) <= 25);
    blink("light-edge");
  } else if (now - lastPitchAt > 600) {
    $("note-name").textContent = "—";
  }

  lastKey = f.key;
  trace.setKey(f.key && f.key.confidence > 0.25 ? f.key : null);

  if (now - edgeUiAt < 150) return; // DOM text at ~7 Hz is plenty
  edgeUiAt = now;
  chromaView.update(f.chroma, f.key && f.key.confidence > 0.25 ? f.key : null);
  if (f.key) {
    $("key-name").textContent = f.key.name;
    $("key-sub").textContent = `r = ${f.key.r.toFixed(2)} · runner-up ${f.key.runnerUp.name}`;
    $("key-conf").style.width = `${Math.round(f.key.confidence * 100)}%`;
    $("key-name").classList.toggle("is-unsure", f.key.confidence <= 0.25);
  }
  const voiced = recentFrames.filter((x) => x.voiced);
  $("xc-tune").textContent = voiced.length > 10 ? `${Math.round((voiced.filter((x) => x.inTune).length / voiced.length) * 100)}%` : "--";
  $("xc-dspmode").textContent = f.key && f.key.confidence > 0.25 ? f.key.mode : "--";

  pipeline.set("edge.src", `${(f.sampleRate / 1000).toFixed(1)} kHz · ${activeSource}`);
  pipeline.set("edge.fft", `${(f.sampleRate / f.fftSize).toFixed(1)} Hz/bin`);
  pipeline.set("edge.yin", f.pitch ? `${f.pitch.hz.toFixed(1)} Hz` : "unvoiced");
  pipeline.set("edge.key", f.key ? `${f.key.name} · r ${f.key.r.toFixed(2)}` : "listening");
  pipeline.set("edge.ui", `${f.stats.msPerFrame.toFixed(2)} ms/frame`);
  pipeline.flow("edge", ["src", "fft", "yin", "key", "beat", "ui"], 25);
  ladder.set("edge", f.stats.msPerFrame);
  $("mm-edge").textContent = `${f.stats.msPerFrame.toFixed(2)} ms`;
}

// ── Tempo (edge lane) ──────────────────────────────────────────────────────
const BEAT_WORDS = ["no beat", "slow", "moderate", "upbeat", "fast"];
let beatIndex = -1;
let lastCountedBeat = 0;

function onTempo(r) {
  const t0 = performance.now();
  const steady = r?.bpm && r.steady;
  lastTempo = steady ? r : null;
  $("tempo-bpm").textContent = r?.bpm ? String(steady ? r.smoothBpm : r.bpm) : "—";
  $("tempo-line").classList.toggle("is-locked", Boolean(steady));
  $("tempo-line").classList.toggle("is-unsure", Boolean(r?.bpm && !steady));
  $("tempo-sub").textContent = !r
    ? tempo
      ? "listening for a beat…"
      : "clap, tap or play music"
    : r.bpm
      ? `${steady ? "steady" : "settling"} · strength ${Math.min(1, r.strength).toFixed(2)} · ${BEAT_WORDS[bpmBucket(r.smoothBpm)]}`
      : "no steady beat";
  $("xc-bpm").textContent = steady ? `${r.smoothBpm} BPM (${BEAT_WORDS[bpmBucket(r.smoothBpm)]})` : "no beat";
  pipeline.set("edge.beat", steady ? `${r.smoothBpm} BPM` : r?.bpm ? `${r.bpm}?` : "no beat");
  const ms = performance.now() - t0;
  $("mm-tempo").textContent = "<1 ms";
  if (ms > 1) $("mm-tempo").textContent = `${ms.toFixed(1)} ms`;
}

/** Pulses the dot and steps the 1-2-3-4 counter on predicted beats, between estimates. */
function beatLoop() {
  if (!tempo) {
    $("beat-dot").classList.remove("on");
    for (const i of $("beat-count").children) i.classList.remove("on");
    beatIndex = -1;
    return;
  }
  const r = lastTempo;
  if (r) {
    const now = performance.now();
    const n = Math.floor((now - r.lastBeatAt) / r.periodMs);
    const since = now - (r.lastBeatAt + n * r.periodMs);
    const on = since < Math.min(120, r.periodMs * 0.3);
    $("beat-dot").classList.toggle("on", on);
    const beatAt = r.lastBeatAt + n * r.periodMs;
    if (beatAt - lastCountedBeat > r.periodMs * 0.5) {
      // a counter, not the bar's real downbeat: it just ticks 1-2-3-4 on each beat
      lastCountedBeat = beatAt;
      beatIndex = (beatIndex + 1) % 4;
      [...$("beat-count").children].forEach((el, i) => el.classList.toggle("on", i === beatIndex));
    }
  } else if (beatIndex !== -1) {
    $("beat-dot").classList.remove("on");
    for (const i of $("beat-count").children) i.classList.remove("on");
    beatIndex = -1;
  }
  requestAnimationFrame(beatLoop);
}

/** The model's beat-speed score (0–4) next to the measured BPM, bucketed the same way. */
function tempoCrossCheck(st) {
  const el = $("xc-tempo-agree");
  if (!st) return;
  const model = Math.round(st.score ?? 0);
  $("xc-beat").textContent = `${BEAT_WORDS[model]} (${(st.score ?? 0).toFixed(1)}/4)`;
  const tr = tempo?.result;
  if (!tr || (tr.bpm && !lastTempo)) {
    el.textContent = "waiting for the beat tracker…"; // first ~4 s, or a beat that hasn't settled
    el.className = "xc-agree";
    return;
  }
  const math = lastTempo ? bpmBucket(lastTempo.smoothBpm) : 0;
  if (!lastTempo && model === 0) {
    el.textContent = "agree: no steady beat";
    el.className = "xc-agree";
    return;
  }
  const diff = Math.abs(math - model);
  el.textContent =
    diff === 0
      ? `agree: both hear ${BEAT_WORDS[math]}`
      : `${diff === 1 ? "close" : "disagree"}: math ${lastTempo ? `${lastTempo.smoothBpm} BPM` : "no beat"}, model ${BEAT_WORDS[model]}`;
  el.className = `xc-agree ${diff === 0 ? "is-agree" : diff === 1 ? "" : "is-disagree"}`;
}

// ── Fast lane rendering ─────────────────────────────────────────────────────
function onFastSend() {
  blink("light-fast");
  pipeline.flow("fast", ["worklet", "ring", "wav", "proxy", "model"]);
}

function onFastResult(res) {
  if (res.promptFeedback && !res.answers) {
    setStatus("Live", `Blocked by safety filter: ${res.promptFeedback.block_reason ?? "unknown"}`);
    return;
  }
  const a = res.answers;
  cards.update(a);
  hud.record(res);
  absorbEvidence(a);

  memory.tick(a, { key: lastKey, inTune: tickVoiced > 5 ? tickInTune / tickVoiced : null, bpm: lastTempo?.smoothBpm ?? null });
  tempoCrossCheck(a?.beat_speed);
  tickVoiced = tickInTune = 0;

  // math vs model cross-check
  const mm = a?.music_mode;
  const modelMode = mm && mm.choice !== "no_melody" ? mm.choice : null;
  $("xc-modelmode").textContent = mm ? `${mm.choice.replace("_", " ")} ${Math.round(mm.confidence * 100)}%` : "--";
  const st = a?.singing_steadiness;
  const stLevels = ["n/a", "wobbly", "okay", "solid", "excellent"];
  $("xc-steady").textContent = st ? `${stLevels[Math.round(st.score ?? 0)]} (${(st.score ?? 0).toFixed(1)}/4)` : "--";
  const dspMode = lastKey && lastKey.confidence > 0.25 ? lastKey.mode : null;
  const agreeEl = $("xc-agree");
  if (dspMode && modelMode) {
    const ok = dspMode === modelMode;
    agreeEl.textContent = ok ? `agree: both hear ${dspMode}` : `disagree: math ${dspMode}, model ${modelMode}`;
    agreeEl.className = ok ? "is-agree" : "is-disagree";
  } else {
    agreeEl.textContent = "waiting for a melody…";
    agreeEl.className = "";
  }

  // pipeline metrics
  const sr = capture?.analyser.context.sampleRate ?? 48000;
  const wavBytes = 44 + Math.round(res.windowSeconds * SAMPLE_RATE) * 2;
  const tokens = res.usage?.total_input_tokens ?? res.usage?.total_tokens;
  pipeline.set("fast.worklet", `${(sr / 1000).toFixed(1)} → 16 kHz`);
  pipeline.set("fast.ring", `${res.windowSeconds.toFixed(1)} s window`);
  pipeline.set("fast.wav", `${kb(wavBytes)} → ${kb(Math.ceil(wavBytes / 3) * 4)}`);
  pipeline.set("fast.proxy", `e2e ${res.roundTripMs} ms (+${Math.max(0, res.roundTripMs - res.latencyMs)})`);
  pipeline.set("fast.model", `${res.latencyMs} ms${tokens ? ` · ${tokens} tok` : ""}`);
  pipeline.set("fast.cards", `#${res.seq} · ${skipped} skipped`);
  pipeline.flow("fast", ["model", "proxy", "cards"]);
  ladder.set("fast", res.latencyMs);
  ladder.set("fastE2E", res.roundTripMs);
  $("mm-fast").textContent = `${res.latencyMs} ms`;
  $("wire-fast").textContent = JSON.stringify(
    { seq: res.seq, latencyMs: res.latencyMs, roundTripMs: res.roundTripMs, usage: res.usage, answers: a },
    null,
    2,
  );

  const mode = a?.vocal_mode?.choice;
  setStatus(
    mode === "singing" ? "Hearing singing" : a?.contains_speech?.noul >= 0.5 ? "Hearing words" : "Listening…",
    `#${res.seq} · ${res.windowSeconds.toFixed(1)}s window · ${activeSource}${skipped ? ` · ${skipped} skipped` : ""}`,
  );
}

// ── Slow lane rendering ─────────────────────────────────────────────────────
function onSlowSend({ provider: prov, reason, wavBytes }) {
  slowSent++;
  lastGateReason = `open: ${reason}`;
  blink("light-slow");
  pipeline.flow("slow", ["seg", "gate", "proxy", "model"]);
  pipeline.set("slow.seg", `${kb(wavBytes)} sent`);
  updateGateMetric();
  pipeline.state("slow.model", "is-busy", true);
  pipeline.set("slow.proxy", `→ ${prov}`);
}

function onSlowSkip(reason) {
  slowSkipped++;
  lastGateReason = `closed: ${reason}`;
  updateGateMetric();
}

function updateGateMetric() {
  pipeline.set("slow.gate", `${slowSent} sent · ${slowSkipped} skipped`);
  $("seg-gate").textContent = `gate ${lastGateReason}`;
}

function onSlowResult(res) {
  pipeline.state("slow.model", "is-busy", false);
  pipeline.flow("slow", ["model", "proxy", "mem"]);
  pipeline.set("slow.model", `${res.latencyMs} ms${res.usage?.totalTokenCount ? ` · ${res.usage.totalTokenCount} tok` : ""}`);
  ladder.set("slow", res.latencyMs);
  $("mm-slow").textContent = `${(res.latencyMs / 1000).toFixed(1)} s`;
  $("wire-slow").textContent = JSON.stringify(res, null, 2);

  const r = res.result;
  if (!r) return;
  const entry = memory.heard(r, res.segmentEndedAt);
  if (!entry.text && !entry.sounds.length && !entry.note) return;

  const feed = $("feed");
  feed.querySelector(".feed-empty")?.remove();
  const li = document.createElement("li");
  li.className = `feed-item kind-${entry.kind}`;
  li.innerHTML = `
    <div class="feed-meta mono">
      <span>${clock(entry.t)}</span>
      <span class="feed-why">gate: ${esc(res.reason)}</span>
      <span class="feed-model ${res.provider === "local" ? "is-local" : ""}">${esc(res.model)} · ${(res.latencyMs / 1000).toFixed(1)}s</span>
    </div>
    ${entry.text ? `<p class="feed-text">${entry.kind === "lyrics" ? "🎵 " : ""}${esc(entry.text)}</p>` : ""}
    ${entry.sounds.length ? `<div class="feed-sounds">${entry.sounds.map((s) => `<span class="chip">${esc(s)}</span>`).join("")}</div>` : ""}
    ${entry.note ? `<p class="feed-note">${esc(entry.note)}</p>` : ""}`;
  feed.prepend(li);
  while (feed.children.length > 60) feed.lastElementChild.remove();
  renderWords();
}

// ── Words & memory ────────────────────────────────────────────────────
function renderWords() {
  const top = memory.topWords();
  $("word-cloud").innerHTML = top.length
    ? top.map(([w, n]) => `<button type="button" class="chip word" data-w="${esc(w)}">${esc(w)} <b>${n}</b></button>`).join("")
    : `<span class="muted">no words yet</span>`;
  countWord();
}

function countWord() {
  const q = $("word-input").value.trim().toLowerCase();
  if (!q) {
    $("word-count").textContent = "--";
    return;
  }
  let n;
  if (q.includes(" ")) {
    const all = memory.digest().heard.map((h) => h.text.toLowerCase()).join(" ");
    n = all.split(q).length - 1;
  } else {
    n = memory.wordCounts().get(q) || 0;
  }
  $("word-count").textContent = `${n}×`;
}

$("word-input").addEventListener("input", countWord);
$("word-form").addEventListener("submit", (e) => e.preventDefault());
$("word-cloud").addEventListener("click", (e) => {
  const w = e.target.closest(".word")?.dataset.w;
  if (!w) return;
  $("word-input").value = w;
  countWord();
});
/** Clears memory only (the Memory panel's button). */
function clearMemory() {
  memory.clear();
  $("recaps").innerHTML = "";
  setRecapStatus("");
  $("feed").innerHTML = `<li class="feed-empty">Words, lyrics and notable sounds will show up here.</li>`;
  refreshMemory();
  renderWords();
}

/**
 * Clears everything on the page (memory, feed, cards, key, pitch trace, counters,
 * raw responses) while leaving a live mic/tab session running. The server holds no
 * session state, so nothing needs restarting.
 */
function resetAll() {
  clearMemory();
  cards.reset();
  hud.reset();
  trace.clear();
  edge?.resetKey();
  tempo?.reset();
  onTempo(null);
  chromaView.update(new Array(12).fill(0), null);
  lastKey = null;
  recentFrames.length = 0;
  tickVoiced = tickInTune = 0;
  skipped = slowSent = slowSkipped = 0;
  lastGateReason = "--";
  evidence = freshEvidence();
  for (const [id, text] of [
    ["key-name", "—"], ["note-name", "—"], ["key-sub", "sing, hum or play something"], ["note-sub", "±0¢ · -- Hz"],
    ["xc-tune", "--"], ["xc-steady", "--"], ["xc-dspmode", "--"], ["xc-modelmode", "--"], ["xc-agree", "waiting…"], ["xc-bpm", "--"], ["xc-beat", "--"], ["xc-tempo-agree", "waiting…"],
    ["wire-fast", "nothing yet"], ["wire-slow", "nothing yet"], ["seg-gate", "gate: --"], ["hud-session", "0:00"],
  ]) $(id).textContent = text;
  $("key-conf").style.width = "0%";
  $("xc-agree").className = "";
  $("xc-tempo-agree").className = "xc-agree";
  $("word-input").value = "";
  countWord();
  updateGateMetric();
  if (state === "live") sessionStart = Date.now();
  toast(state === "live" ? "Cleared. Still listening" : "Cleared");
}

armConfirm($("clear-memory"), clearMemory, { armedText: "Tap again to clear memory" });
armConfirm($("reset-btn"), resetAll, { armedText: "Tap again to reset" });

function refreshMemory() {
  timeline.draw(memory.data.ticks);
  const d = memory.digest();
  renderDigest($("digest"), d);
  pipeline.set("slow.mem", `${d.words} words · ${d.heard.length} entries`);
}

setInterval(() => {
  refreshMemory();
  maybeAutoRecap();
  if (state === "live") {
    const s = Math.floor((Date.now() - sessionStart) / 1000);
    $("hud-session").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
}, 1000);
window.addEventListener("resize", refreshMemory);

// Restore the feed from memory on load.
for (const h of memory.data.heard.slice(-30)) {
  onSlowResultFromMemory(h);
}
function onSlowResultFromMemory(h) {
  const feed = $("feed");
  feed.querySelector(".feed-empty")?.remove();
  const li = document.createElement("li");
  li.className = `feed-item kind-${h.kind} is-past`;
  li.innerHTML = `
    <div class="feed-meta mono"><span>${clock(h.t)}</span><span class="feed-why">from memory</span></div>
    ${h.text ? `<p class="feed-text">${h.kind === "lyrics" ? "🎵 " : ""}${esc(h.text)}</p>` : ""}
    ${h.sounds.length ? `<div class="feed-sounds">${h.sounds.map((s) => `<span class="chip">${esc(s)}</span>`).join("")}</div>` : ""}
    ${h.note ? `<p class="feed-note">${esc(h.note)}</p>` : ""}`;
  feed.prepend(li);
}
renderWords();
refreshMemory();

// ── "What happened?" recaps ─────────────────────────────────────────────────
// Text-only summaries of the memory log, by Gemini (cloud) or Ollama (local), or both on the same input.
const RECAP_KEY = "audio-xray:lab-recap-provider";
const AUTO_RECAP_KEY = "audio-xray:lab-auto-recap";
const AUTO_RECAP_MS = 10 * 60 * 1000;
let recapProviders = [];
let recapBusy = false;
let lastRecapAt = 0;

const hm = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const secs = (ms) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
const RECAP_NAMES = { gemini: "Gemini", ollama: "Ollama" };
const recapIcon = (where) => (where === "local" ? "🏠" : "☁️");
const UNAVAILABLE = { not_configured: "not set up", unreachable: "not running", model_not_pulled: "model not pulled" };
const RECAP_ERRORS = {
  ollama_unreachable: "Ollama isn't running. Start it with `ollama serve` (or open the Ollama app).",
  ollama_model_not_pulled: "Ollama is running but the model isn't downloaded. Run `ollama pull` for it.",
  ollama_not_configured: "Ollama isn't set up: add OLLAMA_URL to .env.",
  empty_summary: "The model answered, but without a recap.",
  ollama_bad_json: "Ollama's answer was cut off or wasn't valid JSON. Try again.",
  gemini_bad_json: "Gemini's answer wasn't valid JSON. Try again.",
  rate_limited: "Rate limited. Try again in a minute.",
};

function renderRecapOptions() {
  const ok = recapProviders.filter((p) => p.available);
  const opts = recapProviders.map(
    (p) =>
      `<option value="${p.id}"${p.available ? "" : " disabled"}>${recapIcon(p.where)} ${esc(p.model)}${
        p.available ? "" : ` (${UNAVAILABLE[p.reason] ?? p.reason})`
      }</option>`,
  );
  if (ok.length >= 2) opts.push(`<option value="both">⚖️ both, side by side</option>`);
  const keep = optRecap.value;
  optRecap.innerHTML = opts.join("") || `<option value="">nothing configured</option>`;
  const usable = (v) => [...optRecap.options].some((o) => o.value === v && !o.disabled);
  const saved = localStorage.getItem(RECAP_KEY);
  optRecap.value = usable(keep) ? keep : usable(saved) ? saved : ok.length >= 2 ? "both" : (ok[0]?.id ?? "");
  $("recap-btn").disabled = recapBusy || !optRecap.value;

  const ollama = recapProviders.find((p) => p.id === "ollama");
  $("mm-recap-local").innerHTML = !ollama
    ? "<b>Ollama</b> via OLLAMA_URL"
    : ollama.available
      ? `<b>Ollama</b> · ${esc(ollama.model)} ✓`
      : `<b>Ollama</b> · ${esc(ollama.model)} (${UNAVAILABLE[ollama.reason] ?? ollama.reason})`;
  if ($("mm-recap-model").textContent === "--" && recapProviders.length) {
    $("mm-recap-model").textContent = recapProviders.map((p) => p.model).join(" / ");
    $("mm-recap-where").textContent = recapProviders.map((p) => p.where).join(" / ");
  }
}

async function refreshRecapProviders() {
  try {
    recapProviders = (await getHealth()).summaryProviders ?? [];
    renderRecapOptions();
  } catch {}
}

function setRecapStatus(text, isError = false) {
  const el = $("recap-status");
  el.textContent = text;
  el.classList.toggle("is-error", isError);
}

/** Both answers on one time axis, growing live while one is still writing. */
function recapRaceHtml(results, elapsed) {
  const scale = Math.max(1, elapsed, ...results.map((r) => r.ms ?? 0));
  const rows = results
    .map((r) => {
      const ms = r.pending ? elapsed : r.ms;
      return `<div class="race-row race-${r.provider}${r.pending ? " is-live" : ""}">
        <span class="mono">${recapIcon(r.where)} ${RECAP_NAMES[r.provider] ?? r.provider} · ${r.where}</span>
        <div class="race-track"><i style="width:${((ms / scale) * 100).toFixed(1)}%"></i></div>
        <span class="race-val mono">${r.error ? "failed" : `${secs(ms)}${r.pending ? "…" : ""}`}</span></div>`;
    })
    .join("");
  let caption = "Same text, sent to both at once.";
  const done = results.filter((r) => !r.pending && !r.error);
  if (done.length === 2) {
    const [fast, slow] = [...done].sort((a, b) => a.ms - b.ms);
    const t = slow.timing ?? {};
    const load =
      t.loadMs > 500
        ? `, ${secs(t.loadMs)} of it loading the model into memory`
        : t.promptMs > 3000
          ? `, ${secs(t.promptMs)} of it reading the log: the first call after loading is slow`
          : "";
    caption = `${RECAP_NAMES[fast.provider]} finished in <b>${secs(fast.ms)}</b>, ${RECAP_NAMES[slow.provider]} in <b>${secs(slow.ms)}</b> (${(
      slow.ms / fast.ms
    ).toFixed(1)}× longer${load}).`;
  }
  return `${rows}<p class="race-caption">${caption}</p>`;
}

function recapCardHtml(r) {
  const head = `<div class="feed-meta mono"><span>${recapIcon(r.where)} ${esc(r.model)} · ${r.where}</span>${
    r.latencyMs ? `<span>${secs(r.latencyMs)}</span>` : ""
  }${r.tokens?.input ? `<span>${r.tokens.input} → ${r.tokens.output} tok</span>` : ""}</div>`;
  const cls = `recap-card${r.where === "local" ? " is-local" : ""}`;
  if (r.pending) return `<div class="${cls}">${head}<p class="recap-pending">✍️ ${RECAP_NAMES[r.provider]} is writing…</p></div>`;
  if (r.error) return `<div class="${cls}">${head}<p class="recap-error">${esc(RECAP_ERRORS[r.error] ?? r.error)}</p></div>`;
  const s = r.result;
  const moments = s.moments?.length
    ? `<ul class="recap-moments">${s.moments.map((m) => `<li><b>${esc(m.time)}</b>${esc(m.what)}</li>`).join("")}</ul>`
    : "";
  return `<div class="${cls}">${head}<h3 class="recap-head">${esc(s.headline)}</h3><p class="recap-text">${esc(s.recap)}</p>${moments}</div>`;
}

function recapRunHtml(run, elapsed = 0) {
  const why = run.trigger === "auto" ? "auto, every 10 min" : "you asked";
  return `
    <div class="feed-meta mono">
      <span>${clock(run.t)}</span><span class="feed-why">${why}</span><span>covers ${hm(run.from)}–${hm(run.t)}</span>
      <span class="feed-model is-local">${kb(run.input.length)} of text in · no audio</span>
    </div>
    ${run.results.length > 1 ? `<div class="race">${recapRaceHtml(run.results, elapsed)}</div>` : ""}
    <div class="recap-cols">${run.results.map(recapCardHtml).join("")}</div>
    <details class="recap-input"><summary class="mono">The exact text ${run.results.length > 1 ? "both models" : "the model"} got</summary><pre class="mono">${esc(run.input)}</pre></details>`;
}

function showRecapRun(run, past = false) {
  const li = document.createElement("li");
  li.className = `recap-run${past ? " is-past" : ""}`;
  li.innerHTML = recapRunHtml(run);
  $("recaps").prepend(li);
  while ($("recaps").children.length > 6) $("recaps").lastElementChild.remove();
  return li;
}

async function runRecap(trigger = "manual") {
  if (recapBusy || !optRecap.value) return;
  const input = buildRecapInput(memory.data);
  if (!input || (input.seconds < 20 && !input.entries)) {
    if (trigger === "manual") setRecapStatus("Not enough in memory yet. Listen for a bit first.", true);
    return;
  }
  const ids = optRecap.value === "both" ? recapProviders.filter((p) => p.available).map((p) => p.id) : [optRecap.value];
  recapBusy = true;
  lastRecapAt = Date.now();
  $("recap-btn").disabled = true;
  $("wire-recap").textContent = input.text;
  setRecapStatus(`sent ${kb(input.text.length)} of text${ids.length > 1 ? " to both" : ""}…`);

  const run = {
    t: Date.now(),
    trigger,
    from: input.from,
    input: input.text,
    results: ids.map((id) => {
      const p = recapProviders.find((x) => x.id === id);
      return { provider: id, model: p?.model ?? id, where: p?.where ?? "cloud", pending: true };
    }),
  };
  const li = showRecapRun(run);
  const t0 = performance.now();
  const timer = setInterval(() => {
    const race = li.querySelector(".race");
    if (race) race.innerHTML = recapRaceHtml(run.results, performance.now() - t0);
  }, 100);

  await Promise.all(
    ids.map(async (id, i) => {
      try {
        const res = await summarize(input.text, id);
        run.results[i] = { ...run.results[i], ...res, pending: false, ms: Math.round(performance.now() - t0) };
        ladder.set(`recap-${id}`, res.latencyMs);
      } catch (err) {
        console.error(err);
        run.results[i] = { ...run.results[i], pending: false, error: err.code || err.message, ms: Math.round(performance.now() - t0) };
        if (id === "ollama") refreshRecapProviders();
      }
      const wasOpen = li.querySelector(".recap-input")?.open;
      li.innerHTML = recapRunHtml(run, performance.now() - t0);
      if (wasOpen) li.querySelector(".recap-input").open = true;
    }),
  );
  clearInterval(timer);

  const ok = run.results.filter((r) => r.result);
  $("mm-recap-model").textContent = run.results.map((r) => r.model).join(" / ");
  $("mm-recap-where").textContent = run.results.map((r) => r.where).join(" / ");
  $("mm-recap").textContent = run.results.map((r) => (r.latencyMs ? secs(r.latencyMs) : "failed")).join(" / ");
  $("wire-recap").textContent = `${input.text}\n\n── answers ──\n${JSON.stringify(run.results, null, 2)}`;
  if (ok.length) {
    memory.recap(run);
    const feed = $("feed");
    feed.querySelector(".feed-empty")?.remove();
    const item = document.createElement("li");
    item.className = "feed-item kind-recap";
    item.innerHTML = `<div class="feed-meta mono"><span>${clock(run.t)}</span><span class="feed-why">recap</span>
      <span class="feed-model ${ok[0].where === "local" ? "is-local" : ""}">${esc(ok[0].model)}</span></div>
      <p class="feed-text">📝 <a href="#memory">${esc(ok[0].result.headline)}</a></p>`;
    feed.prepend(item);
    setRecapStatus(`done in ${secs(Math.max(...run.results.map((r) => r.ms)))}`);
  } else {
    setRecapStatus("no recap this time", true);
  }
  recapBusy = false;
  $("recap-btn").disabled = !optRecap.value;
}

/** Ear mode: a recap every 10 minutes while live, if anything new was heard since the last one. */
function maybeAutoRecap() {
  if (state !== "live" || !optEar.checked || !optAutoRecap.checked || recapBusy || !optRecap.value) return;
  const since = Math.max(lastRecapAt, sessionStart);
  if (Date.now() - since < AUTO_RECAP_MS) return;
  const fresh = memory.data.ticks.filter((t) => t.t > since && t.src && t.src !== "quiet_room").length;
  if (fresh < 30) {
    lastRecapAt = Date.now(); // mostly quiet: wait another 10 min
    return;
  }
  runRecap("auto");
}

$("recap-btn").addEventListener("click", () => runRecap("manual"));
optRecap.addEventListener("change", () => localStorage.setItem(RECAP_KEY, optRecap.value));
optRecap.addEventListener("focus", refreshRecapProviders);
optAutoRecap.checked = localStorage.getItem(AUTO_RECAP_KEY) === "1";
optAutoRecap.addEventListener("change", () => localStorage.setItem(AUTO_RECAP_KEY, optAutoRecap.checked ? "1" : "0"));
for (const run of (memory.data.recaps ?? []).slice(-6)) showRecapRun(run, true);

// ── Start / stop ────────────────────────────────────────────────────────────
async function start(source) {
  setState("starting", source);
  setStatus(source === "tab" ? "Pick a tab to share…" : "Requesting mic…");
  const open = () =>
    startCapture({
      source,
      onSamples: (s) => {
        if (tempo?.push(s)) onTempo(tempo.result);
        listen?.push(s);
        if (listen) {
          $("seg-fill").style.width = `${(listen.fill * 100).toFixed(1)}%`;
          if (listen.fill > 0) pipeline.set("slow.seg", `${Math.round(listen.fill * SEGMENT_SECONDS * 10) / 10} / ${SEGMENT_SECONDS} s`);
        }
      },
      onLevel: (rms) => {
        scope.setLevel(rms);
        if (rms >= 0.015) evidence.loud = true;
        if (!fast) return;
        const before = fast.seq;
        fast.poll(rms);
        if (fast.seq !== before) onFastSend();
      },
      onEnded: () => stop(source === "tab" ? "Tab sharing ended" : "Mic disconnected"),
    });
  try {
    // getDisplayMedia must run while the click's user activation is still valid.
    if (!accessRequired || accessCode.get()) {
      capture = await open();
      await ensureAccess();
    } else {
      await ensureAccess();
      capture = await open();
    }
  } catch (err) {
    console.error(err);
    await capture?.stop();
    capture = null;
    setState("idle");
    const denied = err?.name === "NotAllowedError";
    setStatus(
      source === "tab" ? (denied ? "Sharing cancelled" : "Couldn't capture tab") : "Mic unavailable",
      err?.code === "no_audio" ? err.message : denied ? "Allow access and try again" : String(err?.message || err),
    );
    return;
  }

  scope.attach(capture.analyser);
  cards.reset();
  hud.reset();
  trace.clear();
  skipped = slowSent = slowSkipped = 0;
  evidence = freshEvidence();
  sessionStart = Date.now();

  edge = createEdgeDsp(capture.analyser, { onFrame: onEdgeFrame });
  tempo = createTempo({ sampleRate: SAMPLE_RATE });
  lastTempo = null;
  requestAnimationFrame(beatLoop);

  fast = new LiveLoop({
    ring: capture.ring,
    mode: "lab",
    autoStop: source === "mic" && !optEar.checked,
    onResult: onFastResult,
    onSkip: () => skipped++,
    onError: (err) => {
      console.error(err);
      if (err.status === 401) {
        accessCode.clear();
        stop("Access code rejected");
      } else if (err.status === 429) toast("Rate limited, slowing down");
      else toast(`Decisions error: ${err.code || err.message}`);
    },
    onAutoStop: (reason) => stop(reason === "silence" ? "Stopped after 3s of silence" : "No sound detected"),
  });
  fast.start();

  listen = new ListenLoop({
    gate,
    getContext: () => memory.contextTail(),
    getProvider: provider,
    onSend: onSlowSend,
    onSkip: onSlowSkip,
    onResult: onSlowResult,
    onError: (err) => {
      pipeline.state("slow.model", "is-busy", false);
      console.error(err);
      toast(`Slow lane: ${err.code || err.message}`);
    },
  });

  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {}

  setState("live", source);
  setStatus("Listening…", source === "tab" ? "Analyzing shared tab audio" : "Talk, sing, or play some music");
}

async function stop(message = "Stopped", sub = "Tap Mic or Tab to listen again") {
  if (state !== "live" && state !== "starting") return;
  setState("stopping");
  fast?.stop();
  fast = null;
  listen?.stop(); // sends a final partial segment if it's long enough
  listen = null;
  edge?.stop();
  edge = null;
  tempo = null;
  onTempo(null);
  scope.detach();
  await capture?.stop();
  capture = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  $("seg-fill").style.width = "0%";
  setState("idle");
  setStatus(message, sub);
}

for (const btn of buttons) {
  btn.addEventListener("click", () => {
    const source = btn.dataset.source;
    if (state === "idle") start(source);
    else if (state === "live" && activeSource === source) stop();
  });
}

optEar.addEventListener("change", () => {
  if (fast) fast.autoStop = activeSource === "mic" && !optEar.checked;
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && state === "live" && activeSource === "mic") stop("Paused while in background");
});

// ── Boot ────────────────────────────────────────────────────────────────────
setState("idle");
getHealth()
  .then((h) => {
    health = h;
    accessRequired = h.accessCodeRequired;
    $("fast-tag").textContent = `FAST · ${h.model} · 10 questions · 1 call/s`;
    $("mm-fast-model").textContent = h.model;
    pipeline.engine("fast.model", h.model);
    const providers = h.listenProviders ?? [];
    optProvider.innerHTML = providers.length
      ? providers.map((p) => `<option value="${p.id}">${p.where === "local" ? "🏠 " : "☁️ "}${esc(p.model)}</option>`).join("")
      : `<option value="">off (none configured)</option>`;
    const saved = localStorage.getItem(PROVIDER_KEY);
    optProvider.value = providers.some((p) => p.id === saved) ? saved : (h.defaultListenProvider ?? providers[0]?.id ?? "");
    renderProvider();
    recapProviders = h.summaryProviders ?? [];
    renderRecapOptions();
  })
  .catch(() => toast("Can't reach the API server"));

fetch("/api/lab/questions")
  .then((r) => r.json())
  .then((q) => ($("wire-questions").textContent = JSON.stringify(q, null, 2)))
  .catch(() => ($("wire-questions").textContent = "unavailable"));
