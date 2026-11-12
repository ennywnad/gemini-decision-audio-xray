import { getHealth, checkAccessCode, accessCode } from "./api.js";
import { startCapture } from "./audio/mic.js";
import { LiveLoop } from "./live-loop.js";
import { mountScope } from "./ui/scope.js";
import { requireAccessCode } from "./ui/access-gate.js";

const ANIMALS = [
  { id: "dog", name: "Dog", emoji: "🐕", hint: "WOOF! WOOF! AWOOO!" },
  { id: "cat", name: "Cat", emoji: "🐈", hint: "MEOW! PURRRR!" },
  { id: "cow", name: "Cow", emoji: "🐄", hint: "MOOOOOO!" },
  { id: "rooster", name: "Rooster", emoji: "🐓", hint: "COCK-A-DOODLE-DOO!" },
  { id: "lion", name: "Lion", emoji: "🦁", hint: "ROAAAAR! GRRRRR!" },
  { id: "sheep", name: "Sheep", emoji: "🐑", hint: "BAAAAAA! MAAAAAA!" },
  { id: "pig", name: "Pig", emoji: "🐷", hint: "OINK! OINK! SNORT!" },
  { id: "duck", name: "Duck", emoji: "🦆", hint: "QUACK! QUACK! QUACK!" },
  { id: "monkey", name: "Monkey", emoji: "🐒", hint: "OOH-OOH! AAH-AAH!" },
  { id: "owl", name: "Owl", emoji: "🦉", hint: "HOO-HOO! HOOOO!" },
  { id: "snake", name: "Snake", emoji: "🐍", hint: "SSSSSSSSSS!" },
  { id: "frog", name: "Frog", emoji: "🐸", hint: "RIBBIT! CROAK!" },
];

const ANIMAL_BY_ID = Object.fromEntries(ANIMALS.map((a) => [a.id, a]));
const ENTHUSIASM_LABELS = ["Silent", "Timid", "Playful", "Committed", "Wild! 🔥"];
const TOTAL_ROUNDS = 8;

const $ = (id) => document.getElementById(id);

const startScreen = $("start-screen");
const playScreen = $("play-screen");
const summaryScreen = $("summary-screen");
const bottomBar = $("bottom-bar");

const startBtn = $("start-btn");
const skipBtn = $("skip-btn");
const stopBtn = $("stop-btn");
const playAgainBtn = $("play-again-btn");

const scoreValEl = $("score-val");
const roundValEl = $("round-val");
const streakValEl = $("streak-val");
const bestTimeValEl = $("best-time-val");
const latEl = $("hud-latency");

const showcaseEl = $("animal-showcase");
const emojiEl = $("animal-emoji");
const nameEl = $("animal-name");
const hintEl = $("animal-hint");
const elapsedPillEl = $("elapsed-pill");
const potentialPtsEl = $("potential-pts");
const speedFillEl = $("speed-fill");

const matchBannerEl = $("match-banner");
const matchBadgeEl = $("match-badge");
const matchPointsEl = $("match-points");
const matchSubEl = $("match-sub");

const radarStatusEl = $("radar-status");
const enthusiasmValEl = $("enthusiasm-val");
const guessBarsEl = $("guess-bars");

const summaryRankEl = $("summary-rank");
const finalScoreEl = $("final-score");
const summarySubEl = $("summary-sub");
const historyListEl = $("history-list");
const toastEl = $("toast");

const scope = mountScope({ canvas: $("scope-wave"), levelTarget: document.body });

// ── Game State ────────────────────────────────────────────────────────────
let accessRequired = false;
let capture = null;
let loop = null;
let wakeLock = null;
let sfxCtx = null;

let deck = [];
let roundIndex = 0;
let currentAnimal = null;
let roundStartAt = 0;
let roundWon = false;
let timerRaf = 0;
let advanceTimer = 0;

let score = 0;
let shownScore = 0;
let scoreRaf = 0;
let streak = 0;
let bestTimeSec = null;
let history = [];

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function calcSpeedPoints(elapsedSec) {
  if (elapsedSec <= 1.5) return 1000;
  if (elapsedSec >= 12.0) return 200;
  const k = (elapsedSec - 1.5) / 10.5;
  return Math.round(1000 - k * 800);
}

