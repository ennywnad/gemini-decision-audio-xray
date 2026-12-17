// Edge lane for Bird Ear: a scrolling spectrogram plus a tiny DSP "chirp detector".
// No model: a frame counts as chirpy when a narrow, loud peak sits in the 1.5–10 kHz
// band (where most songbirds sing) and stands well above that band's median level.

const MAX_HZ = 11000;
const BAND_LO = 1500;
const BAND_HI = 10000;
const PROMINENCE_DB = 22;

// light-paper → ink colormap (low = paper, high = deep green → black)
function colormap(v) {
  const t = Math.max(0, Math.min(1, v));
  const stops = [
    [247, 245, 240],
    [196, 226, 196],
    [72, 160, 96],
    [25, 98, 56],
    [10, 30, 20],
  ];
  const x = t * (stops.length - 1);
  const i = Math.min(stops.length - 2, Math.floor(x));
  const f = x - i;
  const a = stops[i],
    b = stops[i + 1];
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

export function createSpectrogram(captureAnalyser, canvas, { onFrame } = {}) {
  const ctx = captureAnalyser.context;
  const an = ctx.createAnalyser();
  an.fftSize = 1024; // ~47 Hz bins @ 48 kHz, ~21 ms per frame: good time resolution for chirps
  an.smoothingTimeConstant = 0;
  an.minDecibels = -92; // keeps room tone pale so chirps stand out
  an.maxDecibels = -25;
  captureAnalyser.connect(an);

  const sr = ctx.sampleRate;
  const binHz = sr / an.fftSize;
  const nBins = Math.min(an.frequencyBinCount, Math.ceil(MAX_HZ / binHz));
  const lo = Math.round(BAND_LO / binHz);
  const hi = Math.round(BAND_HI / binHz);
  const bytes = new Uint8Array(an.frequencyBinCount);
  const db = new Float32Array(an.frequencyBinCount);

  const g = canvas.getContext("2d");
  const history = []; // chirp flags for the last ~2 s
  let raf = 0;
  let stopped = false;
  let msPerFrame = 0;

  function fit() {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr);
    const h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      g.fillStyle = "#f7f5f0";
      g.fillRect(0, 0, w, h);
    }
    return { w, h, dpr };
  }

  function frame() {
    if (stopped) return;
    const t0 = performance.now();
    const { w, h, dpr } = fit();
    an.getByteFrequencyData(bytes);
    an.getFloatFrequencyData(db);

    // scroll left by 2 css px and paint the newest column on the right
    const step = Math.max(1, Math.round(2 * dpr));
    g.drawImage(canvas, step, 0, w - step, h, 0, 0, w - step, h);
    const col = g.createImageData(step, h);
    for (let y = 0; y < h; y++) {
      const bin = Math.floor(((h - 1 - y) / h) * nBins);
      const [r, gg, b] = colormap(Math.pow(bytes[bin] / 255, 1.4));
      for (let x = 0; x < step; x++) {
        const o = (y * step + x) * 4;
        col.data[o] = r;
        col.data[o + 1] = gg;
        col.data[o + 2] = b;
        col.data[o + 3] = 255;
      }
    }
    g.putImageData(col, w - step, 0);

    // chirp detector: peak prominence inside the bird band
    let peak = -Infinity,
      peakBin = lo;
    const band = [];
    for (let i = lo; i <= hi && i < db.length; i++) {
      band.push(db[i]);
      if (db[i] > peak) {
        peak = db[i];
        peakBin = i;
      }
    }
    band.sort((a, b) => a - b);
    const median = band[band.length >> 1] ?? -100;
    const prominence = peak - median;
    const chirp = prominence > PROMINENCE_DB && peak > -70;
    history.push(chirp);
    if (history.length > 100) history.shift(); // ~1.7 s at 60 fps

    // overlay: bird band guides + labels
    g.save();
    g.scale(dpr, dpr);
    const cssH = h / dpr;
    const yOf = (hz) => cssH - (hz / MAX_HZ) * cssH;
    g.fillStyle = "rgba(18,17,15,0.5)";
    g.font = "10px 'JetBrains Mono', monospace";
    g.clearRect(0, 0, 34, cssH);
    g.fillStyle = "rgba(247,245,240,0.92)";
    g.fillRect(0, 0, 34, cssH);
    g.fillStyle = "rgba(18,17,15,0.55)";
    for (const k of [2, 4, 6, 8, 10]) g.fillText(`${k}k`, 4, yOf(k * 1000) + 3);
    g.fillStyle = "rgba(25,128,56,0.55)";
    g.fillRect(30, yOf(BAND_HI), 3, yOf(BAND_LO) - yOf(BAND_HI));
    g.restore();

    msPerFrame += (performance.now() - t0 - msPerFrame) * 0.1;
    onFrame?.({
      chirp,
      chirpScore: history.filter(Boolean).length / history.length,
      peakHz: chirp ? peakBin * binHz : null,
      prominence,
      msPerFrame,
      sampleRate: sr,
      binHz,
    });
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);

  return {
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      try {
        captureAnalyser.disconnect(an);
      } catch {}
    },
    clear() {
      history.length = 0;
      g.fillStyle = "#f7f5f0";
      g.fillRect(0, 0, canvas.width, canvas.height);
    },
  };
}
