// Sing Coach: hear a note, sing it back, earn stars.
//   edge → YIN pitch from src/lab/edge-dsp.js (in the browser, ~30 Hz): all the scoring
//   fast → optional Decisions call (/api/coach, 2 questions, 1×/s while playing): badges only
// Rules live in src/coach/game.js; this file is audio, timing and DOM.

import { startCapture } from "./audio/mic.js";
import { createEdgeDsp } from "./lab/edge-dsp.js";
import { LiveLoop } from "./live-loop.js";
import { getHealth, accessCode, checkAccessCode } from "./api.js";
import * as G from "./coach/game.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const starStr = (n, of = 3) => "★".repeat(n) + "☆".repeat(Math.max(0, of - n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let progress = G.loadProgress();
let capture = null;
let dsp = null;
let fast = null;
let fastAvailable = false;
let onPitch = null; // the current consumer of pitch frames (warm-up or a step)
let ignoreUntil = 0; // performance.now() before which frames are the coach's own tone, not the singer
let game = null;
const recent = [];
let lastFrameAt = 0;
let childHits = 0;

// ── Screens and small UI helpers ──────────────────────────────────────────
function go(screen) {
  document.body.dataset.screen = screen;
  if (screen === "home") {
    game = null;
    onPitch = null;
    renderHome();
  }
  window.scrollTo({ top: 0 });
}
for (const el of document.querySelectorAll("[data-go]")) el.addEventListener("click", () => go(el.dataset.go));

let toastTimer = 0;
function toast(msg) {
  $("toast").textContent = msg;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3500);
}

function applyTheme() {
  document.body.classList.toggle("theme-space", Boolean(progress.kidTheme && progress.themeOn !== false));
}

// ── Mic + pitch ───────────────────────────────────────────────────────────
async function ensureMic() {
  if (capture) return true;
  try {
    capture = await startCapture({
      source: "mic",
      onLevel: (rms) => {
        if (document.body.dataset.screen === "play" && document.body.dataset.phase === "sing") fast?.poll(rms);
      },
    });
  } catch (err) {
    console.error(err);
    toast(err?.name === "NotAllowedError" ? "Please allow the microphone and try again." : "Couldn't open the microphone.");
    return false;
  }
  dsp = createEdgeDsp(capture.analyser, { onFrame });
  $("mic-pill").hidden = false;
  startFast();
  return true;
}

async function stopMic() {
  fast?.stop();
  fast = null;
  dsp?.stop();
  dsp = null;
  await capture?.stop();
  capture = null;
  $("mic-pill").hidden = true;
}

function onFrame(f) {
  const now = performance.now();
  const dt = lastFrameAt ? Math.min(100, now - lastFrameAt) : 33;
  lastFrameAt = now;
  let midi = f.pitch ? f.pitch.midi : null;
  if (midi != null) {
    // median of the last 3 frames: one octave-jump glitch doesn't move the ball
    recent.push(midi);
    if (recent.length > 3) recent.shift();
    midi = [...recent].sort((a, b) => a - b)[recent.length >> 1];
  } else recent.length = 0;
  if (now < ignoreUntil) return;
  onPitch?.(midi, dt);
}

// ── The coach's voice: a soft, slightly reedy tone ────────────────────────
function playNotes(midis, noteMs, onNote) {
  const ctx = capture.analyser.context;
  const t0 = ctx.currentTime + 0.08;
  const sec = noteMs / 1000;
  midis.forEach((m, i) => {
    const start = t0 + i * sec;
    const dur = sec * 0.88;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(0.22, start + 0.04);
    env.gain.setValueAtTime(0.22, start + dur - 0.08);
    env.gain.linearRampToValueAtTime(0, start + dur);
    env.connect(ctx.destination);
    for (const [h, a] of [[1, 1], [2, 0.35], [3, 0.12]]) {
      const o = ctx.createOscillator();
      o.frequency.value = G.midiToHz(m) * h;
      const g = ctx.createGain();
      g.gain.value = a;
      o.connect(g).connect(env);
      o.start(start);
      o.stop(start + dur + 0.02);
    }
    setTimeout(() => onNote?.(i), 80 + i * noteMs);
  });
  const total = 80 + midis.length * noteMs;
  ignoreUntil = performance.now() + total + 250; // plus the room's echo
  return sleep(total + 250);
}

