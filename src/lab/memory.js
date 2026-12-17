// The "ear's" memory: a rolling log of what was heard, kept in localStorage so it
// survives reloads. One compact entry per fast-lane decision (~1/s), plus whatever
// the slow lane transcribed or identified.

const KEY = "audio-xray:lab-memory:v1";
const MAX_TICKS = 3600; // ~1 hour of 1 s ticks
export const WINDOW_MS = 30 * 60 * 1000; // what the timeline and digest look back over

const STOPWORDS = new Set(
  ("a an and are as at be but by do for from had has have he her his i i'm im in is it it's its " +
    "me my of on or our she so that the their them then there they this to too up was we were " +
    "what when with you your yeah oh uh um like just okay ok gonna don't dont can will not no yes " +
    "all out if one get got go about how did does").split(" "),
);

const empty = () => ({ ticks: [], heard: [], recaps: [] });

export function createMemory() {
  let m = empty();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    if (saved?.ticks) m = { ...empty(), ...saved };
  } catch {}

  let dirty = false;
  const save = () => {
    if (!dirty) return;
    dirty = false;
    try {
      localStorage.setItem(KEY, JSON.stringify(m));
    } catch {}
  };
  setInterval(save, 4000);
  window.addEventListener("pagehide", save);

  const recent = (arr, now = Date.now()) => arr.filter((x) => now - x.t <= WINDOW_MS);

  return {
    get data() {
      return m;
    },

    /** One fast-lane answer, folded into a compact record. */
    tick(answers, dsp) {
      const top = (k) => answers?.[k]?.choice ?? null;
      m.ticks.push({
        t: Date.now(),
        src: top("sound_source"),
        who: top("who_is_vocalizing"),
        mode: top("vocal_mode"),
        mood: top("vocal_mood"),
        energy: +(answers?.energy?.score ?? 0).toFixed(2),
        key: dsp?.key && dsp.key.confidence > 0.25 ? dsp.key.name : null,
        tune: dsp?.inTune ?? null,
        bpm: dsp?.bpm ?? null,
      });
      if (m.ticks.length > MAX_TICKS) m.ticks.splice(0, m.ticks.length - MAX_TICKS);
      dirty = true;
    },

    /** One slow-lane result. Returns the stored entry. */
    heard(result, t = Date.now()) {
      const entry = {
        t,
        text: (result?.transcript || "").trim(),
        kind: result?.words_are || "none",
        sounds: result?.sounds || [],
        note: result?.note || "",
      };
      if (entry.text || entry.sounds.length || entry.note) m.heard.push(entry);
      if (m.heard.length > 400) m.heard.splice(0, m.heard.length - 400);
      dirty = true;
      return entry;
    },

    /** A "what happened?" recap (one per provider when compared). */
    recap(entry) {
      m.recaps.push(entry);
      if (m.recaps.length > 30) m.recaps.splice(0, m.recaps.length - 30);
      dirty = true;
    },

    clear() {
      m = empty();
      dirty = true;
      save();
    },

    /** Recent words for continuity hints to the generative lane. */
    contextTail(chars = 240) {
      return m.heard
        .filter((h) => h.text)
        .slice(-3)
        .map((h) => h.text)
        .join(" ")
        .slice(-chars);
    },

    wordCounts() {
      const counts = new Map();
      for (const h of recent(m.heard)) {
        for (const raw of h.text.toLowerCase().match(/[a-zÀ-ɏ']+/g) || []) {
          const w = raw.replace(/^'+|'+$/g, "");
          if (w.length < 2) continue;
          counts.set(w, (counts.get(w) || 0) + 1);
        }
      }
      return counts;
    },

    topWords(n = 14) {
      return [...this.wordCounts()]
        .filter(([w]) => !STOPWORDS.has(w))
        .sort((a, b) => b[1] - a[1])
        .slice(0, n);
    },

    /** Aggregates over the last WINDOW_MS. Each tick ≈ 1 s of audio. */
    digest() {
      const ticks = recent(m.ticks);
      const count = (pred) => ticks.filter(pred).length;
      const tally = (field) => {
        const out = {};
        for (const t of ticks) if (t[field]) out[t[field]] = (out[t[field]] || 0) + 1;
        return Object.entries(out).sort((a, b) => b[1] - a[1]);
      };
      const tuned = ticks.filter((t) => t.tune != null && (t.mode === "singing" || t.mode === "humming_whistling"));
      return {
        seconds: ticks.length,
        speaking: count((t) => t.mode === "speaking"),
        singing: count((t) => t.mode === "singing" || t.mode === "humming_whistling"),
        music: count((t) => t.src === "recorded_music"),
        who: tally("who").filter(([k]) => k !== "none"),
        sources: tally("src"),
        moods: tally("mood"),
        keys: tally("key"),
        inTune: tuned.length ? tuned.reduce((s, t) => s + t.tune, 0) / tuned.length : null,
        heard: recent(m.heard),
        words: [...this.wordCounts().values()].reduce((a, b) => a + b, 0),
      };
    },
  };
}