function playSuccessChime() {
  try {
    sfxCtx = sfxCtx || new AudioContext();
    if (sfxCtx.state === "suspended") sfxCtx.resume();
    const now = sfxCtx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6
    notes.forEach((freq, i) => {
      const osc = sfxCtx.createOscillator();
      const gain = sfxCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now + i * 0.065);
      gain.gain.setValueAtTime(0.001, now + i * 0.065);
      gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.065 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.065 + 0.24);
      osc.connect(gain).connect(sfxCtx.destination);
      osc.start(now + i * 0.065);
      osc.stop(now + i * 0.065 + 0.25);
    });
  } catch {}
}

function animateScoreTo(target) {
  cancelAnimationFrame(scoreRaf);
  const from = shownScore;
  const t0 = performance.now();
  const dur = 420;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const ease = 1 - Math.pow(1 - k, 3);
    shownScore = Math.round(from + (target - from) * ease);
    scoreValEl.textContent = shownScore.toLocaleString();
    if (k < 1) scoreRaf = requestAnimationFrame(step);
  };
  scoreRaf = requestAnimationFrame(step);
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

function updateRoundTimer() {
  if (!currentAnimal || roundWon) return;
  const elapsedSec = (performance.now() - roundStartAt) / 1000;
  elapsedPillEl.textContent = `${elapsedSec.toFixed(1)}s`;
  const pts = calcSpeedPoints(elapsedSec);
  potentialPtsEl.textContent = `+${pts.toLocaleString()} pts`;
  const pct = Math.max(15, Math.min(100, ((pts - 200) / 800) * 85 + 15));
  speedFillEl.style.inlineSize = `${pct}%`;
  timerRaf = requestAnimationFrame(updateRoundTimer);
}

function showRound(index) {
  clearTimeout(advanceTimer);
  cancelAnimationFrame(timerRaf);

  if (index >= TOTAL_ROUNDS) {
    finishGame();
    return;
  }

  roundIndex = index;
  currentAnimal = deck[roundIndex];
  roundWon = false;
  roundStartAt = performance.now();

  // Clear buffered audio from the previous animal so the API only evaluates the new animal!
  capture?.ring.reset();

  roundValEl.textContent = `${roundIndex + 1} / ${TOTAL_ROUNDS}`;
  streakValEl.textContent = `${streak}×`;

  matchBannerEl.hidden = true;
  emojiEl.textContent = currentAnimal.emoji;
  nameEl.textContent = currentAnimal.name;
  hintEl.innerHTML = `Say: <b>“${currentAnimal.hint}”</b>`;

  showcaseEl.classList.remove("pop");
  void showcaseEl.offsetWidth;
  showcaseEl.classList.add("pop");

  radarStatusEl.textContent = `Listening for ${currentAnimal.emoji} ${currentAnimal.name}…`;
  timerRaf = requestAnimationFrame(updateRoundTimer);
}

function renderGuessBars(probs = {}) {
  const entries = Object.entries(probs)
    .filter(([k]) => k !== "none")
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  if (!entries.length) return;

  guessBarsEl.innerHTML = entries
    .map(([key, p]) => {
      const animal = ANIMAL_BY_ID[key];
      const label = animal ? `${animal.emoji} ${animal.name}` : key;
      const pct = Math.round(p * 100);
      const isTarget = currentAnimal && key === currentAnimal.id;
      return `
        <div class="guess-row ${isTarget ? "is-target" : ""}">
          <span class="guess-name mono">${label}</span>
          <div class="guess-track"><div class="guess-fill" style="inline-size: ${Math.max(4, pct)}%"></div></div>
          <span class="guess-pct mono">${pct}%</span>
        </div>
      `;
    })
    .join("");
}

