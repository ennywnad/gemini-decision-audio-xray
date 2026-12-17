// Bird Ear: one capture, three lanes.
//   edge → src/birds/spectrogram.js  (FFT spectrogram + chirp detector, in browser)
//   fast → src/live-loop.js          (Decisions API, 6 bird questions, 1 Hz)
//   slow → src/lab/listen-loop.js    (species ID via /api/bird-id, only when the fast lane hears a bird)

import { getHealth, checkAccessCode, accessCode, identifyBird } from "./api.js";
import { startCapture, canShareTab } from "./audio/mic.js";
import { LiveLoop } from "./live-loop.js";
import { mountCards } from "./ui/cards.js";
import { mountHud } from "./ui/hud.js";
import { mountScope } from "./ui/scope.js";
import { requireAccessCode } from "./ui/access-gate.js";
import { armConfirm } from "./ui/confirm-button.js";
import { BIRD_INSIGHTS, BIRD_CATEGORIES, FAMILY_LABELS } from "./birds/bird-insights.js";
import { createSpectrogram } from "./birds/spectrogram.js";
import { ListenLoop, SEGMENT_SECONDS } from "./lab/listen-loop.js";
import { mountPipeline, mountLadder } from "./lab/pipeline.js";

const $ = (id) => document.getElementById(id);
const micBtn = $("mic-btn");
const tabBtn = $("tab-btn");
const buttons = [micBtn, tabBtn];
const toastEl = $("toast");

const BIRD_LANES = [
  {
    id: "edge",
    title: "Edge lane",
    cadence: "60×/s · in browser · no network",
    nodes: [
      { id: "src", name: "Mic / Tab", engine: "getUserMedia", desc: "Raw audio at the device rate." },
      { id: "fft", name: "AnalyserNode", engine: "1024-pt FFT", desc: "~21 ms frames: fast enough to see individual chirps." },
      { id: "spec", name: "Spectrogram", engine: "canvas", desc: "One column per frame, 0–11 kHz." },
      { id: "chirp", name: "Chirp detector", engine: "peak prominence · DSP", desc: "Loud, narrow peak at 1.5–10 kHz → chirp frame." },
    ],
  },
  {
    id: "fast",
    title: "Fast lane",
    cadence: "1×/s · 3 s sliding window · ≤2 in flight",
    nodes: [
      { id: "worklet", name: "AudioWorklet", engine: "→ 16 kHz mono", desc: "Downsample off the main thread." },
      { id: "wav", name: "Ring → WAV", engine: "3 s · base64", desc: "Latest 3 s, encoded for JSON." },
      { id: "proxy", name: "/api/birds", engine: "Express proxy", desc: "Holds the key, rate-limits, times upstream." },
      { id: "model", name: "Decisions API", engine: "gemini-decision-1", desc: "6 bird questions, 1 call, calibrated probabilities.", model: true },
      { id: "cards", name: "Cards + gate", engine: "browser", desc: "Max bird probability per segment feeds the gate." },
    ],
  },
  {
    id: "slow",
    title: "Slow lane",
    cadence: `every ${SEGMENT_SECONDS} s · only if bird ≥ threshold`,
    nodes: [
      { id: "seg", name: "Segment buffer", engine: `Int16 · ${SEGMENT_SECONDS} s`, desc: "Non-overlapping chunks, kept for replay." },
      { id: "gate", name: "Cascade gate", engine: "bird ≥ threshold", desc: "Also passes the family as a hint." },
      { id: "proxy", name: "/api/bird-id", engine: "Express proxy", desc: "Adds place + month to the prompt." },
      { id: "model", name: "Species ID", engine: "gemini-flash-latest", desc: "Species, alternatives, sound description, tip, as JSON.", model: true },
      { id: "life", name: "Life list", engine: "localStorage", desc: "Counts, first and last heard." },
    ],
  },
];

