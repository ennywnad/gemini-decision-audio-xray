// Edge lane: tempo (BPM) and beat phase, from the 16 kHz samples the capture worklet already
// produces. Pure math, no model:
//   1. Onset strength: spectral flux of a 512-point FFT every 256 samples (62.5 frames/s, 16 ms hop).
//      Fed by the audio itself, so the timing is exact (the 30 Hz pitch timer jitters too much).
//   2. Tempo: autocorrelate the last 6 s of onset strength over 60–200 BPM, weighted toward
//      ~120 BPM, then octave-correct so the answer lands in 80–160 when the evidence allows.
//   3. Phase: slide a comb at that period over the last 4 s to find where the beats fall, so the
//      UI can pulse on the beat instead of just printing a number.

const N = 512;
const HOP = 256;
const MIN_BPM = 60;
const MAX_BPM = 200;
const KEEP_S = 8; // onset history kept
const WINDOW_S = 6; // autocorrelation window
const MIN_S = 4; // need this much before guessing
const MIN_STRENGTH = 0.35; // peak height; below this it's noise (tuned on synthetic signals)
const MIN_REPEAT = 0.16; // beats line up again 2 and 3 periods on (drums ≥ 0.21, speech-like ≤ 0.13)
const LOW_BINS = 8; // ≤ 250 Hz at 16 kHz / 512: kick drums and bass, which mark the downbeats

// ── FFT (radix-2, in place) ───────────────────────────────────────────────
function makeFft(n) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = -Math.sin((2 * Math.PI * i) / n);
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const a = start + k;
          const b = a + half;
          const wr = cos[k * step];
          const wi = sin[k * step];
          const tr = re[b] * wr - im[b] * wi;
          const ti = re[b] * wi + im[b] * wr;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  };
}

/**
 * @param {{sampleRate?: number, now?: () => number}} opts
 * now() is the clock beat times are reported in (performance.now in the browser).
 */
