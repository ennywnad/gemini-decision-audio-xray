import { getHealth, checkAccessCode, accessCode } from "./api.js";
import { startCapture, canShareTab } from "./audio/mic.js";
import { LiveLoop } from "./live-loop.js";
import { mountScope } from "./ui/scope.js";
import { requireAccessCode } from "./ui/access-gate.js";
import { FluidAsciiEngine } from "./ascii/fluid-engine.js";
import {
  TONE_PROFILES,
  AROUSAL_LEVELS,
  SPEAKER_TOPOLOGIES,
  TOPIC_LEXICONS,
  VOCAL_MODES,
  DEFAULT_DECISION_STATE,
} from "./ascii/ascii-config.js";

const $ = (id) => document.getElementById(id);

const canvasEl = $("ascii-canvas");
const micBtn = $("mic-btn");
const tabBtn = $("tab-btn");
const buttons = [micBtn, tabBtn];
const synthBtn = $("synth-btn");
const themeBtn = $("theme-btn");
const toggleDockBtn = $("toggle-dock-btn");
const dockEl = $("dimensions-dock");
const resetOverrideBtn = $("reset-override-btn");
const modeIndicatorEl = $("mode-indicator");
const statusEl = $("status");
const subEl = $("substatus");
const toastEl = $("toast");

const latEl = $("hud-latency");
const p50El = $("hud-p50");
const chunksEl = $("hud-chunks");
const chladniRatioEl = $("chladni-ratio");

if (canShareTab()) tabBtn.hidden = false;

// ── Mount Fluid ASCII Engine ──────────────────────────────────────────────
const engine = new FluidAsciiEngine({
  canvas: canvasEl,
  onTelemetry: (t) => {
    if (chladniRatioEl) chladniRatioEl.textContent = t.chladni;
  },
});
engine.start();

const scope = mountScope({ canvas: $("scope-wave"), levelTarget: document.body });

// ── Interactive Preset Pills & Manual Override State ──────────────────────
const overriddenKeys = new Set();
const currentState = { ...DEFAULT_DECISION_STATE };

const PILL_GROUPS = [
  {
    key: "vocal_tone",
    container: $("pills-tone"),
    card: $("dim-tone"),
    options: [
      ["warm_joyful", "Warm"],
      ["calm_serene", "Serene"],
      ["analytical_focused", "Analytical"],
      ["tense_urgent", "Urgent"],
      ["melancholic_somber", "Somber"],
      ["dramatic_expressive", "Dramatic"],
    ],
  },
  {
    key: "speaker_count",
    container: $("pills-speakers"),
    card: $("dim-speakers"),
    options: [
      ["none", "0"],
      ["one_speaker", "1 Solo"],
      ["two_speakers", "2 Duet"],
      ["small_group", "3–4 Group"],
      ["overlapping_crowd", "Crowd"],
    ],
  },
  {
    key: "spoken_topic",
    container: $("pills-topic"),
    card: $("dim-topic"),
    options: [
      ["technology_science", "Tech"],
      ["nature_cosmos", "Nature"],
      ["art_music_culture", "Art"],
      ["love_human_connection", "Love"],
      ["business_society", "Work"],
      ["adventure_play", "Play"],
      ["abstract_unintelligible", "Abstract"],
    ],
  },
  {
    key: "is_music",
    container: $("pills-music"),
    card: $("dim-music"),
    options: [
      [0.08, "Speech Only"],
      [0.5, "Hybrid"],
      [0.95, "Full Music"],
    ],
  },
  {
    key: "vocal_mode",
    container: $("pills-vocal-mode"),
    card: $("dim-vocal-mode"),
    options: [
      ["speaking", "Speaking"],
      ["singing", "Singing"],
      ["rhythmic_rap_chant", "Rap / Chant"],
      ["humming_vocalizing", "Humming"],
      ["no_vocals", "No Vocals"],
    ],
  },
];