const cards = mountCards($("cards"), { insights: BIRD_INSIGHTS, categories: BIRD_CATEGORIES });
const hud = mountHud($("hud"));
const scope = mountScope({ canvas: $("scope-wave"), levelTarget: document.body });
const pipeline = mountPipeline($("pipeline"), BIRD_LANES);
const ladder = mountLadder($("ladder"), [
  { id: "edge", label: "Spectrogram (per frame)", cls: "lane-edge" },
  { id: "fast", label: "Decisions API (upstream)", cls: "lane-fast" },
  { id: "fastE2E", label: "Fast lane end-to-end", cls: "lane-fast" },
  { id: "slow", label: "Species ID (upstream)", cls: "lane-slow" },
]);

if (canShareTab()) tabBtn.hidden = false;

// ── Persistent state: life list + recent hearings (no audio) ───────────────
const LIFE_KEY = "audio-xray:bird-life:v1";
const REGION_KEY = "audio-xray:bird-region";
const THRESH_KEY = "audio-xray:bird-threshold";
const loadLife = () => {
  try {
    return { species: {}, hearings: [], ...JSON.parse(localStorage.getItem(LIFE_KEY) || "{}") };
  } catch {
    return { species: {}, hearings: [] };
  }
};
let life = loadLife();
const saveLife = () => localStorage.setItem(LIFE_KEY, JSON.stringify(life));
const clips = new Map(); // seq → blob URL (this session only)

// ── Session state ───────────────────────────────────────────────────────────
let state = "idle";
let activeSource = null;
let capture = null;
let fast = null;
let spec = null;
let listen = null;
let wakeLock = null;
let accessRequired = false;
let sessionStart = 0;
let skipped = 0;
let sent = 0;
let gated = 0;
let lastChirpScore = 0;
let lastModelBird = null;
const freshEvidence = () => ({ bird: 0, family: {}, loud: false });
let evidence = freshEvidence();

// ── Helpers ─────────────────────────────────────────────────────────────────
function setState(next, source = activeSource) {
  state = next;
  activeSource = next === "idle" ? null : source;
  document.body.dataset.state = next;
  for (const btn of buttons) {
    const mine = btn.dataset.source === activeSource;
    btn.setAttribute("aria-pressed", String(next === "live" && mine));
    btn.classList.toggle("is-active", mine && next !== "idle");
    btn.disabled = next === "starting" || next === "stopping" || (next === "live" && !mine);
  }
  $("force-btn").disabled = next !== "live";
}
const setStatus = (main, sub) => {
  $("status").textContent = main;
  if (sub != null) $("substatus").textContent = sub;
};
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
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const day = (t) => new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
const kb = (n) => `${(n / 1024).toFixed(0)} KB`;
const threshold = () => Number($("opt-threshold").value);
const wiki = (q) => `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`;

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

// ── Options ─────────────────────────────────────────────────────────────────
$("opt-region").value = localStorage.getItem(REGION_KEY) || "";
$("opt-region").addEventListener("change", (e) => localStorage.setItem(REGION_KEY, e.target.value.trim()));
$("opt-threshold").value = localStorage.getItem(THRESH_KEY) || "0.5";
const showThreshold = () => ($("opt-threshold-val").textContent = threshold().toFixed(2));
showThreshold();
$("opt-threshold").addEventListener("input", () => {
  showThreshold();
  localStorage.setItem(THRESH_KEY, String(threshold()));
});
$("force-btn").addEventListener("click", () => {
  if (!listen?.sendNow("manual")) toast("Need at least 1 s of audio (or wait for the current ID)");
});

// ── Gate ────────────────────────────────────────────────────────────────────
function topFamily(ev) {
  const [k] = Object.entries(ev.family).sort((a, b) => b[1] - a[1])[0] ?? [];
  return k && k !== "no_bird" ? k : null;
}
function gate() {
  const ev = evidence;
  evidence = freshEvidence();
  gate.lastHint = topFamily(ev);
  if (!ev.loud) return { send: false, reason: "silence" };
  if (ev.bird >= threshold()) return { send: true, reason: `bird ${ev.bird.toFixed(2)}` };
  return { send: false, reason: `bird ${ev.bird.toFixed(2)} < ${threshold().toFixed(2)}` };
}

