// Gallery-Grade Interactive Fluid & Raymarched Sculptural ASCII Art Engine.
// Combines:
//  1. Unconditionally stable 2D Eulerian Fluid Advection (clamped, NaN-proof)
//  2. Topic-driven 3D/2D Signed-Distance & Parametric ASCII Sculptures (Torus/Helix,
//     Spiral Galaxy/Lotus, Lissajous Music Rose, Parametric 3D Heart, Geodesic Globe,
//     Star Polyhedron, and Ferrofluid Metaballs)
//  3. Multi-Speaker Constellation Orbs with braided dialogue wave bridges
//  4. Speaking (staccato calligraphic shockwaves + live voice oscilloscope) vs.
//     Singing (full-screen harmonic aurora curtains & musical staves)
//  5. Music Mode (Cymatic Chladni standing-wave mandalas + mirrored FFT spectrum horizon)
//  6. Tone-driven color grading & atmospheric particles (rising embers, falling indigo rain, etc.)

import {
  TONE_PROFILES,
  SPEAKER_TOPOLOGIES,
  TOPIC_LEXICONS,
  VOCAL_MODES,
  DEFAULT_DECISION_STATE,
} from "./ascii-config.js";

// ── Fast, NaN-proof 2D Gradient Noise ─────────────────────────────────────
const PERM = new Uint8Array(512);
const GRADX = new Float32Array(256);
const GRADY = new Float32Array(256);
{
  let seed = 42;
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
  for (let i = 0; i < 256; i++) {
    const a = (i / 256) * Math.PI * 2;
    GRADX[i] = Math.cos(a);
    GRADY[i] = Math.sin(a);
  }
}

function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function noise2D(x, y) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const X = xi & 255;
  const Y = yi & 255;
  const xf = x - xi;
  const yf = y - yi;
  const u = fade(xf);
  const v = fade(yf);

  const aa = PERM[(PERM[X] + Y) & 255];
  const ab = PERM[(PERM[X] + Y + 1) & 255];
  const ba = PERM[(PERM[(X + 1) & 255] + Y) & 255];
  const bb = PERM[(PERM[(X + 1) & 255] + Y + 1) & 255];

  const gAA = GRADX[aa] * xf + GRADY[aa] * yf;
  const gBA = GRADX[ba] * (xf - 1) + GRADY[ba] * yf;
  const gAB = GRADX[ab] * xf + GRADY[ab] * (yf - 1);
  const gBB = GRADX[bb] * (xf - 1) + GRADY[bb] * (yf - 1);

  const x1 = gAA + u * (gBA - gAA);
  const x2 = gAB + u * (gBB - gAB);
  return x1 + v * (x2 - x1);
}

