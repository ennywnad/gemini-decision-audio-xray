// Sing-this-note coach: the game rules, with no DOM or audio, so they can be tested on their own.
// Pitches are MIDI note numbers (60 = middle C, fractional = between notes; 1 semitone = 100 cents).

const NOTE_NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];
export const noteName = (midi) => {
  const m = Math.round(midi);
  return `${NOTE_NAMES[((m % 12) + 12) % 12]}${Math.floor(m / 12) - 1}`;
};
export const midiToHz = (m) => 440 * 2 ** ((m - 69) / 12);

/**
 * Each item is a short sequence the coach plays, then the singer echoes note by note.
 * Steps are semitones from the singer's home note (found in the warm-up), so every target is in their range.
 */
export const LEVELS = [
  {
    id: 1,
    name: "Echo a note",
    emoji: "🎯",
    blurb: "I sing a note, you sing it back.",
    holdMs: 1500,
    tolCents: 25,
    stepLimitMs: 12_000,
    noteMs: 1100,
    items: [[0], [2], [-2], [4], [0]],
  },
  {
    id: 2,
    name: "Two-note jumps",
    emoji: "🐸",
    blurb: "Two notes. Sing the first, then jump to the second.",
    holdMs: 1000,
    tolCents: 30,
    stepLimitMs: 10_000,
    noteMs: 800,
    items: [[0, 4], [0, 7], [5, 0], [0, -3]],
  },
  {
    id: 3,
    name: "Little tune",
    emoji: "⭐",
    blurb: "Twinkle, twinkle, little star, in your own key.",
    holdMs: 500,
    tolCents: 40,
    stepLimitMs: 8_000,
    noteMs: 600,
    // do do so so la la so, placed so the tune sits around the home note
    items: [[-4, -4, 3, 3, 5, 5, 3]],
  },
];

/** Move a sung pitch to the octave nearest the target: singing the right note an octave off still counts. */
export function foldToTarget(midi, target) {
  return midi + 12 * Math.round((target - midi) / 12);
}

export const centsOff = (midi, target) => (foldToTarget(midi, target) - target) * 100;

/**
 * Warm-up: collect voiced frames, then the home note is the median pitch, rounded to a semitone
 * and clamped to a sensible singing range.
 */
export function createWarmup({ needMs = 2500 } = {}) {
  const pitches = [];
  let voicedMs = 0;
  return {
    push(midi, dt) {
      if (midi == null) return;
      pitches.push(midi);
      voicedMs += dt;
    },
    get progress() {
      return Math.min(1, voicedMs / needMs);
    },
    get home() {
      if (voicedMs < needMs) return null;
      const s = [...pitches].sort((a, b) => a - b);
      return Math.max(45, Math.min(79, Math.round(s[s.length >> 1])));
    },
  };
}

/**
 * Scores one target note. Feed it every pitch frame after the reference tone has finished.
 * Time inside ±tol counts toward the hold goal; wobbling out doesn't erase what was earned.
 */
export function createStep({ target, holdMs, tolCents, limitMs }) {
  let elapsed = 0;
  let firstVoiceAt = null;
  let held = 0;
  let inBandSum = 0;
  let inBandN = 0;
  let passedAt = null;
  let last = null;

  return {
    target,
    /** @param {number|null} midi sung pitch, or null when nothing clear is sung; dt in ms */
    push(midi, dt) {
      if (this.done) return;
      elapsed += dt;
      if (midi == null) {
        last = null;
        return;
      }
      if (firstVoiceAt == null) firstVoiceAt = elapsed;
      const c = centsOff(midi, target);
      last = c;
      if (Math.abs(c) <= tolCents) {
        held += dt;
        inBandSum += Math.abs(c);
        inBandN++;
        if (held >= holdMs) passedAt = elapsed;
      }
    },
    /** cents from the target for the latest frame (octave-folded), or null */
    get cents() {
      return last;
    },
    get progress() {
      return Math.min(1, held / holdMs);
    },
    get passed() {
      return passedAt != null;
    },
    get timedOut() {
      return passedAt == null && elapsed >= limitMs;
    },
    get done() {
      return this.passed || this.timedOut;
    },
    /**
     * 0 = didn't make it, 1 = held it, 2 = held it fast (within 4 s of starting to sing),
     * 3 = fast and spot on (average within ±10¢ while in the band).
     */
    get stars() {
      if (passedAt == null) return 0;
      const fast = passedAt - (firstVoiceAt ?? 0) <= 4000;
      const precise = inBandN && inBandSum / inBandN <= 10;
      return 1 + (fast ? 1 : 0) + (fast && precise ? 1 : 0);
    },
    get meanCents() {
      return inBandN ? inBandSum / inBandN : null;
    },
  };
}

/** Stars for an item = the rounded average of its notes. A level's score = the sum over its items. */
export const itemStars = (steps) => Math.round(steps.reduce((s, x) => s + x, 0) / steps.length);
export const maxStars = (level) => level.items.length * 3;

/** Hint for a child: which way to move, in words and an arrow. */
export function hint(cents, tolCents) {
  if (cents == null) return { text: "Sing!", dir: 0 };
  if (Math.abs(cents) <= tolCents) return { text: "Yes! Hold it…", dir: 0 };
  if (cents < -150) return { text: "Higher!", dir: 2 };
  if (cents < 0) return { text: "A little higher", dir: 1 };
  if (cents > 150) return { text: "Lower!", dir: -2 };
  return { text: "A little lower", dir: -1 };
}

// ── Progress history (localStorage) ───────────────────────────────────────
const KEY = "audio-xray:coach:v1";
const empty = () => ({ home: null, runs: [], best: {}, kidTheme: false });

export function loadProgress(storage = globalThis.localStorage) {
  try {
    return { ...empty(), ...JSON.parse(storage.getItem(KEY) || "null") };
  } catch {
    return empty();
  }
}

export function saveProgress(p, storage = globalThis.localStorage) {
  try {
    storage.setItem(KEY, JSON.stringify(p));
  } catch {}
}

/** Adds a finished level run; returns the updated progress (also keeps the best score per level). */
export function recordRun(p, { level, stars, t = Date.now() }) {
  const total = stars.reduce((s, x) => s + x, 0);
  const runs = [...p.runs, { t, level, stars, total }].slice(-50);
  const best = { ...p.best, [level]: Math.max(p.best[level] ?? 0, total) };
  return { ...p, runs, best };
}

/** A level opens once the one before it has been finished (any score). Level 1 is always open. */
export const isUnlocked = (p, levelId) => levelId === 1 || p.runs.some((r) => r.level === levelId - 1);