function chime() {
  if (!capture) return;
  const ctx = capture.analyser.context;
  const t = ctx.currentTime;
  [84, 88, 91].forEach((m, i) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "triangle";
    o.frequency.value = G.midiToHz(m);
    g.gain.setValueAtTime(0.0001, t + i * 0.07);
    g.gain.exponentialRampToValueAtTime(0.12, t + i * 0.07 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.07 + 0.35);
    o.connect(g).connect(ctx.destination);
    o.start(t + i * 0.07);
    o.stop(t + i * 0.07 + 0.4);
  });
  ignoreUntil = Math.max(ignoreUntil, performance.now() + 650);
}

// ── Warm-up: find the singer's home note ──────────────────────────────────
async function startWarmup(then) {
  if (!(await ensureMic())) return;
  go("warmup");
  const w = G.createWarmup();
  $("warm-ring").style.setProperty("--p", 0);
  $("warm-note").textContent = "—";
  onPitch = (midi, dt) => {
    if (document.body.dataset.screen !== "warmup") return (onPitch = null);
    w.push(midi, dt);
    $("warm-ring").style.setProperty("--p", w.progress.toFixed(3));
    if (midi != null) $("warm-note").textContent = G.noteName(midi);
    if (w.home != null) {
      onPitch = null;
      progress = { ...progress, home: w.home };
      G.saveProgress(progress);
      chime();
      toast(`Your note is ${G.noteName(w.home)}!`);
      setTimeout(() => (then ? then() : go("home")), 700);
    }
  };
}
$("warmup-btn").addEventListener("click", () => startWarmup());

// ── Playing a level ───────────────────────────────────────────────────────
async function startLevel(levelId) {
  const level = G.LEVELS.find((l) => l.id === levelId);
  if (!progress.home) return startWarmup(() => startLevel(levelId));
  if (!(await ensureMic())) return;
  childHits = 0;
  game = { level, item: 0, results: [], home: progress.home };
  $("play-title").textContent = `${level.emoji} ${level.name}`;
  $("item-dots").innerHTML = level.items.map(() => "<li></li>").join("");
  go("play");
  runItem(game);
}

const alive = (g) => game === g && document.body.dataset.screen === "play";

function setPhase(phase, text) {
  document.body.dataset.phase = phase;
  $("play-status").textContent = text;
}

async function runItem(g) {
  const { level } = g;
  g.targets = level.items[g.item].map((r) => g.home + r);
  g.stepStars = [];
  g.sang = [];
  g.stepIndex = 0;
  [...$("item-dots").children].forEach((li, i) => (li.className = i < g.item ? li.className : i === g.item ? "is-now" : ""));
  $("steps").innerHTML = g.targets.map((m) => `<li>${G.noteName(m).replace(/\d+$/, "")}<small></small></li>`).join("");
  $("badges").innerHTML = "";
  await listen(g);
  if (alive(g)) sing(g);
}

async function listen(g) {
  onPitch = null;
  setPhase("listen", "Listen…");
  resetStage(g.targets[g.stepIndex]);
  $("again-btn").disabled = $("skip-btn").disabled = true;
  const chips = [...$("steps").children];
  await playNotes(g.targets, g.level.noteMs, (i) => chips.forEach((c, j) => c.classList.toggle("is-playing", i === j)));
  chips.forEach((c) => c.classList.remove("is-playing"));
  $("again-btn").disabled = $("skip-btn").disabled = false;
}

function resetStage(target) {
  $("target-note").textContent = G.noteName(target);
  $("hold-ring").style.setProperty("--p", 0);
  $("hold-ring").classList.remove("is-in", "is-won");
  $("meter-ball").classList.remove("is-on", "is-in");
  $("hint").textContent = "";
  $("hint").classList.remove("is-in");
  $("meter").style.setProperty("--band", `${(g_tol() / METER_CENTS) * 50}%`);
}
const METER_CENTS = 300; // the meter shows ±3 semitones around the target
const g_tol = () => game?.level.tolCents ?? 25;

function sing(g) {
  const { level } = g;
  const n = g.targets.length;
  const target = g.targets[g.stepIndex];
  // keep a step's progress across "hear it again"
  g.step = g.step?.target === target && !g.step.done ? g.step : G.createStep({ target, holdMs: level.holdMs, tolCents: level.tolCents, limitMs: level.stepLimitMs });
  resetStage(target);
  [...$("steps").children].forEach((c, i) => c.classList.toggle("is-now", i === g.stepIndex));
  setPhase("sing", n > 1 ? `Your turn! Note ${g.stepIndex + 1} of ${n}` : "Your turn!");
  const step = g.step;
  onPitch = (midi, dt) => {
    if (!alive(g)) return (onPitch = null);
    step.push(midi, dt);
    renderStep(step);
    if (step.done) finishStep(g, step.stars);
  };
}