function fbm2D(x, y, t) {
  return (
    0.58 * noise2D(x + t * 0.3, y - t * 0.22) +
    0.28 * noise2D(x * 2.1 - t * 0.45, y * 2.1 + t * 0.35) +
    0.14 * noise2D(x * 4.2 + t * 0.6, y * 4.2 - t * 0.5)
  );
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Directional calligraphy glyphs for velocity vectors
const DIR_GLYPHS = ["─", "╲", "│", "╱", "─", "╲", "│", "╱"];

// Subtle semantic micro-tokens that ride the fluid crests for each topic
const TOPIC_STAMPS = {
  technology_science: [["0101"], ["λ=>"], ["∑(x)"], ["//AI"], ["<fn>"], ["0x7F"]],
  nature_cosmos: [["✦⋆✦"], ["☼"], ["☽⋆"], ["≈≋≈"], ["❀"], ["★"]],
  art_music_culture: [["♪♫"], ["♫♬"], ["◈◆◈"], ["✦"], ["◎"], ["❖"]],
  love_human_connection: [["♡"], ["♥"], ["∞"], ["✧♡✧"], ["⋈"]],
  business_society: [["§"], ["≡≡"], ["↗"], ["▣▤"], ["+%"]],
  adventure_play: [["⚡"], ["★"], ["▲▼"], ["≫≫"], ["◈"]],
  abstract_unintelligible: [[":::"], ["///"], ["···"], ["==="]],
};

export class FluidAsciiEngine {
  constructor({ canvas, onTelemetry }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.onTelemetry = onTelemetry;

    this.theme = "dark";
    this.cellW = 11;
    this.cellH = 18;
    this.cols = 0;
    this.rows = 0;

    // Fluid grid buffers
    this.vx = null;
    this.vy = null;
    this.density = null;
    this.density0 = null;
    this.tempField = null;

    // Floating multi-line ASCII stamps & shockwave ripples
    this.stamps = [];
    this.ripples = [];

    // Audio analyser & real-time acoustic features
    this.analyser = null;
    this.freqBuf = null;
    this.timeBuf = null;
    this.waveSample = new Float32Array(128);
    this.specSample = new Float32Array(64);
    this.rms = 0;
    this.peakRms = 0.06;
    this.smoothRms = 0.32;
    this.bass = 0.24;
    this.mid = 0.28;
    this.treble = 0.18;
    this.centroid = 0.42;
    this.prevEnergy = 0;
    this.onsetCooldown = 0;
    this.synthPreview = false;

    // Decisions state
    this.state = { ...DEFAULT_DECISION_STATE };
    this.toneProbs = { calm_serene: 1 };

    // Smoothly interpolated simulation parameters
    this.sim = {
      buoyancy: -0.06,
      vorticity: 0.95,
      dissipation: 0.965,
      curlFreq: 2.0,
      curlSpeed: 0.75,
      arousal: 1.6,
      musicWeight: 0.12,
      ribbonStrength: 0.25,
      packetBurst: 0.8,
      gridQuantize: 0.1,
      chladniN: 3.0,
      chladniM: 5.0,
      targetChladniN: 3.0,
      targetChladniM: 5.0,
      palette: TONE_PROFILES.calm_serene.darkPalette.map((c) => [...c]),
    };

    // Pointer interaction
    this.pointer = { x: -1, y: -1, vx: 0, vy: 0, down: false, active: false };
    this.time = 0;
    this.paused = false;
    this.rafId = 0;

    this._initEvents();
    this.resize();
    this._observerSetup();
  }

  _observerSetup() {
    new ResizeObserver(() => this.resize()).observe(this.canvas);
    window.addEventListener("resize", () => this.resize());
  }

  _initEvents() {
    const toGrid = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const w = rect.width || window.innerWidth || 1;
      const h = rect.height || window.innerHeight || 1;
      const x = clamp(((e.clientX - rect.left) / w) * this.cols, 0, this.cols - 1);
      const y = clamp(((e.clientY - rect.top) / h) * this.rows, 0, this.rows - 1);
      return { x, y };
    };

    window.addEventListener("pointermove", (e) => {
      const { x, y } = toGrid(e);
      if (this.pointer.active) {
        const dvx = clamp(x - this.pointer.x, -4, 4);
        const dvy = clamp(y - this.pointer.y, -4, 4);
        this.pointer.vx = dvx;
        this.pointer.vy = dvy;
        this.injectForce(x, y, dvx * 0.65, dvy * 0.65, 0.95, 5.0);
      }
      this.pointer.x = x;
      this.pointer.y = y;
      this.pointer.active = true;
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      const { x, y } = toGrid(e);
      this.pointer.x = x;
      this.pointer.y = y;
      this.pointer.down = true;
      this.pointer.active = true;
      this.spawnRipple(x, y, 1.35, this.state.vocal_mode === "rhythmic_rap_chant" ? "diamond" : "circle");
      this.spawnTopicStamp(x, y);
    });

    window.addEventListener("pointerup", () => {
      this.pointer.down = false;
    });
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.clientWidth || window.innerWidth || 1280;
    const h = this.canvas.clientHeight || window.innerHeight || 800;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const compact = w < 640;
    this.cellW = compact ? 9.5 : 11;
    this.cellH = compact ? 15.5 : 18;

    const newCols = Math.max(36, Math.floor(w / this.cellW));
    const newRows = Math.max(22, Math.floor(h / this.cellH));

    if (newCols !== this.cols || newRows !== this.rows) {
      this.cols = newCols;
      this.rows = newRows;
      const n = newCols * newRows;
      this.vx = new Float32Array(n);
      this.vy = new Float32Array(n);
      this.density = new Float32Array(n);
      this.density0 = new Float32Array(n);
      this.tempField = new Float32Array(n);
    }
  }

  setTheme(theme) {
    this.theme = theme === "light" ? "light" : "dark";
  }

  setSynthPreview(enabled) {
    this.synthPreview = Boolean(enabled);
  }

  attachAnalyser(analyser) {
    this.analyser = analyser;
    this.freqBuf = new Uint8Array(analyser.frequencyBinCount);
    this.timeBuf = new Float32Array(analyser.fftSize);
  }

  detachAnalyser() {
    this.analyser = null;
    this.rms = 0;
  }

  setLevel(rms) {
    if (Number.isFinite(rms)) this.rms = rms;
  }

  updateDecisions(answers) {
    if (!answers) return;

    if (answers.vocal_tone?.choice) {
      this.state.vocal_tone = answers.vocal_tone.choice;
      this.toneProbs = answers.vocal_tone.probabilities || { [answers.vocal_tone.choice]: 1 };
    }
    if (typeof answers.tone_arousal?.score === "number" && Number.isFinite(answers.tone_arousal.score)) {
      this.state.tone_arousal = answers.tone_arousal.score;
    }
    if (answers.speaker_count?.choice) {
      this.state.speaker_count = answers.speaker_count.choice;
    }
    if (answers.spoken_topic?.choice) {
      const prevTopic = this.state.spoken_topic;
      this.state.spoken_topic = answers.spoken_topic.choice;
      if (prevTopic !== this.state.spoken_topic) {
        for (let i = 0; i < 3; i++) {
          this.spawnTopicStamp(
            this.cols * (0.2 + Math.random() * 0.6),
            this.rows * (0.25 + Math.random() * 0.5),
          );
        }
      }
    }
    if (typeof answers.is_music?.noul === "number" && Number.isFinite(answers.is_music.noul)) {
      this.state.is_music = answers.is_music.noul;
    }
    if (answers.vocal_mode?.choice) {
      this.state.vocal_mode = answers.vocal_mode.choice;
    }
  }

  setDimensionOverride(key, value) {
    this.state[key] = value;
    if (key === "vocal_tone") {
      this.toneProbs = { [value]: 1 };
    }
    if (key === "spoken_topic") {
      this.stamps = [];
      for (let i = 0; i < 4; i++) {
        this.spawnTopicStamp(
          this.cols * (0.18 + Math.random() * 0.64),
          this.rows * (0.22 + Math.random() * 0.56),
        );
      }
    }
    this.spawnRipple(
      this.cols * 0.5,
      this.rows * 0.5,
      1.25,
      this.state.vocal_mode === "rhythmic_rap_chant" ? "diamond" : "circle",
    );
  }

  injectForce(gx, gy, fx, fy, ink = 0.85, radius = 4.2) {
    if (!Number.isFinite(gx) || !Number.isFinite(gy)) return;
    const { cols, rows, vx, vy, density, tempField } = this;
    const r2 = radius * radius;
    const x0 = Math.max(1, Math.floor(gx - radius));
    const x1 = Math.min(cols - 2, Math.ceil(gx + radius));
    const y0 = Math.max(1, Math.floor(gy - radius));
    const y1 = Math.min(rows - 2, Math.ceil(gy + radius));

    const cfx = clamp(fx || 0, -2.0, 2.0);
    const cfy = clamp(fy || 0, -2.0, 2.0);

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - gx;
        const dy = y - gy;
        const d2 = dx * dx + dy * dy;
        if (d2 <= r2) {
          const falloff = Math.exp(-d2 / (r2 * 0.5));
          const idx = y * cols + x;
          vx[idx] = clamp(vx[idx] + cfx * falloff, -2.2, 2.2);
          vy[idx] = clamp(vy[idx] + cfy * falloff, -2.2, 2.2);
          density[idx] = clamp(density[idx] + ink * falloff, 0, 1.5);
          tempField[idx] = clamp(tempField[idx] + 0.55 * falloff, 0, 1);
        }
      }
    }
  }

  spawnRipple(x, y, strength = 1.0, shape = "circle") {
    if (this.ripples.length > 10) this.ripples.shift();
    this.ripples.push({
      x,
      y,
      r: 1.5,
      maxR: Math.max(this.cols, this.rows) * (0.38 + strength * 0.22),
      speed: 0.55 + strength * 0.28,
      strength,
      shape,
    });
  }

  spawnTopicStamp(x, y) {
    const bank = TOPIC_STAMPS[this.state.spoken_topic] || TOPIC_STAMPS.abstract_unintelligible;
    if (!bank?.length) return;
    if (this.stamps.length > 10) this.stamps.shift();
    const lines = bank[Math.floor(Math.random() * bank.length)];
    this.stamps.push({
      lines,
      x,
      y,
      vx: (Math.random() - 0.5) * 0.18,
      vy: (Math.random() - 0.5) * 0.18,
      life: 1.0,
      decay: 0.004 + Math.random() * 0.004,
    });
  }

  _updateAudioFeatures(dt) {
    if (this.analyser && this.freqBuf && this.timeBuf) {
      this.analyser.getByteFrequencyData(this.freqBuf);
      this.analyser.getFloatTimeDomainData(this.timeBuf);

      const stepT = Math.max(1, Math.floor(this.timeBuf.length / this.waveSample.length));
      let timeEnergy = 0;
      for (let i = 0; i < this.waveSample.length; i++) {
        const raw = this.timeBuf[i * stepT];
        const s = Number.isFinite(raw) ? raw : 0;
        this.waveSample[i] = s;
        timeEnergy += s * s;
      }
      const liveRms = Math.max(this.rms, Math.sqrt(timeEnergy / this.waveSample.length));
      this.peakRms = Math.max(0.03, this.peakRms * 0.996, liveRms);
      const normRms = clamp(liveRms / (this.peakRms * 0.8), 0, 1);

      const n = this.freqBuf.length;
      let bassSum = 0;
      let midSum = 0;
      let trebSum = 0;
      let weightedBin = 0;
      let totalMag = 0;

      const bassEnd = Math.max(4, Math.floor(n * 0.04));
      const midEnd = Math.floor(n * 0.28);
      const trebEnd = Math.floor(n * 0.72);

      for (let i = 1; i < trebEnd; i++) {
        const v = (this.freqBuf[i] || 0) / 255;
        if (i < bassEnd) bassSum += v;
        else if (i < midEnd) midSum += v;
        else trebSum += v;
        weightedBin += i * v;
        totalMag += v;
      }

      for (let i = 0; i < this.specSample.length; i++) {
        const bin = Math.min(n - 1, Math.floor(Math.pow(i / this.specSample.length, 1.5) * (trebEnd * 0.55)));
        this.specSample[i] = (this.freqBuf[bin] || 0) / 255;
      }

      const rawBass = clamp((bassSum / bassEnd) * 1.6, 0, 1);
      const rawMid = clamp((midSum / Math.max(1, midEnd - bassEnd)) * 2.1, 0, 1);
      const rawTreb = clamp((trebSum / Math.max(1, trebEnd - midEnd)) * 2.8, 0, 1);
      const rawCentroid = totalMag > 0.01 ? clamp(weightedBin / (totalMag * (trebEnd * 0.4)), 0, 1) : 0.42;

      this.bass += (rawBass - this.bass) * 0.35;
      this.mid += (rawMid - this.mid) * 0.32;
      this.treble += (rawTreb - this.treble) * 0.35;
      this.centroid += (rawCentroid - this.centroid) * 0.2;
      this.smoothRms += (Math.max(0.22, normRms) - this.smoothRms) * 0.3;
    } else if (this.synthPreview) {
      const arousalNorm = clamp((this.state.tone_arousal ?? 1.6) / 4, 0, 1);
      const music = clamp(this.state.is_music ?? 0, 0, 1);
      const beat = Math.pow(Math.max(0, Math.sin(this.time * (3.4 + arousalNorm * 2.5))), 5);
      const phrase = 0.5 + 0.5 * Math.sin(this.time * 1.6) * Math.cos(this.time * 0.7);

      this.bass = 0.3 + beat * (0.48 + music * 0.3) + arousalNorm * 0.15;
      this.mid = 0.34 + phrase * (0.45 + arousalNorm * 0.25);
      this.treble = 0.22 + 0.28 * Math.abs(Math.sin(this.time * 4.9)) + music * 0.22;
      this.centroid = 0.38 + 0.32 * Math.sin(this.time * 0.95);
      this.smoothRms = 0.46 + phrase * 0.35 + beat * 0.22;

      for (let i = 0; i < this.waveSample.length; i++) {
        const u = i / this.waveSample.length;
        this.waveSample[i] =
          Math.sin(u * Math.PI * 6 + this.time * 8) * 0.45 * this.smoothRms +
          Math.cos(u * Math.PI * 14 - this.time * 5) * 0.25 * this.mid;
      }
      for (let i = 0; i < this.specSample.length; i++) {
        const u = i / this.specSample.length;
        this.specSample[i] = Math.max(0.12, (1 - u * 0.55) * (0.35 + 0.55 * Math.sin(u * 10 - this.time * 4) ** 2));
      }
    } else {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 1.15);
      this.bass = 0.22 + 0.15 * pulse;
      this.mid = 0.26 + 0.16 * Math.cos(this.time * 0.9);
      this.treble = 0.16 + 0.1 * Math.sin(this.time * 1.7);
      this.smoothRms = 0.34 + 0.14 * pulse;
      this.centroid = 0.44 + 0.18 * Math.sin(this.time * 0.45);
      for (let i = 0; i < this.waveSample.length; i++) {
        const u = i / this.waveSample.length;
        this.waveSample[i] = Math.sin(u * Math.PI * 4 + this.time * 2.5) * 0.25;
      }
      for (let i = 0; i < this.specSample.length; i++) {
        const u = i / this.specSample.length;
        this.specSample[i] = 0.2 + 0.22 * Math.sin(u * 8 + this.time * 1.8) ** 2;
      }
    }

    const energy = this.bass * 0.45 + this.mid * 0.4 + this.treble * 0.15;
    const flux = Math.max(0, energy - this.prevEnergy);
    this.prevEnergy = energy * 0.82 + this.prevEnergy * 0.18;
    this.onsetCooldown = Math.max(0, this.onsetCooldown - dt);

    if (flux > 0.06 && this.onsetCooldown <= 0) {
      this.onsetCooldown = 0.2;
      this._onAcousticOnset(flux);
    }
  }

  _onAcousticOnset(flux) {
    const mode = VOCAL_MODES[this.state.vocal_mode] || VOCAL_MODES.speaking;
    const shape = this.state.vocal_mode === "rhythmic_rap_chant" ? "diamond" : "circle";

    if (this.sim.musicWeight > 0.25) {
      const harmonics = [
        [2, 3],
        [3, 5],
        [4, 7],
        [5, 8],
        [2, 5],
        [3, 7],
      ];
      const pick = harmonics[Math.floor(Math.random() * harmonics.length)];
      this.sim.targetChladniN = pick[0] + this.centroid * 2;
      this.sim.targetChladniM = pick[1] + this.bass * 2;
    }

    const speakers = this._getSpeakerPositions();
    const target = speakers[Math.floor(Math.random() * speakers.length)] || {
      x: this.cols * 0.5,
      y: this.rows * 0.5,
    };
    this.spawnRipple(target.x, target.y, Math.min(1.4, 0.65 + flux * 3.5 * mode.packetBurst), shape);
    if (Math.random() < 0.55) {
      this.spawnTopicStamp(target.x + (Math.random() - 0.5) * 14, target.y + (Math.random() - 0.5) * 8);
    }
  }

  _interpolateParameters() {
    const paletteKey = this.theme === "light" ? "lightPalette" : "darkPalette";
    let buoyancy = 0;
    let vorticity = 0;
    let dissipation = 0;
    let curlFreq = 0;
    let curlSpeed = 0;
    let totalW = 0;
    const blendedPalette = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ];

    const probs =
      this.toneProbs && Object.keys(this.toneProbs).length
        ? this.toneProbs
        : { [this.state.vocal_tone]: 1 };

    for (const [toneKey, weight] of Object.entries(probs)) {
      const prof = TONE_PROFILES[toneKey];
      const w = Number(weight);
      if (!prof || !Number.isFinite(w) || w <= 0) continue;
      totalW += w;
      buoyancy += prof.buoyancy * w;
      vorticity += prof.vorticity * w;
      dissipation += prof.dissipation * w;
      curlFreq += prof.curlFreq * w;
      curlSpeed += prof.curlSpeed * w;
      const pal = prof[paletteKey];
      for (let s = 0; s < 4; s++) {
        blendedPalette[s][0] += pal[s][0] * w;
        blendedPalette[s][1] += pal[s][1] * w;
        blendedPalette[s][2] += pal[s][2] * w;
      }
    }

    if (totalW > 0) {
      buoyancy /= totalW;
      vorticity /= totalW;
      dissipation /= totalW;
      curlFreq /= totalW;
      curlSpeed /= totalW;
      for (let s = 0; s < 4; s++) {
        blendedPalette[s][0] /= totalW;
        blendedPalette[s][1] /= totalW;
        blendedPalette[s][2] /= totalW;
      }
    } else {
      const fallback = TONE_PROFILES.calm_serene[paletteKey];
      for (let s = 0; s < 4; s++) {
        blendedPalette[s][0] = fallback[s][0];
        blendedPalette[s][1] = fallback[s][1];
        blendedPalette[s][2] = fallback[s][2];
      }
    }

    const lerp = 0.09;
    this.sim.buoyancy += (buoyancy - this.sim.buoyancy) * lerp;
    this.sim.vorticity += (vorticity - this.sim.vorticity) * lerp;
    this.sim.dissipation += (dissipation - this.sim.dissipation) * lerp;
    this.sim.curlFreq += (curlFreq - this.sim.curlFreq) * lerp;
    this.sim.curlSpeed += (curlSpeed - this.sim.curlSpeed) * lerp;
    this.sim.arousal += ((this.state.tone_arousal ?? 1.6) - this.sim.arousal) * lerp;
    this.sim.musicWeight += ((this.state.is_music ?? 0) - this.sim.musicWeight) * lerp;

    const vMode = VOCAL_MODES[this.state.vocal_mode] || VOCAL_MODES.speaking;
    this.sim.ribbonStrength += (vMode.ribbonStrength - this.sim.ribbonStrength) * lerp;
    this.sim.packetBurst += (vMode.packetBurst - this.sim.packetBurst) * lerp;

    const topic = TOPIC_LEXICONS[this.state.spoken_topic] || TOPIC_LEXICONS.abstract_unintelligible;
    this.sim.gridQuantize += (topic.gridQuantize - this.sim.gridQuantize) * lerp;

    this.sim.chladniN += (this.sim.targetChladniN - this.sim.chladniN) * 0.05;
    this.sim.chladniM += (this.sim.targetChladniM - this.sim.chladniM) * 0.05;

    for (let s = 0; s < 4; s++) {
      for (let c = 0; c < 3; c++) {
        this.sim.palette[s][c] += (blendedPalette[s][c] - this.sim.palette[s][c]) * 0.12;
      }
    }
  }

  _getSpeakerPositions() {
    const topo = SPEAKER_TOPOLOGIES[this.state.speaker_count] || SPEAKER_TOPOLOGIES.one_speaker;
    const count = topo.count;
    const cx = this.cols * 0.5;
    const cy = this.rows * 0.48;
    if (count === 0) return [];

    const rx = this.cols * topo.radiusFactor;
    const ry = this.rows * topo.radiusFactor;
    const baseAngle = this.time * topo.orbitSpeed;
    const nodes = [];

    for (let i = 0; i < count; i++) {
      const a = baseAngle + (i * Math.PI * 2) / count;
      const wobble = Math.sin(this.time * 1.2 + i * 2.1) * 0.14;
      const rScale = count === 6 && i >= 3 ? 0.55 : 1.0;
      const x = cx + Math.cos(a + wobble) * rx * rScale;
      const y = cy + Math.sin(a - wobble) * ry * rScale;
      nodes.push({ x, y, index: i, spin: i % 2 === 0 ? 1 : -1 });
    }
    return nodes;
  }

  /**
   * Evaluates the topic-driven central 3D/2D sculptural ASCII field at normalized coordinates (nx, ny)
   * where nx is aspect-corrected [-aspect..aspect] and ny is [-1..1].
   */
  _evaluateTopicSculpture(nx, ny) {
    const topic = this.state.spoken_topic;
    const t = this.time;
    const pulse = 1 + this.bass * 0.25 + this.smoothRms * 0.2;
    const r = Math.hypot(nx, ny);
    const a = Math.atan2(ny, nx);

    if (topic === "technology_science") {
      // Rotating 3D Torus + Isometric Circuit Lattice + Double Helix
      const rotA = a + t * 0.7;
      const torusR = 0.52 * pulse;
      const tubeR = 0.16 + 0.05 * Math.cos(rotA * 6 - t * 3);
      const distTorus = Math.abs(r - torusR);
      const torus = Math.max(0, 1 - distTorus / tubeR) * (0.65 + 0.35 * Math.cos(rotA * 4 + t * 2));
      // Orthogonal circuit traces
      const gridX = Math.abs(Math.sin((nx * 6 + t * 0.4) * Math.PI));
      const gridY = Math.abs(Math.sin((ny * 6 - t * 0.4) * Math.PI));
      const circuit = (gridX > 0.94 || gridY > 0.94 ? 0.42 : 0) * Math.exp(-r * 0.8);
      return torus * 0.85 + circuit;
    }

    if (topic === "nature_cosmos") {
      // Spiral Galaxy / Blooming Botanical Lotus + Ocean Swell Horizon
      const arms = 5;
      const spiral = Math.cos(arms * a - r * 11 + t * 1.8);
      const bloom = Math.cos(8 * a + t * 0.9) * 0.12;
      const core = Math.exp(-r * 1.45) * (0.55 + 0.45 * spiral);
      const petalRing = Math.max(0, 1 - Math.abs(r - (0.48 * pulse + bloom)) / 0.14) * 0.75;
      const oceanSwell =
        ny > 0.2
          ? Math.max(0, Math.sin(ny * 18 + Math.sin(nx * 4 + t * 2) * 2.5 - t * 3)) * 0.45 * (ny - 0.2)
          : 0;
      return core + petalRing + oceanSwell;
    }

    if (topic === "art_music_culture") {
      // Rhodonea Harmonic Rose Curve + Concentric Vinyl Grooves
      const k = 4 + Math.floor(this.centroid * 3);
      const roseR = (0.62 * pulse) * Math.abs(Math.cos(k * a + t * 0.8));
      const roseGlow = Math.max(0, 1 - Math.abs(r - roseR) / 0.12) * 0.85;
      const vinylGrooves = Math.exp(-r * 1.2) * (0.5 + 0.5 * Math.sin(r * 36 - t * 6)) * 0.45;
      return roseGlow + vinylGrooves;
    }

    if (topic === "love_human_connection") {
      // Parametric Heart Sculpture + Twin-Lobe Lemniscate Infinity Field
      const hx = nx * 1.35;
      const hy = -ny * 1.35 + 0.18;
      // Heart implicit curve: (x^2 + y^2 - a)^3 - x^2 * y^3 = 0
      const hScale = 0.45 * pulse;
      const heartVal = Math.pow(hx * hx + hy * hy - hScale, 3) - hx * hx * Math.pow(hy, 3) * 1.8;
      const heartRidge = Math.max(0, 1 - Math.abs(heartVal) * 4.5) * 0.9;
      const heartFill = heartVal < 0 ? 0.45 * (0.6 + 0.4 * Math.sin(r * 18 - t * 4)) : 0;
      return heartRidge + heartFill;
    }

    if (topic === "business_society") {
      // Rotating 3D Geodesic Wireframe Sphere + Architectural Columns
      const sphereR = 0.62 * pulse;
      if (r < sphereR) {
        const z = Math.sqrt(Math.max(0, sphereR * sphereR - r * r));
        const lon = Math.atan2(nx, z) + t * 0.8;
        const lat = Math.asin(clamp(ny / sphereR, -1, 1));
        const wireLon = Math.abs(Math.sin(lon * 8)) > 0.9 ? 0.75 : 0;
        const wireLat = Math.abs(Math.sin(lat * 6)) > 0.9 ? 0.75 : 0;
        const rim = Math.pow(r / sphereR, 2) * 0.55;
        return Math.max(wireLon, wireLat) + rim;
      }
      // Skyline data columns outside sphere
      const colIdx = Math.floor((nx + 2) * 8) & 63;
      const colH = 0.85 - this.specSample[colIdx] * 0.9;
      return ny > colH ? 0.48 : 0;
    }

    if (topic === "adventure_play") {
      // Dynamic Star Polyhedron + Warp Tunnel Rays
      const starPoints = 5;
      const starWave = 0.42 * pulse + 0.18 * Math.cos(starPoints * a - t * 2.2);
      const starEdge = Math.max(0, 1 - Math.abs(r - starWave) / 0.11) * 0.9;
      const warpRays = Math.pow(Math.max(0, Math.cos(12 * a + Math.sin(r * 6 - t * 3))), 6) * Math.exp(-r * 0.6) * 0.55;
      return starEdge + warpRays;
    }

    // Default (abstract_unintelligible): 3D Raymarched Ferrofluid Metaball / Cymatic Mandala
    const m1x = 0.28 * Math.cos(t * 1.1);
    const m1y = 0.22 * Math.sin(t * 1.4);
    const m2x = -0.28 * Math.cos(t * 0.9);
    const m2y = -0.22 * Math.sin(t * 1.2);
    const d1 = Math.hypot(nx - m1x, ny - m1y) + 0.05;
    const d2 = Math.hypot(nx - m2x, ny - m2y) + 0.05;
    const d3 = Math.hypot(nx, ny) + 0.05;
    const meta = (0.14 * pulse) / d1 + (0.14 * pulse) / d2 + (0.18 * pulse) / d3;
    const iso = Math.sin(meta * 4.5 - t * 3) * 0.5 + 0.5;
    return clamp((meta - 0.45) * 0.85 * iso, 0, 1);
  }

  _stepFluid() {
    const { cols, rows, vx, vy, density, density0, tempField } = this;
    const arousalFactor = 0.65 + (this.sim.arousal / 4) * 1.1;
    const vMode = VOCAL_MODES[this.state.vocal_mode] || VOCAL_MODES.speaking;
    const freqX = this.sim.curlFreq / cols;
    const freqY = this.sim.curlFreq / rows;
    const curlTime = this.time * this.sim.curlSpeed;

    // 1. Unconditionally stable curl-noise velocity update (strictly clamped to [-2.2, 2.2])
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        const eps = 0.1;
        const sx = x * freqX * 2.4;
        const sy = y * freqY * 2.4;
        const n1 = noise2D(sx, sy + eps + curlTime);
        const n2 = noise2D(sx, sy - eps + curlTime);
        const n3 = noise2D(sx + eps, sy - curlTime * 0.7);
        const n4 = noise2D(sx - eps, sy - curlTime * 0.7);
        let cx = (n1 - n2) / (2 * eps);
        let cy = -(n3 - n4) / (2 * eps);

        if (this.sim.gridQuantize > 0.2) {
          const angle = Math.atan2(cy, cx);
          const snapAngle = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
          const mag = Math.hypot(cx, cy);
          cx = cx * (1 - this.sim.gridQuantize) + Math.cos(snapAngle) * mag * this.sim.gridQuantize;
          cy = cy * (1 - this.sim.gridQuantize) + Math.sin(snapAngle) * mag * this.sim.gridQuantize;
        }

        const buoyY = this.sim.buoyancy * 0.22 * arousalFactor;
        vx[idx] = clamp(vx[idx] * 0.88 + cx * 0.18 * arousalFactor, -2.2, 2.2);
        vy[idx] = clamp(vy[idx] * 0.88 + (cy * 0.18 + buoyY) * arousalFactor, -2.2, 2.2);
      }
    }

    // 2. Speaker Attractor Topology Force Injection
    const speakers = this._getSpeakerPositions();
    for (let i = 0; i < speakers.length; i++) {
      const sp = speakers[i];
      const nextSp = speakers[(i + 1) % speakers.length];
      let dirX = 0;
      let dirY = 0;
      if (speakers.length === 1) {
        const a = this.time * 2.2;
        dirX = Math.cos(a) * (0.7 + this.smoothRms * 1.1);
        dirY = Math.sin(a) * (0.7 + this.smoothRms * 1.1);
      } else {
        const dx = nextSp.x - sp.x;
        const dy = nextSp.y - sp.y;
        const d = Math.hypot(dx, dy) + 1e-4;
        const pulse = Math.sin(this.time * 3.4 + i * 1.7);
        dirX = (dx / d) * (0.7 + 0.45 * pulse) * (0.65 + this.smoothRms * 1.2);
        dirY = (dy / d) * (0.7 + 0.45 * pulse) * (0.65 + this.smoothRms * 1.2);
      }
      this.injectForce(
        sp.x,
        sp.y,
        dirX * arousalFactor,
        dirY * arousalFactor,
        0.65 + this.smoothRms * 0.85,
        speakers.length > 3 ? 3.8 : 5.2,
      );
    }

    // 3. Expanding Shockwave Ripples
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const rp = this.ripples[i];
      rp.r += rp.speed * (0.85 + arousalFactor * 0.35);
      const life = 1 - rp.r / rp.maxR;
      if (life <= 0) {
        this.ripples.splice(i, 1);
        continue;
      }
      const samples = Math.max(36, Math.floor(rp.r * 6));
      for (let s = 0; s < samples; s++) {
        const a = (s / samples) * Math.PI * 2;
        let rx, ry;
        if (rp.shape === "diamond") {
          const ca = Math.cos(a);
          const sa = Math.sin(a);
          const l1 = Math.abs(ca) + Math.abs(sa);
          rx = rp.x + (ca / l1) * rp.r;
          ry = rp.y + (sa / l1) * rp.r;
        } else {
          rx = rp.x + Math.cos(a) * rp.r;
          ry = rp.y + Math.sin(a) * rp.r;
        }
        const ix = Math.round(rx);
        const iy = Math.round(ry);
        if (ix >= 0 && ix < cols && iy >= 0 && iy < rows) {
          const idx = iy * cols + ix;
          density[idx] = clamp(density[idx] + 0.55 * life * rp.strength, 0, 1.5);
          vx[idx] = clamp(vx[idx] + Math.cos(a) * 0.25 * life * rp.strength, -2.2, 2.2);
          vy[idx] = clamp(vy[idx] + Math.sin(a) * 0.25 * life * rp.strength, -2.2, 2.2);
          tempField[idx] = clamp(tempField[idx] + 0.5 * life, 0, 1);
        }
      }
    }

    // 4. Semi-Lagrangian Advection across all cells
    density0.set(density);
    const decay = clamp(this.sim.dissipation * 0.5 + vMode.persistence * 0.5, 0.9, 0.988);

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        const bx = clamp(x - vx[idx] * 1.25, 0, cols - 1.001);
        const by = clamp(y - vy[idx] * 1.25, 0, rows - 1.001);

        const x0 = Math.floor(bx);
        const y0 = Math.floor(by);
        const sx = bx - x0;
        const sy = by - y0;

        const i00 = y0 * cols + x0;
        const i10 = i00 + 1;
        const i01 = i00 + cols;
        const i11 = i01 + 1;

        const advected =
          (1 - sx) * ((1 - sy) * density0[i00] + sy * density0[i01]) +
          sx * ((1 - sy) * density0[i10] + sy * density0[i11]);

        density[idx] = Number.isFinite(advected) ? advected * decay : 0;
        tempField[idx] = Number.isFinite(tempField[idx]) ? tempField[idx] * 0.955 : 0;
      }
    }

    // 5. Update floating multi-line ASCII stamps
    if (this.stamps.length < 4 && Math.random() < 0.06) {
      this.spawnTopicStamp(cols * (0.18 + Math.random() * 0.64), rows * (0.22 + Math.random() * 0.56));
    }
    for (let i = this.stamps.length - 1; i >= 0; i--) {
      const st = this.stamps[i];
      const ix = clamp(Math.floor(st.x), 0, cols - 1);
      const iy = clamp(Math.floor(st.y), 0, rows - 1);
      const idx = iy * cols + ix;
      st.x += st.vx + vx[idx] * 0.45;
      st.y += st.vy + vy[idx] * 0.45 + this.sim.buoyancy * 0.12;
      st.life -= st.decay;
      if (st.life <= 0 || st.x < 2 || st.x >= cols - 8 || st.y < 2 || st.y >= rows - 4) {
        this.stamps.splice(i, 1);
      }
    }
  }

  _sampleColor(intensity, temp) {
    const pal = this.sim.palette;
    const t = clamp(intensity * 0.82 + temp * 0.28, 0, 1);
    const scaled = t * 3;
    const idx = Math.min(2, Math.floor(scaled));
    const frac = scaled - idx;
    const c0 = pal[idx];
    const c1 = pal[idx + 1];
    const r = Math.round(c0[0] + (c1[0] - c0[0]) * frac);
    const g = Math.round(c0[1] + (c1[1] - c0[1]) * frac);
    const b = Math.round(c0[2] + (c1[2] - c0[2]) * frac);
    return `rgb(${r},${g},${b})`;
  }

  _render() {
    const { ctx, cols, rows, cellW, cellH, density, tempField, vx, vy } = this;
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;

    ctx.fillStyle = this.theme === "light" ? "#f6f3ec" : "#07080c";
    ctx.fillRect(0, 0, w, h);

    const topic = TOPIC_LEXICONS[this.state.spoken_topic] || TOPIC_LEXICONS.abstract_unintelligible;
    const vMode = VOCAL_MODES[this.state.vocal_mode] || VOCAL_MODES.speaking;
    const glyphs = Array.from(topic.ramp);
    const rampMax = glyphs.length - 1;

    const speakers = this._getSpeakerPositions();
    const arousalNorm = clamp((this.sim.arousal ?? 1.6) / 4, 0, 1);
    const mw = clamp(this.sim.musicWeight, 0, 1);
    const rs = clamp(this.sim.ribbonStrength, 0, 1);
    const chladniN = this.sim.chladniN;
    const chladniM = this.sim.chladniM;
    const pitchCenterY = rows * (0.62 - this.centroid * 0.28);
    const aspect = (cols * cellW) / Math.max(1, rows * cellH);

    ctx.font = `600 ${Math.round(cellH * 0.78)}px "JetBrains Mono", ui-monospace, monospace`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    const isSomber = this.state.vocal_tone === "melancholic_somber";
    const isWarm = this.state.vocal_tone === "warm_joyful";

    for (let y = 0; y < rows; y++) {
      const py = y * cellH + cellH * 0.5;
      const ny = (y / rows) * 2 - 1; // [-1..1]

      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        const nxNorm = (x / cols) * 2 - 1; // [-1..1]
        const nx = nxNorm * aspect; // aspect-corrected X for circular sculptures

        // ── 1. Topic-Driven Central 3D/2D ASCII Sculpture ─────────────────
        const sculpture = this._evaluateTopicSculpture(nx, ny);

        // ── 2. Advected Fluid Wake + Curl Streamlines ─────────────────────
        const curlRaw = fbm2D(
          nxNorm * this.sim.curlFreq + vx[idx] * 0.4,
          ny * this.sim.curlFreq + vy[idx] * 0.4 + this.time * this.sim.buoyancy * 0.4,
          this.time * this.sim.curlSpeed * 0.5,
        );
        // Sculpted fluid: only positive curl ridges form silk filaments, leaving negative space around them
        const curlFilament = Math.pow(Math.max(0, curlRaw + 0.18), 1.8) * (0.38 + this.smoothRms * 0.35);
        let field = sculpture * 0.88 + density[idx] * 0.55 + curlFilament;
        let temp = tempField[idx] + sculpture * 0.45;

        // ── 3. Speaker Constellation Orbs & Dialogue Bridges ──────────────
        if (speakers.length > 0) {
          for (let s = 0; s < speakers.length; s++) {
            const sp = speakers[s];
            const dx = ((x - sp.x) / cols) * aspect * 2;
            const dy = ((y - sp.y) / rows) * 2;
            const dist = Math.hypot(dx, dy);
            const angle = Math.atan2(dy, dx);

            const waveIdx =
              Math.floor(((angle + Math.PI) / (Math.PI * 2)) * this.waveSample.length) &
              (this.waveSample.length - 1);
            const waveMod = this.waveSample[waveIdx] * (0.14 + this.smoothRms * 0.24);

            // Sculpted speaker halo & spiral arms
            const haloRadius = (speakers.length === 1 ? 0.38 : 0.24) + this.bass * 0.1 + waveMod;
            const ringDist = Math.abs(dist - haloRadius);
            if (ringDist < 0.09) {
              const glow = (1 - ringDist / 0.09) * (0.75 + this.smoothRms * 0.45);
              field += glow;
              temp += glow * 0.65;
            }

            // If 2+ speakers, draw braided dialogue wave bridge between speaker s and speaker s+1
            if (speakers.length >= 2) {
              const nextSp = speakers[(s + 1) % speakers.length];
              const vxSeg = nextSp.x - sp.x;
              const vySeg = nextSp.y - sp.y;
              const segLen2 = vxSeg * vxSeg + vySeg * vySeg + 1e-4;
              const proj = clamp(((x - sp.x) * vxSeg + (y - sp.y) * vySeg) / segLen2, 0, 1);
              const bx = sp.x + proj * vxSeg;
              const by =
                sp.y +
                proj * vySeg +
                Math.sin(proj * Math.PI * 6 - this.time * 8 + s) * (2.2 + this.smoothRms * 3.5);
              const dBridge = Math.hypot(x - bx, y - by);
              if (dBridge < 1.8) {
                const bGlow = (1 - dBridge / 1.8) * 0.65;
                field += bGlow;
                temp += bGlow * 0.5;
              }
            }
          }
        }

        // ── 4. Speaking vs. Singing Signature Forms ───────────────────────
        if (rs > 0.25) {
          // Singing / Humming: Sweeping Full-Screen Harmonic Aurora Ribbons
          for (let r = -2; r <= 2; r++) {
            const ribbonY =
              pitchCenterY +
              r * (rows * 0.11) +
              Math.sin(nxNorm * Math.PI * (2.0 + r * 0.4 + this.centroid * 2) - this.time * (2.2 + r * 0.35)) *
                rows *
                (0.07 + this.mid * 0.14);
            const distY = Math.abs(y - ribbonY);
            const thick = 1.4 + this.smoothRms * 2.2;
            if (distY < thick) {
              const k = 1 - distY / thick;
              field += k * k * rs * (0.65 + this.smoothRms * 0.45);
              temp += k * 0.55;
            }
          }
        } else {
          // Speaking / Rap: Live Oscilloscope Voice Waveform Contour
          const wIdx = Math.min(this.waveSample.length - 1, Math.floor((x / cols) * this.waveSample.length));
          const waveY = rows * 0.5 + this.waveSample[wIdx] * rows * (0.26 + arousalNorm * 0.22);
          const distWave = Math.abs(y - waveY);
          if (distWave < 2.0) {
            const wGlow = (1 - distWave / 2.0) * (0.58 + this.smoothRms * 0.55);
            field += wGlow;
            temp += wGlow * 0.5;
          }
        }

        // ── 5. Music Mode: Cymatic Chladni Mandala & Symphonic Horizon ────
        if (mw > 0.1) {
          const chladni =
            Math.cos(chladniN * Math.PI * nxNorm) * Math.cos(chladniM * Math.PI * ny) -
            Math.cos(chladniM * Math.PI * nxNorm) * Math.cos(chladniN * Math.PI * ny);
          const nodalRidge = Math.max(0, 1 - Math.abs(chladni) * 2.2);
          const musicVal = nodalRidge * mw * (0.55 + this.bass * 0.65);
          field += musicVal;
          temp += musicVal * 0.45;

          const sIdx = Math.min(
            this.specSample.length - 1,
            Math.floor(Math.abs(nxNorm) * (this.specSample.length - 1)),
          );
          const barH = this.specSample[sIdx] * rows * 0.2 * mw;
          const distEdge = Math.min(y, rows - 1 - y);
          if (distEdge < barH) {
            field += 0.52 * mw;
            temp += 0.4 * mw;
          }
        }

        // ── 6. Tone Atmospheric Effects (Melancholic Rain / Joyful Embers) ──
        if (isSomber) {
          const rain = Math.sin(x * 19.7 + Math.floor(y * 0.35 - this.time * 5.5)) > 0.96 ? 0.55 : 0;
          field += rain;
        } else if (isWarm) {
          const ember = Math.sin(x * 13.3 + Math.floor(y * 0.4 + this.time * 4.5)) > 0.965 ? 0.6 : 0;
          field += ember;
          temp += ember * 0.6;
        }

        // Soft exponential tone-mapping + subtle contour relief so sculptures show rich internal filigree
        // rather than saturating into flat solid blocks of '█'
        const rawField = Math.max(0, field);
        const toneMapped = 1 - Math.exp(-rawField * 1.25);
        const contourMod = 0.9 + 0.1 * Math.sin(rawField * 14 - this.time * 3);
        const val = clamp(toneMapped * contourMod, 0, 1);
        if (val < 0.19) continue;

        const speed = Math.hypot(vx[idx], vy[idx]);
        let ch;
        if (isSomber && val > 0.32 && val < 0.58 && (x + y) % 3 === 0) {
          ch = "│";
        } else if (vMode.directionalGlyphs && speed > 0.35 && val > 0.24 && val < 0.58) {
          const angle = Math.atan2(vy[idx], vx[idx]);
          const octant = Math.round(((angle + Math.PI) / (Math.PI * 2)) * 8) & 7;
          ch = DIR_GLYPHS[octant];
        } else {
          // Map [0.19..1.0] across the glyph ramp with a curve that reserves '█' for peak specular crests
          const normVal = (val - 0.19) / 0.81;
          const rIdx = clamp(1 + Math.floor(Math.pow(normVal, 1.45) * (rampMax - 1)), 1, rampMax);
          ch = glyphs[rIdx];
        }

        if (!ch || ch === " ") continue;
        ctx.fillStyle = this._sampleColor(val, clamp(temp, 0, 1));
        ctx.fillText(ch, x * cellW + cellW * 0.5, py);
      }
    }

    // ── Render Subtle Semantic Micro-Tokens on Fluid Crests ───────────────
    ctx.font = `700 ${Math.round(cellH * 0.78)}px "JetBrains Mono", ui-monospace, monospace`;
    for (const st of this.stamps) {
      ctx.globalAlpha = clamp(st.life * 1.1, 0, 0.88);
      ctx.fillStyle = this._sampleColor(0.98, 0.95);
      const token = st.lines[0];
      ctx.fillText(token, st.x * cellW, st.y * cellH);
    }
    ctx.globalAlpha = 1;

    // ── Render Speaker Constellation Cores ────────────────────────────────
    if (speakers.length > 0) {
      ctx.font = `700 ${Math.round(cellH * 0.9)}px "JetBrains Mono", ui-monospace, monospace`;
      for (let i = 0; i < speakers.length; i++) {
        const sp = speakers[i];
        const px = sp.x * cellW;
        const py = sp.y * cellH;
        ctx.fillStyle = this.theme === "light" ? "#12110f" : "#ffffff";
        ctx.fillText(this.smoothRms > 0.22 ? "◉" : "◎", px, py);
      }
    }
  }

  start() {
    if (this.rafId) return;
    let last = performance.now();
    const loop = (now) => {
      this.rafId = requestAnimationFrame(loop);
      if (this.paused) return;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      this.time += dt;

      this._updateAudioFeatures(dt);
      this._interpolateParameters();
      this._stepFluid();
      this._render();

      this.onTelemetry?.({
        rms: this.smoothRms,
        bass: this.bass,
        mid: this.mid,
        treble: this.treble,
        centroid: this.centroid,
        speakers: SPEAKER_TOPOLOGIES[this.state.speaker_count]?.count ?? 1,
        chladni: `${this.sim.chladniN.toFixed(1)}:${this.sim.chladniM.toFixed(1)}`,
      });
    };
    this.rafId = requestAnimationFrame(loop);
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
  }
}