for (const group of PILL_GROUPS) {
  for (const [val, label] of group.options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-pill";
    btn.dataset.val = String(val);
    btn.textContent = label;
    btn.addEventListener("click", () => {
      overriddenKeys.add(group.key);
      group.card.classList.add("is-overridden");
      currentState[group.key] = val;
      if (group.key === "vocal_tone") {
        // Also adjust arousal slightly to match preset feel when manually clicked
        const arousalMap = {
          warm_joyful: 2.8,
          calm_serene: 1.0,
          analytical_focused: 1.8,
          tense_urgent: 3.7,
          melancholic_somber: 1.2,
          dramatic_expressive: 3.4,
        };
        currentState.tone_arousal = arousalMap[val] ?? 2.0;
        engine.setDimensionOverride("tone_arousal", currentState.tone_arousal);
      }
      engine.setDimensionOverride(group.key, val);
      // Enable synth pulse automatically if idle so user immediately sees full motion
      if (state === "idle" && !engine.synthPreview) {
        setSynthMode(true);
      }
      syncDimensionUI();
      updateOverrideBanner();
    });
    group.container.append(btn);
  }
}

function updateOverrideBanner() {
  const hasOverride = overriddenKeys.size > 0;
  resetOverrideBtn.hidden = !hasOverride;
  modeIndicatorEl.textContent = hasOverride
    ? `Manual preset override active (${overriddenKeys.size} locked) — click Return to Live API Auto anytime`
    : "Live Decisions API drives all 5 fluid dimensions — click any pill below to test or override";
}

resetOverrideBtn.addEventListener("click", () => {
  overriddenKeys.clear();
  for (const g of PILL_GROUPS) g.card.classList.remove("is-overridden");
  updateOverrideBanner();
});

function pct(p) {
  return `${Math.round((p ?? 0) * 100)}%`;
}

function syncDimensionUI(answers = null) {
  // 1. Tone & Arousal
  const toneProf = TONE_PROFILES[currentState.vocal_tone] || TONE_PROFILES.calm_serene;
  $("val-tone").textContent = toneProf.label;
  $("desc-tone").textContent = toneProf.tagline;
  const arousalScore = currentState.tone_arousal ?? 1.6;
  const arousalIdx = Math.min(4, Math.max(0, Math.round(arousalScore)));
  $("val-arousal").textContent = `${AROUSAL_LEVELS[arousalIdx]} (${arousalScore.toFixed(1)})`;
  $("fill-arousal").style.width = `${Math.min(100, Math.max(6, (arousalScore / 4) * 100))}%`;
  if (answers?.vocal_tone?.confidence != null) {
    $("conf-tone").textContent = pct(answers.vocal_tone.confidence);
  }

  // 2. Speakers
  const spk = SPEAKER_TOPOLOGIES[currentState.speaker_count] || SPEAKER_TOPOLOGIES.one_speaker;
  $("val-speakers").textContent = spk.label;
  $("sub-speakers").textContent = spk.short;
  $("desc-speakers").textContent = spk.description;
  if (answers?.speaker_count?.confidence != null) {
    $("conf-speakers").textContent = pct(answers.speaker_count.confidence);
  }

  // 3. Spoken Topic
  const top = TOPIC_LEXICONS[currentState.spoken_topic] || TOPIC_LEXICONS.abstract_unintelligible;
  $("val-topic").textContent = top.label;
  $("badge-topic").textContent = top.badge;
  $("ramp-topic").textContent = top.ramp.trim();
  if (answers?.spoken_topic?.confidence != null) {
    $("conf-topic").textContent = pct(answers.spoken_topic.confidence);
  }

  // 4. Music Detection
  const musicP = currentState.is_music ?? 0.12;
  const isMusical = musicP >= 0.5;
  $("val-music").textContent = isMusical ? "Musical Harmonic Field" : "Spoken / Non-Musical";
  $("sub-music").textContent = `P(music) ${Math.round(musicP * 100)}%`;
  $("fill-music").style.width = `${Math.max(5, Math.round(musicP * 100))}%`;
  if (answers?.is_music?.confidence != null) {
    $("conf-music").textContent = pct(answers.is_music.confidence);
  }

  // 5. Speaking vs. Singing
  const vm = VOCAL_MODES[currentState.vocal_mode] || VOCAL_MODES.speaking;
  $("val-vocal-mode").textContent = vm.label;
  $("sub-vocal-mode").textContent = vm.directionalGlyphs ? "Staccato Vectors" : "Legato Ribbons";
  $("desc-vocal-mode").textContent = vm.tagline;
  if (answers?.vocal_mode?.confidence != null) {
    $("conf-vocal-mode").textContent = pct(answers.vocal_mode.confidence);
  }

  // Highlight active pills
  for (const group of PILL_GROUPS) {
    const val = currentState[group.key];
    for (const btn of group.container.querySelectorAll(".preset-pill")) {
      if (group.key === "is_music") {
        const num = Number(btn.dataset.val);
        const active =
          (num < 0.3 && val < 0.35) ||
          (num >= 0.3 && num <= 0.7 && val >= 0.35 && val <= 0.7) ||
          (num > 0.7 && val > 0.7);
        btn.classList.toggle("is-selected", active);
      } else {
        btn.classList.toggle("is-selected", btn.dataset.val === String(val));
      }
    }
  }
}