function renderStep(step) {
  const c = step.cents;
  const tol = g_tol();
  const inBand = c != null && Math.abs(c) <= tol;
  const ball = $("meter-ball");
  ball.classList.toggle("is-on", c != null);
  ball.classList.toggle("is-in", inBand);
  if (c != null) ball.style.setProperty("--y", `${50 - (Math.max(-METER_CENTS, Math.min(METER_CENTS, c)) / METER_CENTS) * 46}%`);
  $("hold-ring").style.setProperty("--p", step.progress.toFixed(3));
  $("hold-ring").classList.toggle("is-in", inBand);
  const h = G.hint(c, tol);
  $("hint").textContent = `${h.text}${h.dir > 0 ? " ⬆️" : h.dir < 0 ? " ⬇️" : ""}`;
  $("hint").classList.toggle("is-in", inBand);
}

function finishStep(g, stars) {
  onPitch = null;
  g.stepStars.push(stars);
  const chip = $("steps").children[g.stepIndex];
  chip.querySelector("small").textContent = `${stars ? starStr(stars) : "·"}${g.sang[g.stepIndex] ? " 🎤" : ""}`;
  chip.classList.remove("is-now");
  if (stars) {
    $("hold-ring").classList.add("is-won");
    $("hint").textContent = ["", "You got it!", "Great!", "Perfect!"][stars];
    chime();
  } else {
    $("hint").textContent = "Let's try the next one!";
  }
  g.step = null;
  setTimeout(() => {
    if (!alive(g)) return;
    g.stepIndex++;
    if (g.stepIndex < g.targets.length) sing(g);
    else finishItem(g);
  }, stars ? 900 : 1300);
}

function finishItem(g) {
  const stars = G.itemStars(g.stepStars);
  g.results.push({ targets: g.targets, stepStars: g.stepStars, stars });
  $("item-dots").children[g.item].className = stars ? "is-done" : "is-missed";
  g.item++;
  if (g.item < g.level.items.length) runItem(g);
  else finishLevel(g);
}

function finishLevel(g) {
  onPitch = null;
  const stars = g.results.map((r) => r.stars);
  progress = G.recordRun(progress, { level: g.level.id, stars });
  G.saveProgress(progress);
  const total = stars.reduce((s, x) => s + x, 0);
  const max = G.maxStars(g.level);
  const shown = Math.round((total / max) * 3);
  $("done-title").textContent = ["Good try!", "Nice singing!", "Great singing!", "Superstar!"][shown];
  $("done-stars").innerHTML = `${[0, 1, 2].map((i) => `<span class="${i < shown ? "" : "off"}">⭐</span>`).join("")}<small>${total} of ${max} stars</small>`;
  $("done-items").innerHTML = g.results
    .map((r) => {
      const names = r.targets.map((m) => G.noteName(m).replace(/\d+$/, "")).join(" → ");
      const per = r.stepStars.length > 1 ? r.stepStars.map((s) => starStr(s)).join(" ") : starStr(r.stars);
      return `<li><span>${esc(names)}</span><span class="stars">${per}</span></li>`;
    })
    .join("");
  const next = G.LEVELS.find((l) => l.id === g.level.id + 1);
  $("next-btn").hidden = !next;
  $("next-btn").onclick = () => next && startLevel(next.id);
  $("replay-btn").onclick = () => startLevel(g.level.id);
  game = null;
  document.body.dataset.screen = "done";
}

$("again-btn").addEventListener("click", async () => {
  const g = game;
  if (!g || document.body.dataset.phase !== "sing") return;
  await listen(g);
  if (alive(g)) sing(g);
});
$("skip-btn").addEventListener("click", () => {
  const g = game;
  if (!g || document.body.dataset.phase !== "sing" || !onPitch) return;
  finishStep(g, 0);
});

// ── Fast lane: is it singing, and is it a child? (badges only) ────────────
function startFast() {
  if (!fastAvailable || !capture || fast) return;
  fast = new LiveLoop({
    ring: capture.ring,
    mode: "coach",
    autoStop: false,
    onResult: onFastResult,
    onError: (err) => {
      console.error(err);
      if (err.status === 401 || err.status === 500) {
        fastAvailable = false;
        fast?.stop();
        fast = null;
        $("how-status").textContent = "Gemini check: off (server refused). Stars still work.";
      }
    },
  });
  fast.start();
}

const MODE_BADGES = {
  singing: ["🎤 Gemini hears singing", true],
  humming_whistling: ["🤐 sounds like humming: try an open “laaa”", false],
  speaking: ["🗣 sounds like talking", false],
  none: ["👂 Gemini hears no voice", false],
};