function handleDecisionResult(res) {
  latEl.textContent = res.latencyMs ?? "--";
  if (!res.answers || !currentAnimal || roundWon) return;

  const soundAns = res.answers.animal_sound;
  const enthAns = res.answers.imitation_enthusiasm;

  if (enthAns && typeof enthAns.score === "number") {
    const idx = Math.min(4, Math.max(0, Math.round(enthAns.score)));
    enthusiasmValEl.textContent = ENTHUSIASM_LABELS[idx];
  }

  const probs = soundAns?.probabilities ?? {};
  renderGuessBars(probs);

  // Determine the top non-"none" animal guess and probability of the target animal
  const nonNoneSorted = Object.entries(probs)
    .filter(([k]) => k !== "none")
    .sort((a, b) => b[1] - a[1]);
  const [topAnimalKey, topAnimalProb = 0] = nonNoneSorted[0] ?? [];
  const targetProb = probs[currentAnimal.id] ?? 0;

  const directMatch = soundAns?.choice === currentAnimal.id && (targetProb >= 0.24 || (soundAns.confidence ?? 0) >= 0.28);
  const topAnimalMatch = topAnimalKey === currentAnimal.id && topAnimalProb >= 0.3;

  if (directMatch || topAnimalMatch) {
    onCorrectGuess(enthAns?.score ?? 2);
  } else if (topAnimalKey && topAnimalProb >= 0.25) {
    const heard = ANIMAL_BY_ID[topAnimalKey];
    if (heard) {
      radarStatusEl.textContent = `AI hears ${heard.emoji} ${heard.name} (${Math.round(topAnimalProb * 100)}%) — keep trying ${currentAnimal.emoji}!`;
    }
  }
}

function onCorrectGuess(enthusiasmScore = 2) {
  if (roundWon || !currentAnimal) return;
  roundWon = true;
  cancelAnimationFrame(timerRaf);

  const elapsedSec = Math.max(0.4, (performance.now() - roundStartAt) / 1000);
  const speedPts = calcSpeedPoints(elapsedSec);
  const enthPts = Math.round(Math.max(0, Math.min(4, enthusiasmScore)) * 50);
  streak++;
  const streakPts = (streak - 1) * 100;
  const totalRoundPts = speedPts + enthPts + streakPts;

  score += totalRoundPts;
  animateScoreTo(score);
  streakValEl.textContent = `${streak}×`;

  if (bestTimeSec === null || elapsedSec < bestTimeSec) {
    bestTimeSec = elapsedSec;
    bestTimeValEl.textContent = `${bestTimeSec.toFixed(1)}s`;
  }

  history.push({
    animal: currentAnimal,
    elapsedSec,
    points: totalRoundPts,
    skipped: false,
  });

  playSuccessChime();

  matchBadgeEl.textContent = `✓ GUESSED IN ${elapsedSec.toFixed(1)}s!`;
  matchPointsEl.textContent = `+${totalRoundPts.toLocaleString()} PTS`;
  const parts = [`Speed +${speedPts}`, `Energy +${enthPts}`];
  if (streakPts > 0) parts.push(`Streak +${streakPts}`);
  matchSubEl.textContent = parts.join(" · ");
  matchBannerEl.hidden = false;

  radarStatusEl.textContent = `Matched ${currentAnimal.emoji} ${currentAnimal.name} in ${elapsedSec.toFixed(1)}s!`;

  advanceTimer = setTimeout(() => {
    showRound(roundIndex + 1);
  }, 1350);
}

function skipCurrentAnimal() {
  if (!currentAnimal || roundWon) return;
  streak = 0;
  streakValEl.textContent = "0×";
  history.push({
    animal: currentAnimal,
    elapsedSec: (performance.now() - roundStartAt) / 1000,
    points: 0,
    skipped: true,
  });
  showRound(roundIndex + 1);
}