// ── Edge lane ───────────────────────────────────────────────────────────────
let edgeUiAt = 0;
function onSpecFrame(f) {
  lastChirpScore = f.chirpScore;
  if (f.chirp) blink("light-edge");
  const now = performance.now();
  if (now - edgeUiAt < 200) return;
  edgeUiAt = now;
  $("xc-chirp").textContent = `${Math.round(f.chirpScore * 100)}%`;
  $("xc-peak").textContent = f.peakHz ? `${(f.peakHz / 1000).toFixed(2)} kHz` : "--";
  pipeline.set("edge.src", `${(f.sampleRate / 1000).toFixed(1)} kHz · ${activeSource}`);
  pipeline.set("edge.fft", `${f.binHz.toFixed(0)} Hz/bin`);
  pipeline.set("edge.spec", `${f.msPerFrame.toFixed(2)} ms/frame`);
  pipeline.set("edge.chirp", f.peakHz ? `peak ${(f.peakHz / 1000).toFixed(1)} kHz` : `${Math.round(f.chirpScore * 100)}% chirpy`);
  pipeline.flow("edge", ["src", "fft", "spec", "chirp"], 25);
  ladder.set("edge", f.msPerFrame);
  $("mm-edge").textContent = `${f.msPerFrame.toFixed(2)} ms`;
  renderAgreement();
}

function renderAgreement() {
  const el = $("xc-agree");
  if (lastModelBird == null) return;
  const dsp = lastChirpScore >= 0.15;
  const model = lastModelBird >= 0.5;
  if (!dsp && !model) {
    el.textContent = "both: no bird";
    el.className = "is-agree";
  } else if (dsp && model) {
    el.textContent = "both hear a bird";
    el.className = "is-agree";
  } else {
    el.textContent = dsp ? "chirps, but model says not a bird (whistle? squeak?)" : "model hears a bird the chirp detector missed";
    el.className = "is-disagree";
  }
}

// ── Fast lane ───────────────────────────────────────────────────────────────
function onFastResult(res) {
  const a = res.answers;
  if (!a) return;
  cards.update(a);
  hud.record(res);
  const bird = a.bird_present?.noul ?? 0;
  lastModelBird = bird;
  evidence.bird = Math.max(evidence.bird, bird);
  for (const [k, p] of Object.entries(a.bird_family?.probabilities ?? {})) evidence.family[k] = (evidence.family[k] || 0) + p * bird;

  $("xc-model").textContent = `${Math.round(bird * 100)}%`;
  $("xc-gate").textContent = bird >= threshold() ? "will open" : "closed";
  renderAgreement();

  const tokens = res.usage?.total_input_tokens ?? res.usage?.total_tokens;
  pipeline.set("fast.worklet", `${((capture?.analyser.context.sampleRate ?? 48000) / 1000).toFixed(1)} → 16 kHz`);
  pipeline.set("fast.wav", `${res.windowSeconds.toFixed(1)} s · ${kb(44 + res.windowSeconds * 32000)}`);
  pipeline.set("fast.proxy", `e2e ${res.roundTripMs} ms (+${Math.max(0, res.roundTripMs - res.latencyMs)})`);
  pipeline.set("fast.model", `${res.latencyMs} ms${tokens ? ` · ${tokens} tok` : ""}`);
  pipeline.set("fast.cards", `bird ${bird.toFixed(2)} · #${res.seq}`);
  pipeline.flow("fast", ["model", "proxy", "cards"]);
  ladder.set("fast", res.latencyMs);
  ladder.set("fastE2E", res.roundTripMs);
  $("mm-fast").textContent = `${res.latencyMs} ms`;
  $("wire-fast").textContent = JSON.stringify({ seq: res.seq, latencyMs: res.latencyMs, usage: res.usage, answers: a }, null, 2);

  const fam = a.bird_family?.choice;
  setStatus(
    bird >= 0.5 ? `Bird! ${FAMILY_LABELS[fam] && fam !== "no_bird" ? FAMILY_LABELS[fam].toLowerCase() : ""}` : "Listening for birds…",
    `#${res.seq} · ${activeSource}${skipped ? ` · ${skipped} skipped` : ""}`,
  );
}

