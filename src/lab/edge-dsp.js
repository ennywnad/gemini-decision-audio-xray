// Edge lane: everything here runs in the browser on the raw (44.1/48 kHz) signal,
// ~30 times a second, with zero network. It is deterministic math, not a model:
//   • YIN pitch detection  → note name + cents off
//   • Chroma (12 pitch classes) from the FFT + detected notes, with exponential decay
//   • Krumhansl–Schmuckler key finding: correlate chroma with 24 major/minor key profiles

export const NOTE_NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

// Krumhansl–Kessler probe-tone profiles (1982): how well each scale degree "fits" a key.
const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

const YIN_THRESHOLD = 0.12;
const MIN_HZ = 70;
const MAX_HZ = 1100;
const YIN_WINDOW = 1024;
const CHROMA_HALF_LIFE_S = 12; // how long a note keeps "voting" for the key

export const freqToMidi = (f) => 69 + 12 * Math.log2(f / 440);
export const midiToName = (m) => `${NOTE_NAMES[((Math.round(m) % 12) + 12) % 12]}${Math.floor(Math.round(m) / 12) - 1}`;

/** YIN (de Cheveigné & Kawahara, 2002) with parabolic interpolation. Returns {hz, clarity} or null. */
export function yin(buf, sampleRate) {
  const W = Math.min(YIN_WINDOW, buf.length >> 1);
  const tauMin = Math.floor(sampleRate / MAX_HZ);
  const tauMax = Math.min(Math.floor(sampleRate / MIN_HZ), buf.length - W - 1);
  if (tauMax <= tauMin) return null;
  const off = buf.length - W - tauMax - 1; // use the most recent samples
  const d = new Float32Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let sum = 0;
    for (let i = 0; i < W; i++) {
      const diff = buf[off + i] - buf[off + i + tau];
      sum += diff * diff;
    }
    d[tau] = sum;
  }
  // cumulative mean normalized difference
  let running = 0;
  d[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) {
    running += d[tau];
    d[tau] = running ? (d[tau] * tau) / running : 1;
  }
  let tau = tauMin;
  for (; tau <= tauMax; tau++) {
    if (d[tau] < YIN_THRESHOLD) {
      while (tau + 1 <= tauMax && d[tau + 1] < d[tau]) tau++;
      break;
    }
  }
  if (tau > tauMax) return null;
  const a = d[tau - 1] ?? d[tau];
  const b = d[tau];
  const c = d[tau + 1] ?? d[tau];
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  const period = tau + (Number.isFinite(shift) ? shift : 0);
  return { hz: sampleRate / period, clarity: 1 - b };
}

function pearson(x, y) {
  const n = x.length;
  let mx = 0,
    my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i];
    my += y[i];
  }
  mx /= n;
  my /= n;
  let num = 0,
    dx = 0,
    dy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i] - mx,
      b = y[i] - my;
    num += a * b;
    dx += a * a;
    dy += b * b;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

/** Returns all 24 keys ranked by correlation with the chroma vector. */
export function rankKeys(chroma) {
  const out = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [mode, profile] of [
      ["major", MAJOR_PROFILE],
      ["minor", MINOR_PROFILE],
    ]) {
      const rotated = chroma.map((_, i) => chroma[(i + tonic) % 12]);
      out.push({ tonic, mode, name: `${NOTE_NAMES[tonic]} ${mode}`, r: pearson(rotated, profile) });
    }
  }
  return out.sort((a, b) => b.r - a.r);
}

/**
 * Attaches a large AnalyserNode after the capture's analyser (analysers pass audio through)
 * and runs pitch + key analysis at ~30 Hz.
 */
export function createEdgeDsp(captureAnalyser, { onFrame } = {}) {
  const ctx = captureAnalyser.context;
  const an = ctx.createAnalyser();
  an.fftSize = 8192; // ~5.9 Hz bins at 48 kHz: enough to separate semitones above ~100 Hz
  an.smoothingTimeConstant = 0;
  captureAnalyser.connect(an);

  const sr = ctx.sampleRate;
  const time = new Float32Array(an.fftSize);
  const spec = new Float32Array(an.frequencyBinCount);
  const chroma = new Float64Array(12);
  // Precompute which pitch class each FFT bin belongs to (100 Hz – 2 kHz).
  const binClass = new Int8Array(an.frequencyBinCount).fill(-1);
  for (let i = 1; i < an.frequencyBinCount; i++) {
    const f = (i * sr) / an.fftSize;
    if (f >= 100 && f <= 2000) binClass[i] = ((Math.round(freqToMidi(f)) % 12) + 12) % 12;
  }

  const stats = { frames: 0, voicedFrames: 0, inTuneFrames: 0, msPerFrame: 0 };
  let last = performance.now();
  let timer = 0;
  let stopped = false;

  function frame() {
    if (stopped) return;
    const t0 = performance.now();
    const dt = Math.min(0.2, (t0 - last) / 1000);
    last = t0;

    an.getFloatTimeDomainData(time);
    let sumSq = 0;
    for (let i = 0; i < time.length; i++) sumSq += time[i] * time[i];
    const rms = Math.sqrt(sumSq / time.length);

    // Exponential decay so the key follows the music as it changes.
    const decay = Math.pow(0.5, dt / CHROMA_HALF_LIFE_S);
    for (let k = 0; k < 12; k++) chroma[k] *= decay;

    let pitch = null;
    if (rms > 0.01) {
      const p = yin(time, sr);
      if (p && p.clarity > 0.8 && p.hz >= MIN_HZ && p.hz <= MAX_HZ) {
        const midi = freqToMidi(p.hz);
        const nearest = Math.round(midi);
        const cents = Math.round((midi - nearest) * 100);
        pitch = { hz: p.hz, midi, nearest, cents, name: midiToName(nearest), clarity: p.clarity };
        chroma[((nearest % 12) + 12) % 12] += 1.0 * dt * 10; // a held, clear note is a strong key vote
        stats.voicedFrames++;
        if (Math.abs(cents) <= 25) stats.inTuneFrames++;
      }

      // Spectral chroma: catches chords and accompaniment in recorded music.
      an.getFloatFrequencyData(spec);
      const frameChroma = new Float64Array(12);
      let total = 0;
      for (let i = 1; i < spec.length; i++) {
        const c = binClass[i];
        if (c < 0) continue;
        const mag = Math.pow(10, spec[i] / 20);
        frameChroma[c] += mag;
        total += mag;
      }
      if (total > 0) for (let k = 0; k < 12; k++) chroma[k] += (frameChroma[k] / total) * dt * 4;
    }

    let mass = 0;
    for (let k = 0; k < 12; k++) mass += chroma[k];
    const ranked = mass > 0.5 ? rankKeys(Array.from(chroma)) : [];
    const top = ranked[0];
    const key = top
      ? {
          ...top,
          // margin over the runner-up, mapped to 0..1 — a rough "how sure" signal
          confidence: Math.max(0, Math.min(1, (top.r - ranked[1].r) * 6 + (top.r - 0.4))),
          runnerUp: ranked[1],
        }
      : null;

    stats.frames++;
    stats.msPerFrame += (performance.now() - t0 - stats.msPerFrame) * 0.1;
    onFrame?.({ pitch, key, chroma: Array.from(chroma), rms, stats, sampleRate: sr, fftSize: an.fftSize });
  }

  timer = setInterval(frame, 33);

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
      try {
        captureAnalyser.disconnect(an);
      } catch {}
    },
    resetKey() {
      chroma.fill(0);
    },
    get sampleRate() {
      return sr;
    },
  };
}