async function startGame() {
  startBtn.disabled = true;
  radarStatusEl.textContent = "Requesting microphone…";

  try {
    if (!capture) {
      const onLevel = (rms) => {
        scope.setLevel(rms);
        loop?.poll(rms);
      };
      const onEnded = () => stopGame("Microphone disconnected");

      if (!accessRequired || accessCode.get()) {
        capture = await startCapture({ source: "mic", onLevel, onEnded });
        await ensureAccess();
      } else {
        await ensureAccess();
        capture = await startCapture({ source: "mic", onLevel, onEnded });
      }
      scope.attach(capture.analyser);
    }
  } catch (err) {
    console.error(err);
    startBtn.disabled = false;
    toast(err?.name === "NotAllowedError" ? "Allow microphone access to play" : String(err?.message || err));
    radarStatusEl.textContent = "Mic unavailable — allow access and tap Start";
    return;
  }

  startBtn.disabled = false;
  loop?.stop();
  loop = new LiveLoop({
    ring: capture.ring,
    mode: "animals",
    autoStop: false,
    tickMs: 850,
    minWindowSeconds: 0.75,
    onResult: handleDecisionResult,
    onError: (err) => {
      if (err.status === 401) {
        accessCode.clear();
        stopGame("Access code rejected");
      } else if (err.status === 429) {
        toast("Rate limited — slowing down");
      }
    },
  });
  loop.start();

  try {
    wakeLock = await navigator.wakeLock?.request("screen");
  } catch {}

  // Reset game counters
  deck = shuffle(ANIMALS).slice(0, TOTAL_ROUNDS);
  score = 0;
  shownScore = 0;
  scoreValEl.textContent = "0";
  streak = 0;
  bestTimeSec = null;
  bestTimeValEl.textContent = "--";
  history = [];

  startScreen.hidden = true;
  summaryScreen.hidden = true;
  playScreen.hidden = false;
  bottomBar.hidden = false;
  document.body.dataset.state = "live";

  showRound(0);
}

async function finishGame() {
  clearTimeout(advanceTimer);
  cancelAnimationFrame(timerRaf);
  currentAnimal = null;
  await stopMicSession();

  playScreen.hidden = true;
  bottomBar.hidden = true;
  summaryScreen.hidden = false;

  finalScoreEl.textContent = score.toLocaleString();
  const guessedCount = history.filter((h) => !h.skipped).length;
  summarySubEl.textContent = `${guessedCount} of ${TOTAL_ROUNDS} animals guessed${
    bestTimeSec ? ` · Fastest ${bestTimeSec.toFixed(1)}s` : ""
  }`;

  const rank =
    score >= 7500
      ? "🦁 DR. DOLITTLE SUPREME"
      : score >= 5000
        ? "🐾 SAFARI WHISPERER"
        : score >= 2500
          ? "🌿 WILDLIFE NATURALIST"
          : "🐣 BACKYARD MIMIC";
  summaryRankEl.textContent = rank;

  historyListEl.innerHTML = history
    .map((h, i) => {
      const right = h.skipped
        ? `<b>Skipped</b>`
        : `<b>+${h.points.toLocaleString()} pts</b> (${h.elapsedSec.toFixed(1)}s)`;
      return `
        <div class="history-item ${h.skipped ? "is-skipped" : ""}">
          <span>#${i + 1} ${h.animal.emoji} ${h.animal.name}</span>
          <span>${right}</span>
        </div>
      `;
    })
    .join("");
}

async function stopMicSession() {
  loop?.stop();
  loop = null;
  scope.detach();
  await capture?.stop();
  capture = null;
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  document.body.dataset.state = "idle";
}

async function stopGame(msg = "Game ended") {
  clearTimeout(advanceTimer);
  cancelAnimationFrame(timerRaf);
  currentAnimal = null;
  await stopMicSession();
  playScreen.hidden = true;
  summaryScreen.hidden = true;
  bottomBar.hidden = true;
  startScreen.hidden = false;
  radarStatusEl.textContent = msg;
}

startBtn.addEventListener("click", startGame);
playAgainBtn.addEventListener("click", startGame);
skipBtn.addEventListener("click", skipCurrentAnimal);
stopBtn.addEventListener("click", () => finishGame());

document.addEventListener("visibilitychange", () => {
  if (document.hidden && document.body.dataset.state === "live") {
    stopGame("Paused while in background");
  }
});

getHealth()
  .then((h) => {
    accessRequired = h.accessCodeRequired;
  })
  .catch(() => toast("Can't reach the API server"));