// ── Slow lane ───────────────────────────────────────────────────────────────
function onSlowSend({ seq, reason, wav }) {
  sent++;
  blink("light-slow");
  clips.set(seq, URL.createObjectURL(new Blob([wav], { type: "audio/wav" })));
  pipeline.flow("slow", ["seg", "gate", "proxy", "model"]);
  pipeline.state("slow.model", "is-busy", true);
  pipeline.set("slow.gate", `${sent} sent · ${gated} gated`);
  $("seg-gate").textContent = `gate open: ${reason}`;
  const list = $("hearings");
  list.querySelector(".feed-empty")?.remove();
  const li = document.createElement("li");
  li.className = "feed-item hearing is-pending";
  li.dataset.seq = seq;
  li.innerHTML = `<div class="feed-meta mono"><span>${clock(Date.now())}</span><span class="feed-why">gate: ${esc(reason)}${gate.lastHint ? ` · ${esc(FAMILY_LABELS[gate.lastHint])}` : ""}</span></div>
    <p class="hearing-pending">🔎 Identifying…</p>`;
  list.prepend(li);
}

function onSlowSkip(reason) {
  gated++;
  pipeline.set("slow.gate", `${sent} sent · ${gated} gated`);
  $("seg-gate").textContent = `gate closed: ${reason}`;
}

function onSlowResult(res) {
  pipeline.state("slow.model", "is-busy", false);
  pipeline.flow("slow", ["model", "proxy", "life"]);
  pipeline.set("slow.model", `${(res.latencyMs / 1000).toFixed(1)} s${res.usage?.totalTokenCount ? ` · ${res.usage.totalTokenCount} tok` : ""}`);
  ladder.set("slow", res.latencyMs);
  $("mm-slow").textContent = `${(res.latencyMs / 1000).toFixed(1)} s`;
  $("wire-slow").textContent = JSON.stringify(res, null, 2);

  const r = res.result ?? {};
  const hearing = {
    t: res.segmentEndedAt ?? Date.now(),
    seq: res.seq,
    reason: res.reason,
    heard: Boolean(r.bird_heard && r.species),
    species: r.species,
    sci: r.scientific_name,
    conf: r.confidence,
    alts: r.alternatives ?? [],
    desc: r.sound_description,
    tip: r.tip,
    ms: res.latencyMs,
    // Forced past the gate: the classifier never agreed there was a bird, so don't trust it for the life list.
    forced: res.reason === "manual" && !(lastModelBird >= threshold()),
  };
  life.hearings.push(hearing);
  if (life.hearings.length > 60) life.hearings.splice(0, life.hearings.length - 60);
  if (hearing.heard && !hearing.forced && hearing.conf !== "none" && hearing.conf !== "low") {
    const s = (life.species[hearing.species] ??= { sci: hearing.sci, count: 0, first: hearing.t, last: hearing.t, best: hearing.conf });
    s.count++;
    s.last = hearing.t;
    if (hearing.conf === "high") s.best = "high";
    if (s.count === 1) toast(`🐦 New on your life list: ${hearing.species}`);
  }
  saveLife();
  pipeline.set("slow.life", `${Object.keys(life.species).length} species`);

  const li = document.querySelector(`.hearing[data-seq="${res.seq}"]`) ?? document.createElement("li");
  fillHearing(li, hearing);
  if (!li.isConnected) $("hearings").prepend(li);
  renderLife();
}

