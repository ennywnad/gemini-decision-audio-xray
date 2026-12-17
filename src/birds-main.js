// Bird Ear: one capture, three lanes.
//   edge → src/birds/spectrogram.js  (FFT spectrogram + chirp detector, in browser)
//   fast → src/live-loop.js          (Decisions API, 6 bird questions, 1 Hz)
//   slow → src/lab/listen-loop.js    (species ID via /api/bird-id, only when the fast lane hears a bird:
//                                     BirdNET in a local Docker container, then Gemini for the words)
//
// The worklet emits 16 kHz for the fast lane and 32 kHz for the slow lane's segments. Gemini
// resamples everything to 16 kHz (a 32 kHz upload costs the same tokens and a 12 kHz tone scores
// like silence), so Gemini-only mode uploads 16 kHz. BirdNET 3.0 runs at 32 kHz and hears up to
// 15 kHz, so when it's in use the 32 kHz segment is sent and the server makes Gemini's 16 kHz copy.
// Sending the 32 kHz audio slowed to half speed was tried too: Gemini then heard the high birds
// but named the wrong species with high confidence. See docs/plans/2026-12-16-listening-roadmap.md.

const HI_RATE = 32000;

import { getHealth, checkAccessCode, accessCode, identifyBird, locateBirdPlace } from "./api.js";
import { startCapture, canShareTab, SAMPLE_RATE } from "./audio/mic.js";
import { encodeWav, downsamplePcm } from "./audio/wav.js";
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
      { id: "worklet", name: "AudioWorklet", engine: "→ 16 + 32 kHz mono", desc: "Downsample off the main thread: 16 kHz here, 32 kHz for the slow lane." },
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
      { id: "seg", name: "Segment buffer", engine: `Int16 · ${SEGMENT_SECONDS} s · 32 kHz`, desc: "Non-overlapping chunks, kept at 32 kHz for replay. Sent at 16 kHz: the model can't use more." },
      { id: "gate", name: "Cascade gate", engine: "bird ≥ threshold", desc: "Also passes the family as a hint." },
      { id: "proxy", name: "/api/bird-id", engine: "Express proxy", desc: "Resolves the ZIP, runs BirdNET, then asks Gemini with BirdNET's scores." },
      { id: "bn", name: "BirdNET", engine: "BirdNET 3.0 · Docker", desc: "Local classifier at 32 kHz, filtered to the species expected at your ZIP this week.", model: true },
      { id: "model", name: "Gemini", engine: "gemini-flash-latest", desc: "Sound description and ID tip; the species too if BirdNET is off.", model: true },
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
  { id: "bn", label: "BirdNET → species on screen", cls: "lane-local" },
  { id: "slow", label: "Gemini → words on screen", cls: "lane-slow" },
]);

if (canShareTab()) tabBtn.hidden = false;

// ── Persistent state: life list + recent hearings (no audio) ───────────────
const LIFE_KEY = "audio-xray:bird-life:v1";
const REGION_KEY = "audio-xray:bird-region";
const THRESH_KEY = "audio-xray:bird-threshold";
const PROVIDER_KEY = "audio-xray:bird-provider";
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
// seq → client-side timing of one species ID: when it was sent, when BirdNET's species arrived
// (first), when Gemini's words arrived (done). Times in ms since sent, measured in this browser.
const timing = new Map();

// ── Session state ───────────────────────────────────────────────────────────
let state = "idle";
let activeSource = null;
let capture = null;
let fast = null;
let spec = null;
let listen = null;
let wakeLock = null;
let accessRequired = false;
let birdnet = null; // /api/health → birdnet status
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
const provider = () => (birdnet?.available ? $("opt-provider").value : "gemini");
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
$("opt-region").addEventListener("change", (e) => {
  localStorage.setItem(REGION_KEY, e.target.value.trim());
  showPlace();
});
$("opt-provider").value = localStorage.getItem(PROVIDER_KEY) || "both";
$("opt-provider").addEventListener("change", (e) => localStorage.setItem(PROVIDER_KEY, e.target.value));