syncDimensionUI();

// ── Theme & Dock Toggles ──────────────────────────────────────────────────
function setSynthMode(on) {
  engine.setSynthPreview(on);
  synthBtn.setAttribute("aria-pressed", String(on));
}

synthBtn.addEventListener("click", () => {
  setSynthMode(!engine.synthPreview);
});

themeBtn.addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  engine.setTheme(next);
  themeBtn.textContent = next === "light" ? "☾ Phosphor Mode" : "☀ Ink Mode";
});

toggleDockBtn.addEventListener("click", () => {
  const collapsed = dockEl.classList.toggle("is-collapsed");
  toggleDockBtn.setAttribute("aria-expanded", String(!collapsed));
  toggleDockBtn.textContent = collapsed ? "▴ Show Controls" : "▾ Hide Controls";
});

// ── Live Audio & Gemini Decisions API Loop ────────────────────────────────
let state = "idle";
let activeSource = null;
let capture = null;
let loop = null;
let wakeLock = null;
let skipped = 0;
let chunks = 0;
let latHistory = [];
let accessRequired = false;

function median(arr) {
  if (!arr.length) return "--";
  const s = [...arr].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function setState(next, source = activeSource) {
  state = next;
  activeSource = next === "idle" ? null : source;
  document.body.dataset.state = next;
  document.body.dataset.source = activeSource ?? "";
  for (const btn of buttons) {
    const mine = btn.dataset.source === activeSource;
    const live = next === "live" && mine;
    btn.setAttribute("aria-pressed", String(live));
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

function applyLiveAnswers(answers) {
  if (!answers) return;
  const filtered = {};

  if (!overriddenKeys.has("vocal_tone") && answers.vocal_tone?.choice) {
    currentState.vocal_tone = answers.vocal_tone.choice;
    filtered.vocal_tone = answers.vocal_tone;
  }
  if (!overriddenKeys.has("vocal_tone") && typeof answers.tone_arousal?.score === "number") {
    currentState.tone_arousal = answers.tone_arousal.score;
    filtered.tone_arousal = answers.tone_arousal;
  }
  if (!overriddenKeys.has("speaker_count") && answers.speaker_count?.choice) {
    currentState.speaker_count = answers.speaker_count.choice;
    filtered.speaker_count = answers.speaker_count;
  }
  if (!overriddenKeys.has("spoken_topic") && answers.spoken_topic?.choice) {
    currentState.spoken_topic = answers.spoken_topic.choice;
    filtered.spoken_topic = answers.spoken_topic;
  }
  if (!overriddenKeys.has("is_music") && typeof answers.is_music?.noul === "number") {
    currentState.is_music = answers.is_music.noul;
    filtered.is_music = answers.is_music;
  }
  if (!overriddenKeys.has("vocal_mode") && answers.vocal_mode?.choice) {
    currentState.vocal_mode = answers.vocal_mode.choice;
    filtered.vocal_mode = answers.vocal_mode;
  }

  engine.updateDecisions(filtered);
  syncDimensionUI(answers);
}

async function start(source) {
  setState("starting", source);
  setStatus(source === "tab" ? "Pick a tab to share…" : "Requesting mic…");
  try {
    const onLevel = (rms) => {
      scope.setLevel(rms);
      engine.setLevel(rms);
      loop?.poll(rms);
    };
    const onEnded = () => stop(source === "tab" ? "Tab sharing ended" : "Mic disconnected");

    if (!accessRequired || accessCode.get()) {
      capture = await startCapture({ source, onLevel, onEnded });
      await ensureAccess();
    } else {
      await ensureAccess();
      capture = await startCapture({ source, onLevel, onEnded });
    }
  } catch (err) {
    console.error(err);
    await capture?.stop();
    capture = null;
    setState("idle");
    const denied = err?.name === "NotAllowedError";
    setStatus(
      source === "tab" ? (denied ? "Sharing cancelled" : "Couldn't capture tab") : "Mic unavailable",
      err?.code === "no_audio"
        ? err.message
        : denied
          ? source === "tab"
            ? "Choose a tab and tick “Share tab audio”"
            : "Allow mic access and try again"
          : String(err?.message || err),
    );
    return;
  }

  setSynthMode(false);
  scope.attach(capture.analyser);
  engine.attachAnalyser(capture.analyser);
  skipped = 0;
  chunks = 0;
  latHistory = [];

  loop = new LiveLoop({
    ring: capture.ring,
    mode: "ascii",
    autoStop: false, // Keep fluid art flowing continuously while mic or tab is active
    onResult: (res) => {
      if (res.promptFeedback && !res.answers) {
        setStatus("Live", `Blocked by safety filter: ${res.promptFeedback.block_reason ?? "unknown"}`);
        return;
      }
      chunks++;
      latHistory.push(res.latencyMs);
      if (latHistory.length > 30) latHistory.shift();
      latEl.textContent = res.latencyMs;
      p50El.textContent = median(latHistory);
      chunksEl.textContent = chunks;

      applyLiveAnswers(res.answers);

      const toneLabel = TONE_PROFILES[currentState.vocal_tone]?.label ?? "Live";
      const modeLabel = VOCAL_MODES[currentState.vocal_mode]?.label ?? "Audio";
      setStatus(
        `${toneLabel} · ${modeLabel}`,
        `#${res.seq} · ${res.windowSeconds.toFixed(1)}s window · e2e ${res.roundTripMs}ms${skipped ? ` · ${skipped} skipped` : ""}`,
      );
    },
    onSkip: () => skipped++,
    onError: (err) => {
      console.error(err);
      if (err.status === 401) {
        accessCode.clear();
        stop("Access code rejected");
      } else if (err.status === 429) {
        toast("Rate limited — slowing down");
      } else {
        toast(`API error: ${err.code || err.message}`);
      }
    },
  });
  loop.start();

  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {}

  setState("live", source);
  setStatus(
    "Listening — sculpting ASCII fluid…",
    source === "tab"
      ? "Analyzing shared tab audio every second"
      : "Speak, sing, or play music — fluid updates every second",
  );
}

async function stop(message = "Stopped", sub = "Tap Mic, share a Tab, or toggle Synth Pulse") {
  if (state !== "live" && state !== "starting") return;
  setState("stopping");
  loop?.stop();
  loop = null;
  scope.detach();
  engine.detachAnalyser();
  await capture?.stop();
  capture = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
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

document.addEventListener("visibilitychange", () => {
  if (document.hidden && state === "live" && activeSource === "mic") {
    stop("Paused while in background");
  }
});

setState("idle");
getHealth()
  .then((h) => {
    accessRequired = h.accessCodeRequired;
    $("model-pill").textContent = h.model;
  })
  .catch(() => toast("Can't reach the API server"));