export function createTempo({ sampleRate = 16000, now = () => performance.now() } = {}) {
  const fps = sampleRate / HOP;
  const hopMs = 1000 / fps;
  const fft = makeFft(N);
  const win = new Float64Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  let prevMag = new Float64Array(N / 2 + 1);
  let curMag = new Float64Array(N / 2 + 1);

  const pending = new Float32Array(N + HOP * 64);
  let pendingLen = 0;
  const onset = []; // spectral flux, one value per hop
  const onsetLow = []; // the same, bass only: helps put the beat on kicks, not off-beat hi-hats
  const loud = []; // frame RMS, to tell silence from quiet music
  let frames = 0; // hops processed since start
  let lastFrameAt = 0; // now() when the newest hop was processed
  const history = []; // recent raw estimates, for a steadier readout

  const lagMin = Math.floor((60 * fps) / MAX_BPM);
  const lagMax = Math.ceil((60 * fps) / MIN_BPM);
  // Log-Gaussian preference for ~120 BPM (Ellis 2007), 1 octave wide: breaks ties between octaves.
  const prior = (lag) => Math.exp(-0.5 * (Math.log2(60 / (lag / fps) / 120) / 1.0) ** 2);

  function frame(at) {
    let sumSq = 0;
    for (let i = 0; i < N; i++) {
      re[i] = pending[at + i] * win[i];
      im[i] = 0;
      sumSq += pending[at + i] * pending[at + i];
    }
    fft(re, im);
    let flux = 0;
    let fluxLow = 0;
    for (let k = 1; k <= N / 2; k++) {
      // log compression: quiet onsets count, loud sustained notes don't swamp everything
      curMag[k] = Math.log1p(100 * Math.hypot(re[k], im[k]));
      const d = curMag[k] - prevMag[k];
      if (d > 0) {
        flux += d;
        if (k <= LOW_BINS) fluxLow += d;
      }
    }
    [prevMag, curMag] = [curMag, prevMag];
    onset.push(flux);
    onsetLow.push(fluxLow);
    loud.push(Math.sqrt(sumSq / N));
    const keep = Math.round(KEEP_S * fps);
    if (onset.length > keep) {
      onset.splice(0, onset.length - keep);
      onsetLow.splice(0, onsetLow.length - keep);
      loud.splice(0, loud.length - keep);
    }
    frames++;
  }

  /** Onset strength with the slow trend removed, half-wave rectified: just the "hits". */
  function hits(len, src = onset) {
    const e = src.slice(-len);
    const out = new Float64Array(e.length);
    const R = 8; // ±130 ms local mean
    for (let i = 0; i < e.length; i++) {
      let s = 0,
        n = 0;
      for (let j = Math.max(0, i - R); j <= Math.min(e.length - 1, i + R); j++) {
        s += e[j];
        n++;
      }
      out[i] = Math.max(0, e[i] - s / n);
    }
    // Light blur: a beat period that isn't a whole number of hops (128 BPM = 29.3 hops) would
    // otherwise smear its autocorrelation peak, and a cleaner wrong peak (1.5 beats) could win.
    const k = [1, 3, 4, 3, 1];
    const blurred = new Float64Array(out.length);
    for (let i = 0; i < out.length; i++) {
      let s = 0;
      for (let j = -2; j <= 2; j++) s += (out[i + j] ?? 0) * k[j + 2];
      blurred[i] = s / 12;
    }
    return blurred;
  }

  function autocorr(e) {
    let r0 = 0;
    for (let i = 0; i < e.length; i++) r0 += e[i] * e[i];
    const r = new Float64Array(lagMax * 3 + 3);
    if (!r0) return { r, r0 };
    for (let lag = 1; lag < r.length && lag < e.length; lag++) {
      let s = 0;
      for (let i = 0; i + lag < e.length; i++) s += e[i] * e[i + lag];
      r[lag] = s / r0 / ((e.length - lag) / e.length); // unbiased, normalized so r[0] = 1
    }
    return { r, r0 };
  }

  /** One raw estimate from the current window, or null. */
  function estimate() {
    const len = Math.min(onset.length, Math.round(WINDOW_S * fps));
    if (len < MIN_S * fps) return null;
    // Silence check: sparse drums leave gaps, so ask only that a fair share of hops has sound.
    const active = loud.slice(-len).filter((v) => v > 0.0015).length / len;
    if (active < 0.2) return null;
    const e = hits(len);
    const { r, r0 } = autocorr(e);
    if (!r0) return null;

    let best = -1;
    let bestScore = -Infinity;
    for (let lag = lagMin; lag <= lagMax; lag++) {
      if (r[lag] < r[lag - 1] || r[lag] < r[lag + 1]) continue; // local peaks only
      // a true beat period also lines up at twice the lag
      const s = prior(lag) * (r[lag] + 0.5 * (r[2 * lag] ?? 0));
      if (s > bestScore) {
        bestScore = s;
        best = lag;
      }
    }
    if (best < 0) return null;

    // Octave correction toward 80–160 BPM when the other octave also has a real peak.
    const bpmOf = (lag) => (60 * fps) / lag;
    const peakNear = (lag) => {
      let m = 0;
      for (let l = Math.floor(lag) - 1; l <= Math.ceil(lag) + 1; l++) if (l >= 1 && l < r.length) m = Math.max(m, r[l]);
      return m;
    };
    let lag = best;
    if (bpmOf(lag) < 80 && lag / 2 >= lagMin && peakNear(lag / 2) > 0.6 * r[lag]) lag = Math.round(lag / 2);
    else if (bpmOf(lag) > 160 && lag * 2 <= lagMax && peakNear(lag * 2) > 0.6 * r[lag]) lag = lag * 2;
    // refine to the local max, then parabolic interpolation for sub-frame precision
    while (lag + 1 <= lagMax && r[lag + 1] > r[lag]) lag++;
    while (lag - 1 >= lagMin && r[lag - 1] > r[lag]) lag--;
    const a = r[lag - 1],
      b = r[lag],
      c = r[lag + 1];
    const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
    const period = lag + (Math.abs(shift) < 1 ? shift : 0);

    // Strength: how far the peak stands above the typical correlation in the tempo range.
    let mean = 0;
    for (let l = lagMin; l <= lagMax; l++) mean += r[l];
    mean /= lagMax - lagMin + 1;
    const strength = Math.max(0, Math.min(1, (r[lag] - mean) / Math.max(1e-6, 1 - mean)) * 1.8);
    // A real beat keeps lining up 2 and 3 periods later; speech rhythm drifts and doesn't.
    const repeat = Math.min(peakNear(period * 2), peakNear(period * 3)) - mean;

    // For phase: full-band hits plus bass hits, each scaled to its own peak.
    const low = hits(len, onsetLow);
    const maxOf = (a) => a.reduce((m, v) => Math.max(m, v), 1e-9);
    const mf = maxOf(e),
      ml = maxOf(low);
    const forPhase = e.map((v, i) => v / mf + (ml > 1e-6 ? low[i] / ml : 0));

    return { bpm: bpmOf(period), period, strength, repeat, e: forPhase };
  }

  /** Where the beats fall: offset (in hops back from the newest) of the most recent beat. */
  function phase(e, period) {
    const span = Math.min(e.length, Math.round(4 * fps));
    let bestOff = 0;
    let bestScore = -1;
    for (let off = 0; off < Math.ceil(period); off++) {
      let s = 0;
      for (let k = 0; off + k * period < span; k++) {
        const i = e.length - 1 - Math.round(off + k * period);
        s += e[i] + 0.5 * ((e[i - 1] ?? 0) + (e[i + 1] ?? 0));
      }
      if (s > bestScore) {
        bestScore = s;
        bestOff = off;
      }
    }
    return bestOff;
  }

  let result = null;
  let lastEstimateFrame = -Infinity;

  return {
    fps,
    /** Feed mono samples at `sampleRate`. Returns true when a new estimate ran (read `.result`). */
    push(samples) {
      if (pendingLen + samples.length > pending.length) pendingLen = 0; // a huge gap: start over
      pending.set(samples, pendingLen);
      pendingLen += samples.length;
      let at = 0;
      while (at + N <= pendingLen) {
        frame(at);
        at += HOP;
      }
      pending.copyWithin(0, at, pendingLen);
      pendingLen -= at;
      lastFrameAt = now();
      if (frames - lastEstimateFrame < fps / 2) return false; // re-estimate twice a second
      lastEstimateFrame = frames;
      this.update();
      return true;
    },

    update() {
      const raw = estimate();
      if (!raw || raw.strength < MIN_STRENGTH || raw.repeat < MIN_REPEAT) {
        history.length = 0;
        result = raw ? { bpm: null, strength: raw.strength, reason: "no steady beat" } : null;
        return result;
      }
      history.push(raw.bpm);
      if (history.length > 6) history.shift();
      // steady = most recent estimates agree within 4%
      const sorted = [...history].sort((x, y) => x - y);
      const median = sorted[sorted.length >> 1];
      const agree = history.filter((b) => Math.abs(b / median - 1) < 0.04).length / history.length;
      const off = phase(raw.e, raw.period);
      const periodMs = raw.period * hopMs;
      // The newest hop's frame is centered N/2 samples before the end of the newest samples.
      const lastBeatAt = lastFrameAt - off * hopMs - ((N / 2) * 1000) / sampleRate;
      result = {
        bpm: Math.round(raw.bpm),
        smoothBpm: Math.round(median),
        strength: +raw.strength.toFixed(2),
        steady: history.length >= 3 && agree >= 0.66,
        periodMs,
        lastBeatAt,
      };
      return result;
    },

    get result() {
      return result;
    },

    reset() {
      onset.length = onsetLow.length = loud.length = history.length = 0;
      pendingLen = 0;
      result = null;
    },
  };
}

/** Decisions-style bucket for a BPM, matching the fast lane's beat_speed score (0–4). */
export function bpmBucket(bpm) {
  if (!bpm) return 0;
  if (bpm < 80) return 1;
  if (bpm < 110) return 2;
  if (bpm < 140) return 3;
  return 4;
}