function onFastResult(res) {
  const a = res.answers;
  if (!a || !game) return;
  const mode = a.vocal_mode?.choice;
  const who = a.who_is_vocalizing?.choice;
  const [text, good] = MODE_BADGES[mode] ?? ["", false];
  const pct = Math.round((a.vocal_mode?.confidence ?? 0) * 100);
  $("badges").innerHTML =
    (text ? `<span class="${good ? "is-good" : ""}">${text} ${pct}%</span>` : "") +
    (who === "child" ? `<span>🧒 kid voice</span>` : who === "adult" ? `<span>🧑 grown-up voice</span>` : "");
  if (mode === "singing" && game.step) game.sang[game.stepIndex] = true;
  if (mode === "singing" && who === "child" && (a.who_is_vocalizing?.confidence ?? 0) >= 0.6) childHits++;
  if (childHits >= 3 && !progress.kidTheme) {
    progress = { ...progress, kidTheme: true, themeOn: true };
    G.saveProgress(progress);
    applyTheme();
    toast("🚀 You unlocked the space theme!");
  }
}

// ── Home screen ───────────────────────────────────────────────────────────
function renderHome() {
  const home = progress.home;
  $("home-note").textContent = home ? G.noteName(home) : "?";
  $("home-note-sub").textContent = home
    ? "Found in your warm-up. Every game note is built around it."
    : "Let's find a note that's comfy for you.";
  $("warmup-btn").textContent = home ? "🎤 Find it again" : "🎤 Find my note";

  $("levels").innerHTML = G.LEVELS.map((l) => {
    const open = G.isUnlocked(progress, l.id);
    const best = progress.best[l.id];
    const max = G.maxStars(l);
    return `<li><button type="button" class="level" data-level="${l.id}" ${open ? "" : "disabled"}>
      <span class="level-emoji">${open ? l.emoji : "🔒"}</span>
      <span class="level-name">${l.id}. ${esc(l.name)}</span>
      <span class="level-blurb">${open ? esc(l.blurb) : `Finish level ${l.id - 1} to open this one.`}</span>
      <span class="level-best">${best != null ? `<b>${starStr(Math.round((best / max) * 3))}</b>${best}/${max} best` : open ? "new!" : ""}</span>
    </button></li>`;
  }).join("");

  const runs = progress.runs.slice(-8).reverse();
  const when = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  $("history").innerHTML = runs.length
    ? runs
        .map((r) => {
          const l = G.LEVELS.find((x) => x.id === r.level);
          return `<li><span>${l?.emoji ?? ""} ${esc(l?.name ?? `Level ${r.level}`)} <span class="mono">${when(r.t)}</span></span>
            <span class="stars">${r.total}/${l ? G.maxStars(l) : "?"} ★</span></li>`;
        })
        .join("") +
      (progress.kidTheme
        ? `<li><label><input type="checkbox" id="theme-toggle" ${progress.themeOn !== false ? "checked" : ""}/> 🚀 Space theme</label></li>`
        : "")
    : `<li class="muted">Play a level to see your stars here.</li>`;
  $("theme-toggle")?.addEventListener("change", (e) => {
    progress = { ...progress, themeOn: e.target.checked };
    G.saveProgress(progress);
    applyTheme();
  });
}
$("levels").addEventListener("click", (e) => {
  const b = e.target.closest(".level");
  if (b && !b.disabled) startLevel(Number(b.dataset.level));
});

document.addEventListener("visibilitychange", () => {
  if (document.hidden && capture) {
    stopMic();
    if (document.body.dataset.screen !== "home") go("home");
  }
});

// ── Boot ──────────────────────────────────────────────────────────────────
applyTheme();
renderHome();
getHealth()
  .then(async (h) => {
    const hasKey = (h.listenProviders ?? []).some((p) => p.id === "gemini");
    if (!hasKey) return ($("how-status").textContent = "Gemini check: off (no API key on the server). Stars still work.");
    if (h.accessCodeRequired) {
      if (!accessCode.get()) return ($("how-status").textContent = "Gemini check: off. Enter the access code on the Lab page to turn it on.");
      try {
        await checkAccessCode();
      } catch {
        return ($("how-status").textContent = "Gemini check: off (access code rejected).");
      }
    }
    fastAvailable = true;
    $("how-status").textContent = `Gemini check: on (${h.model}, 2 questions, once a second while you sing).`;
    startFast();
  })
  .catch(() => ($("how-status").textContent = "Offline: Gemini check is off. Stars still work."));