function fillHearing(li, h) {
  li.className = `feed-item hearing ${h.heard ? `conf-${h.conf}` : "is-none"}${h.forced ? " is-forced" : ""}`;
  const clip = clips.get(h.seq);
  li.innerHTML = `
    <div class="feed-meta mono">
      <span>${clock(h.t)}</span>
      <span class="feed-why">gate: ${esc(h.reason)}</span>
      ${h.ms ? `<span class="feed-model">species ID · ${(h.ms / 1000).toFixed(1)}s</span>` : ""}
    </div>
    ${
      h.heard
        ? `<div class="hearing-main">
             <div>
               <p class="hearing-species"><a href="${wiki(h.sci || h.species)}" target="_blank" rel="noopener">${esc(h.species)}</a></p>
               <p class="hearing-sci">${esc(h.sci)}</p>
             </div>
             <span class="conf-pill mono">${esc(h.conf)}</span>
           </div>
           ${h.desc ? `<p class="feed-note">“${esc(h.desc)}”</p>` : ""}
           ${h.alts.length ? `<div class="feed-sounds"><span class="mini mono">or maybe</span>${h.alts.map((x) => `<span class="chip">${esc(x)}</span>`).join("")}</div>` : ""}
           ${h.tip ? `<p class="hearing-tip">💡 ${esc(h.tip)}</p>` : ""}
           ${h.forced ? `<p class="hearing-forced mono">⚠ forced past the gate: the classifier didn't hear a bird, so this isn't added to the life list</p>` : ""}`
        : `<p class="hearing-none">No bird confirmed. The species model didn't hear a real bird in this segment.</p>`
    }
    ${clip ? `<button type="button" class="ghost-btn mono replay" data-clip="${clip}">▶ replay ${SEGMENT_SECONDS}s</button>` : ""}`;
}

$("hearings").addEventListener("click", (e) => {
  const btn = e.target.closest(".replay");
  if (!btn) return;
  new Audio(btn.dataset.clip).play().catch(() => toast("Couldn't play the clip"));
});

function renderLife() {
  const entries = Object.entries(life.species).sort((a, b) => b[1].last - a[1].last);
  const confirmed = life.hearings.filter((h) => h.heard).length;
  $("life-stats").innerHTML = `
    <div><b>${entries.length}</b><span>species</span></div>
    <div><b>${confirmed}</b><span>hearings</span></div>
    <div><b>${sent || "--"}</b><span>sent this session</span></div>
    <div><b>${sent + gated ? `${Math.round((gated / (sent + gated)) * 100)}%` : "--"}</b><span>segments gated</span></div>`;
  $("life-list").innerHTML = entries.length
    ? entries
        .map(
          ([name, s]) => `<li>
            <span><a href="${wiki(s.sci || name)}" target="_blank" rel="noopener"><b>${esc(name)}</b></a> <i>${esc(s.sci)}</i></span>
            <span class="mono">×${s.count} · ${s.first === s.last ? day(s.first) : `${day(s.first)} – ${day(s.last)}`}</span>
          </li>`,
        )
        .join("")
    : `<li class="muted">No species yet. Medium or high confidence IDs that passed the gate are added automatically.</li>`;
}

function renderPastHearings() {
  const list = $("hearings");
  const past = life.hearings.slice(-15);
  if (!past.length) return;
  list.innerHTML = "";
  for (const h of past) {
    const li = document.createElement("li");
    fillHearing(li, h);
    li.classList.add("is-past");
    list.prepend(li);
  }
}

// ── Reset (keeps the mic running) ───────────────────────────────────────────
function resetAll() {
  life = { species: {}, hearings: [] };
  saveLife();
  for (const url of clips.values()) URL.revokeObjectURL(url);
  clips.clear();
  $("hearings").innerHTML = `<li class="feed-empty">When the fast lane hears a bird, the last 6 s go to species ID and land here, with a replay button.</li>`;
  cards.reset();
  hud.reset();
  spec?.clear();
  listen?.clearBuffer();
  evidence = freshEvidence();
  skipped = sent = gated = 0;
  lastModelBird = null;
  for (const [id, text] of [
    ["xc-chirp", "--"], ["xc-model", "--"], ["xc-peak", "--"], ["xc-gate", "--"], ["xc-agree", "waiting…"],
    ["wire-fast", "nothing yet"], ["wire-slow", "nothing yet"], ["seg-gate", "gate: --"], ["hud-session", "0:00"],
  ]) $(id).textContent = text;
  $("xc-agree").className = "";
  pipeline.set("slow.gate", "0 sent · 0 gated");
  pipeline.set("slow.life", "0 species");
  if (state === "live") sessionStart = Date.now();
  renderLife();
  toast(state === "live" ? "Cleared. Still listening" : "Cleared");
}
armConfirm($("reset-btn"), resetAll, { armedText: "Tap again to reset" });

// ── Start / stop ────────────────────────────────────────────────────────────
async function start(source) {
  setState("starting", source);
  setStatus(source === "tab" ? "Pick a tab with bird audio…" : "Requesting mic…");
  const open = () =>
    startCapture({
      source,
      onSamples: (s) => {
        listen?.push(s);
        if (listen) $("seg-fill").style.width = `${(listen.fill * 100).toFixed(1)}%`;
      },
      onLevel: (rms) => {
        scope.setLevel(rms);
        if (rms >= 0.006) evidence.loud = true; // birds can be faint; lower bar than speech
        if (!fast) return;
        const before = fast.seq;
        fast.poll(rms);
        if (fast.seq !== before) {
          blink("light-fast");
          pipeline.flow("fast", ["worklet", "wav", "proxy", "model"]);
        }
      },
      onEnded: () => stop(source === "tab" ? "Tab sharing ended" : "Mic disconnected"),
    });
  try {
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
  sessionStart = Date.now();
  evidence = freshEvidence();
  spec = createSpectrogram(capture.analyser, $("spectrogram"), { onFrame: onSpecFrame });

  fast = new LiveLoop({
    ring: capture.ring,
    mode: "birds",
    autoStop: false, // birds sing in bursts; keep listening until the user stops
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
  });
  fast.start();

  listen = new ListenLoop({
    gate,
    request: (seq, audio, signal) =>
      identifyBird(seq, audio, { region: $("opt-region").value.trim(), hint: gate.lastHint ? FAMILY_LABELS[gate.lastHint] : "" }, signal),
    onSend: onSlowSend,
    onSkip: onSlowSkip,
    onResult: onSlowResult,
    onError: (err) => {
      pipeline.state("slow.model", "is-busy", false);
      document.querySelector(".hearing.is-pending")?.remove();
      console.error(err);
      toast(`Species ID: ${err.code || err.message}`);
    },
  });

  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {}
  setState("live", source);
  setStatus("Listening for birds…", "point the mic toward the sound · keep the phone still");
}

async function stop(message = "Stopped", sub = "Tap Mic to keep listening; your hearings stay") {
  if (state !== "live" && state !== "starting") return;
  setState("stopping");
  fast?.stop();
  fast = null;
  listen?.stop();
  listen = null;
  spec?.stop();
  spec = null;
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
    if (state === "idle") start(btn.dataset.source);
    else if (state === "live" && activeSource === btn.dataset.source) stop();
  });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden && state === "live" && activeSource === "mic") stop("Paused while in background");
});
setInterval(() => {
  if (state !== "live") return;
  const s = Math.floor((Date.now() - sessionStart) / 1000);
  $("hud-session").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}, 1000);

// ── Boot ────────────────────────────────────────────────────────────────────
setState("idle");
renderPastHearings();
renderLife();
pipeline.set("slow.life", `${Object.keys(life.species).length} species`);
getHealth()
  .then((h) => {
    accessRequired = h.accessCodeRequired;
    $("fast-tag").textContent = `FAST · ${h.model} · 6 questions · 1 call/s`;
    $("slow-tag").textContent = `SLOW · ${h.listenModel} · only when a bird is detected`;
    $("mm-fast-model").textContent = h.model;
    pipeline.engine("fast.model", h.model);
    pipeline.engine("slow.model", h.listenModel);
  })
  .catch(() => toast("Can't reach the API server"));
fetch("/api/birds/questions")
  .then((r) => r.json())
  .then((q) => ($("wire-questions").textContent = JSON.stringify(q, null, 2)))
  .catch(() => ($("wire-questions").textContent = "unavailable"));