/** Shows what BirdNET makes of the 📍 field: coordinates and how many species it expects there. */
async function showPlace() {
  const el = $("opt-region-info");
  const q = $("opt-region").value.trim();
  el.className = "region-info";
  if (!birdnet?.available || !q) {
    el.textContent = birdnet?.available ? "no ZIP: BirdNET won't filter by location" : "";
    return;
  }
  el.textContent = "…";
  try {
    const p = await locateBirdPlace(q);
    el.textContent = `${p.lat.toFixed(2)}, ${p.lon.toFixed(2)} · ${p.expectedSpecies} species expected this week`;
  } catch (err) {
    el.className = "region-info is-bad";
    el.textContent = err.status === 404 ? "unknown ZIP: BirdNET won't filter by location" : "couldn't check the ZIP";
  }
}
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
  pipeline.set("fast.worklet", `${((capture?.analyser.context.sampleRate ?? 48000) / 1000).toFixed(1)} → 16 + ${((capture?.hiRate ?? HI_RATE) / 1000).toFixed(0)} kHz`);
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
/** BirdNET gets the full 32 kHz. Gemini alone gets 16 kHz: it resamples to that anyway. */
const encodeForModel = (pcm, rate) =>
  provider() === "gemini" ? encodeWav(downsamplePcm(pcm, rate, SAMPLE_RATE), SAMPLE_RATE) : encodeWav(pcm, rate);

