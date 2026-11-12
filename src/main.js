import { getHealth, checkAccessCode, accessCode } from "./api.js";
import { startCapture, canShareTab } from "./audio/mic.js";
import { LiveLoop } from "./live-loop.js";
import { mountCards } from "./ui/cards.js";
import { mountHud } from "./ui/hud.js";
import { mountScope } from "./ui/scope.js";
import { requireAccessCode } from "./ui/access-gate.js";

const $ = (id) => document.getElementById(id);
const micBtn = $("mic-btn");
const tabBtn = $("tab-btn");
const buttons = [micBtn, tabBtn];
const statusEl = $("status");
const subEl = $("substatus");
const toastEl = $("toast");

const cards = mountCards($("cards"));
const hud = mountHud($("hud"));
const scope = mountScope({ canvas: $("scope-wave"), levelTarget: document.body });

if (canShareTab()) tabBtn.hidden = false;

/** @type {"idle"|"starting"|"live"|"stopping"} */
let state = "idle";
/** @type {"mic"|"tab"|null} */
let activeSource = null;
let capture = null;
let loop = null;
let wakeLock = null;
let skipped = 0;
let accessRequired = false;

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
    // While one source is running, the other is disabled; the active one becomes "stop".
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

async function start(source) {
  setState("starting", source);
  setStatus(source === "tab" ? "Pick a tab to share…" : "Requesting mic…");
  try {
    // For tab capture, call getDisplayMedia before any other await when possible so the
    // user-activation from the click is still valid.
    if (!accessRequired || accessCode.get()) {
      capture = await startCapture({
        source,
        onLevel: (rms) => {
          scope.setLevel(rms);
          loop?.poll(rms);
        },
        onEnded: () => stop(source === "tab" ? "Tab sharing ended" : "Mic disconnected"),
      });
      await ensureAccess();
    } else {
      await ensureAccess();
      capture = await startCapture({
        source,
        onLevel: (rms) => {
          scope.setLevel(rms);
          loop?.poll(rms);
        },
        onEnded: () => stop(source === "tab" ? "Tab sharing ended" : "Mic disconnected"),
      });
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
          ? source === "tab" ? "Choose a tab and tick “Share tab audio”" : "Allow mic access and try again"
          : String(err?.message || err),
    );
    return;
  }

  scope.attach(capture.analyser);
  cards.reset();
  hud.reset();
  skipped = 0;

  loop = new LiveLoop({
    ring: capture.ring,
    autoStop: source === "mic", // tab audio (music/video) keeps running until sharing stops
    onResult: (res) => {
      if (res.promptFeedback && !res.answers) {
        setStatus("Live", `Blocked by safety filter: ${res.promptFeedback.block_reason ?? "unknown"}`);
        return;
      }
      cards.update(res.answers);
      hud.record(res);
      const speech = res.answers?.contains_speech?.noul ?? 0;
      setStatus(
        speech >= 0.5 ? (source === "tab" ? "Speech in tab" : "Hearing you") : "Listening…",
        `#${res.seq} · ${res.windowSeconds.toFixed(1)}s window · ${source}${skipped ? ` · ${skipped} skipped` : ""}`,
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
    onAutoStop: (reason) =>
      stop(reason === "silence" ? "Stopped after 3s of silence" : "No sound detected"),
  });
  loop.start();

  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {}

  setState("live", source);
  setStatus(
    "Listening…",
    source === "tab" ? "Analyzing shared tab audio every second" : "Speak naturally — updates every second",
  );
}

async function stop(message = "Stopped", sub = "Tap Mic or Tab to scan again") {
  if (state !== "live" && state !== "starting") return;
  setState("stopping");
  loop?.stop();
  loop = null;
  scope.detach();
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
  // Mic sessions pause in background; tab sessions must keep running while the user is on the shared tab.
  if (document.hidden && state === "live" && activeSource === "mic") stop("Paused while in background");
});

setState("idle");
getHealth()
  .then((h) => {
    accessRequired = h.accessCodeRequired;
    $("model-pill").textContent = h.model;
  })
  .catch(() => toast("Can't reach the API server"));