function onSlowSend({ seq, reason, wav, wavBytes }) {
  sent++;
  timing.set(seq, { reason, t: Date.now(), provider: provider(), sent: 0, first: null, done: null, live: true });
  pipeline.set("slow.seg", `${kb(wavBytes)} sent · ${provider() === "gemini" ? "16" : "32"} kHz`);
  blink("light-slow");
  clips.set(seq, URL.createObjectURL(new Blob([wav], { type: "audio/wav" })));
  pipeline.flow("slow", provider() === "gemini" ? ["seg", "gate", "proxy", "model"] : ["seg", "gate", "proxy", "bn", "model"]);
  pipeline.state("slow.model", "is-busy", provider() !== "birdnet");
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

/** One hearing from a server answer: the BirdNET-only partial or the final one. */
function buildHearing(res, tm) {
  const bn = res.birdnet;
  const r = res.result ?? {};
  const gs = res.gemini?.result?.species;
  return {
    t: tm?.t ?? Date.now(),
    seq: res.seq,
    reason: tm?.reason ?? res.reason,
    heard: Boolean(r.bird_heard && r.species),
    species: r.species,
    sci: r.scientific_name,
    conf: r.confidence,
    alts: r.alternatives ?? [],
    desc: r.sound_description,
    tip: r.tip,
    ms: tm?.done ?? tm?.first ?? res.latencyMs,
    provider: res.provider,
    source: res.source,
    bn: bn ? { top: bn.detections.slice(0, 3), oor: bn.outOfRange.map((d) => d.species), filtered: bn.location != null } : null,
    // Gemini named a different bird than BirdNET: worth showing, not worth trusting.
    gAlt: res.source === "birdnet" && gs && gs.toLowerCase() !== String(r.species).toLowerCase() ? gs : "",
    lifeOk: res.lifeListOk ?? (r.confidence === "medium" || r.confidence === "high"),
    // Forced past the gate: the classifier never agreed there was a bird, so don't trust it for the life list.
    forced: (tm?.reason ?? res.reason) === "manual" && !(lastModelBird >= threshold()),
    pending: Boolean(res.geminiPending),
    timing: tm ? { first: tm.first, done: tm.done, provider: res.provider } : null,
  };
}

function showBirdnetStats(bn, tm) {
  pipeline.set("slow.bn", bn ? `${bn.inferMs} ms · ${bn.detections[0] ? `top ${bn.detections[0].confidence.toFixed(2)}` : "no match"}` : "off");
  if (bn && tm?.first != null) {
    ladder.set("bn", tm.first);
    $("mm-bn").textContent = `${Math.round(tm.first)} ms`;
  }
}

/** BirdNET's species arrived; Gemini may still be writing. Show it now. */
function onSlowPartial(ev, tm) {
  pipeline.flow("slow", ["bn", "proxy"]);
  showBirdnetStats(ev.birdnet, tm);
  $("wire-slow").textContent = JSON.stringify(ev, null, 2);
  const li = document.querySelector(`.hearing[data-seq="${ev.seq}"]`);
  if (li) fillHearing(li, buildHearing(ev, tm));
}

function onSlowResult(res) {
  const tm = timing.get(res.seq);
  if (tm) tm.live = false;
  pipeline.state("slow.model", "is-busy", false);
  pipeline.flow("slow", ["model", "proxy", "life"]);
  const g = res.gemini;
  showBirdnetStats(res.birdnet, tm);
  if (res.birdnetError) pipeline.set("slow.bn", `⚠ ${res.birdnetError}`);
  pipeline.set("slow.model", g ? `${(g.latencyMs / 1000).toFixed(1)} s${g.usage?.totalTokenCount ? ` · ${g.usage.totalTokenCount} tok` : ""}` : "skipped");
  if (g && tm?.done != null) {
    ladder.set("slow", tm.done);
    $("mm-slow").textContent = `${(tm.done / 1000).toFixed(1)} s`;
  }
  $("wire-slow").textContent = JSON.stringify(res, null, 2);

  const hearing = buildHearing(res, tm);
  hearing.pending = false;
  life.hearings.push(hearing);
  if (life.hearings.length > 60) life.hearings.splice(0, life.hearings.length - 60);
  if (hearing.heard && hearing.lifeOk && !hearing.forced) {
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

const SOURCE_LABEL = { both: "BirdNET + Gemini", birdnet: "BirdNET", gemini: "Gemini" };
const secs = (ms) => `${(ms / 1000).toFixed(ms < 1000 ? 2 : 1)} s`;

/**
 * The response-time race for one hearing: when BirdNET's species and Gemini's words reached the
 * screen, on one time axis. `elapsed` animates Gemini's bar while it's still writing.
 */
function raceHtml(t, elapsed = null) {
  const hasBn = t.first != null;
  const hasGemini = t.provider !== "birdnet";
  const gEnd = t.done ?? elapsed;
  const axis = Math.max(gEnd ?? 0, t.first ?? 0, 1000);
  const row = (cls, label, ms, live) => `
    <div class="race-row ${cls}${live ? " is-live" : ""}">
      <span class="race-label">${label}</span>
      <span class="race-track"><i style="width:${((ms / axis) * 100).toFixed(1)}%"></i></span>
      <span class="race-val">${secs(ms)}${live ? "…" : ""}</span>
    </div>`;
  let caption;
  if (hasBn && hasGemini && t.done != null) {
    caption = `Species on screen after <b>${secs(t.first)}</b>, Gemini's words after <b>${secs(t.done)}</b> (${Math.max(1, Math.round(t.done / t.first))}× longer). Waiting for both would have hidden the species for ${secs(t.done - t.first)}.`;
  } else if (hasBn && hasGemini) {
    caption = `Species on screen after <b>${secs(t.first)}</b>. Gemini is still writing…`;
  } else if (hasBn) {
    caption = `Species on screen after <b>${secs(t.first)}</b>. No Gemini call in this mode.`;
  } else if (t.done != null) {
    caption = `Gemini answers everything at once, after <b>${secs(t.done)}</b>: there's nothing to show sooner.`;
  } else {
    caption = "Waiting for Gemini…";
  }
  return `${hasBn ? row("race-bn", "BirdNET · species", t.first, false) : ""}${
    hasGemini && gEnd != null ? row("race-gem", "Gemini · words", gEnd, t.done == null) : ""
  }<p class="race-caption">${caption}</p>`;
}

// While Gemini writes, grow its bar ten times a second.
setInterval(() => {
  for (const el of document.querySelectorAll(".race[data-live]")) {
    const tm = timing.get(Number(el.dataset.seq));
    if (!tm?.live || !tm.sent) {
      el.removeAttribute("data-live");
      continue;
    }
    el.innerHTML = raceHtml(tm, performance.now() - tm.sent);
  }
}, 100);

function fillHearing(li, h) {
  li.className = `feed-item hearing ${h.heard ? `conf-${h.conf}` : "is-none"}${h.forced ? " is-forced" : ""}`;
  const clip = clips.get(h.seq);
  const top = h.bn?.top ?? [];
  const score = h.source === "birdnet" && top[0] ? ` · ${top[0].confidence.toFixed(2)}` : "";
  // Old hearings (before BirdNET) have no lifeOk; they followed the medium/high rule.
  const lifeOk = h.lifeOk ?? (h.conf === "medium" || h.conf === "high");
  let note = "";
  if (h.forced) note = `<p class="hearing-forced mono">⚠ forced past the gate: the classifier didn't hear a bird, so this isn't added to the life list</p>`;
  else if (h.heard && h.source === "gemini" && h.bn) note = `<p class="hearing-note is-warn mono">BirdNET found no confident match. This is Gemini's guess, so it isn't added to the life list.</p>`;
  else if (h.heard && !lifeOk) note = `<p class="hearing-note mono">Score too low for the life list.</p>`;
  li.innerHTML = `
    <div class="feed-meta mono">
      <span>${clock(h.t)}</span>
      <span class="feed-why">gate: ${esc(h.reason)}</span>
      ${h.ms ? `<span class="feed-model${h.source === "birdnet" ? " is-local" : ""}">${SOURCE_LABEL[h.provider] ?? "species ID"} · ${(h.ms / 1000).toFixed(1)}s</span>` : ""}
    </div>
    ${
      h.heard
        ? `<div class="hearing-main">
             <div>
               <p class="hearing-species"><a href="${wiki(h.sci || h.species)}" target="_blank" rel="noopener">${esc(h.species)}</a></p>
               <p class="hearing-sci">${esc(h.sci)}</p>
             </div>
             <span class="conf-pill mono" title="${h.source === "birdnet" ? "BirdNET score (not a probability)" : "Gemini's own confidence"}">${esc(h.conf)}${score}</span>
           </div>`
        : `<p class="hearing-none">No bird confirmed. ${h.bn ? "BirdNET found no species above 0.25" : "The species model didn't hear a real bird"} in this segment.</p>`
    }
    ${
      top.length
        ? `<ol class="bn-scores mono" title="BirdNET 3.0 scores for this clip">${top
            .map((d) => `<li><span>${esc(d.species)}</span><span class="bar"><i style="width:${(d.confidence * 100).toFixed(0)}%"></i></span><span class="score">${d.confidence.toFixed(2)}</span></li>`)
            .join("")}</ol>`
        : ""
    }
    ${h.timing ? `<div class="race mono" data-seq="${h.seq}"${h.pending ? " data-live" : ""}>${raceHtml(h.timing, h.pending ? performance.now() - (timing.get(h.seq)?.sent ?? performance.now()) : null)}</div>` : ""}
    ${h.pending ? `<p class="feed-note is-writing">✍️ Gemini is writing a description and tip…</p>` : ""}
    ${h.bn?.oor?.length ? `<p class="hearing-note mono">Not expected at your ZIP this week, so skipped: ${h.bn.oor.map(esc).join(", ")}</p>` : ""}
    ${h.heard && h.desc ? `<p class="feed-note">“${esc(h.desc)}”</p>` : ""}
    ${h.heard && !top.length && h.alts.length ? `<div class="feed-sounds"><span class="mini mono">or maybe</span>${h.alts.map((x) => `<span class="chip">${esc(x)}</span>`).join("")}</div>` : ""}
    ${h.heard && h.tip ? `<p class="hearing-tip">💡 ${esc(h.tip)}</p>` : ""}
    ${h.gAlt ? `<p class="hearing-note mono">Gemini heard it differently: ${esc(h.gAlt)}</p>` : ""}
    ${note}
    ${clip ? `<button type="button" class="ghost-btn mono replay" data-clip="${clip}">▶ replay ${SEGMENT_SECONDS}s</button><button type="button" class="ghost-btn mono replay" data-clip="${clip}" data-rate="0.5" title="An octave lower and twice as long: high, fast songs become easy to hear">▶ ½ speed</button>` : ""}`;
}

$("hearings").addEventListener("click", (e) => {
  const btn = e.target.closest(".replay");
  if (!btn) return;
  const audio = new Audio(btn.dataset.clip);
  if (btn.dataset.rate) {
    audio.preservesPitch = false; // slow tape: pitch drops an octave too
    audio.playbackRate = Number(btn.dataset.rate);
  }
  audio.play().catch(() => toast("Couldn't play the clip"));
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
      hiRate: HI_RATE,
      onSamples: () => {
        if (listen) $("seg-fill").style.width = `${(listen.fill * 100).toFixed(1)}%`;
      },
      onHiSamples: (s) => listen?.push(s),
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
    sampleRate: capture.hiRate,
    encodeForModel,
    request: (seq, audio, signal) => {
      const tm = timing.get(seq) ?? { t: Date.now(), live: true };
      tm.sent = performance.now();
      timing.set(seq, tm);
      return identifyBird(
        seq,
        audio,
        { region: $("opt-region").value.trim(), hint: gate.lastHint ? FAMILY_LABELS[gate.lastHint] : "", provider: tm.provider ?? provider() },
        signal,
        (ev) => {
          if (ev.type !== "birdnet") return;
          tm.first = performance.now() - tm.sent;
          onSlowPartial(ev, tm);
        },
      ).then((fin) => {
        tm.done = performance.now() - tm.sent;
        return fin;
      });
    },
    onSend: onSlowSend,
    onSkip: onSlowSkip,
    onResult: onSlowResult,
    onError: (err) => {
      pipeline.state("slow.model", "is-busy", false);
      document.querySelector(".hearing.is-pending")?.remove();
      // A card that already shows BirdNET's species keeps it; only Gemini's part failed.
      for (const tm of timing.values()) tm.live = false;
      for (const el of document.querySelectorAll(".hearing .is-writing")) el.textContent = "Gemini's description didn't arrive.";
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
    birdnet = h.birdnet ?? null;
    $("opt-provider-wrap").hidden = !birdnet?.available;
    $("spec-cutoff-label").textContent = birdnet?.available ? "Gemini hears below 8 kHz · BirdNET up to 15 kHz" : "models hear below 8 kHz";
    pipeline.set("slow.bn", birdnet?.available ? "ready" : "not running");
    if (!birdnet?.available) $("mm-bn").textContent = "off";
    showPlace();
    $("fast-tag").textContent = `FAST · ${h.model} · 6 questions · 1 call/s`;
    $("slow-tag").textContent = `SLOW · ${birdnet?.available ? "BirdNET (local) + " : ""}${h.listenModel} · only when a bird is detected`;
    $("mm-fast-model").textContent = h.model;
    pipeline.engine("fast.model", h.model);
    pipeline.engine("slow.model", h.listenModel);
    $("mm-slow-model").textContent = h.listenModel;
  })
  .catch(() => toast("Can't reach the API server"));
fetch("/api/birds/questions")
  .then((r) => r.json())
  .then((q) => ($("wire-questions").textContent = JSON.stringify(q, null, 2)))
  .catch(() => ($("wire-questions").textContent = "unavailable"));
