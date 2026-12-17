import { NOTE_NAMES } from "./edge-dsp.js";
import { SOURCE_LABELS, WHO_LABELS } from "./lab-insights.js";

const MAJOR_STEPS = [0, 2, 4, 5, 7, 9, 11];
const MINOR_STEPS = [0, 2, 3, 5, 7, 8, 10];

function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

// ── Pitch trace: a scrolling piano roll of the last 10 s ─────────────────────
export function mountPitchTrace(canvas) {
  const SPAN_MS = 10_000;
  let pts = []; // {t, midi, cents}
  let key = null;
  let center = 60;

  function draw() {
    const { ctx, w, h } = fitCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const now = performance.now();
    pts = pts.filter((p) => now - p.t <= SPAN_MS);

    const voiced = pts.filter((p) => p.midi != null);
    if (voiced.length) {
      const sorted = voiced.map((p) => p.midi).sort((a, b) => a - b);
      const med = sorted[sorted.length >> 1];
      center += (med - center) * 0.05;
    }
    const RANGE = 20; // semitones visible
    const lo = center - RANGE / 2;
    const y = (m) => h - ((m - lo) / RANGE) * h;

    const scale = key ? new Set((key.mode === "major" ? MAJOR_STEPS : MINOR_STEPS).map((s) => (s + key.tonic) % 12)) : null;
    ctx.font = "10px 'JetBrains Mono', monospace";
    ctx.textBaseline = "middle";
    for (let m = Math.ceil(lo); m <= lo + RANGE; m++) {
      const pc = ((m % 12) + 12) % 12;
      const yy = y(m);
      if (scale?.has(pc)) {
        ctx.fillStyle = pc === key.tonic ? "rgba(98, 54, 255, 0.10)" : "rgba(98, 54, 255, 0.04)";
        ctx.fillRect(0, yy - h / RANGE / 2, w, h / RANGE);
      }
      ctx.strokeStyle = pc === 0 ? "rgba(18,17,15,0.16)" : "rgba(18,17,15,0.05)";
      ctx.beginPath();
      ctx.moveTo(28, yy);
      ctx.lineTo(w, yy);
      ctx.stroke();
      if (pc === 0 || scale?.has(pc)) {
        ctx.fillStyle = pc === key?.tonic ? "#6236ff" : "rgba(18,17,15,0.45)";
        ctx.fillText(`${NOTE_NAMES[pc]}${Math.floor(m / 12) - 1}`, 2, yy);
      }
    }

    // trace
    let prev = null;
    for (const p of pts) {
      const x = 28 + ((p.t - (now - SPAN_MS)) / SPAN_MS) * (w - 28);
      if (p.midi == null) {
        prev = null;
        continue;
      }
      const yy = y(p.midi);
      const inTune = Math.abs(p.cents) <= 25;
      ctx.strokeStyle = inTune ? "#198038" : "#b25000";
      ctx.lineWidth = 2.5;
      ctx.lineCap = "round";
      if (prev && p.t - prev.t < 120) {
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(x, yy);
        ctx.stroke();
      } else {
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        ctx.arc(x, yy, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
      prev = { x, y: yy, t: p.t };
    }
  }

  let raf = 0;
  const loop = () => {
    draw();
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);

  return {
    push(pitch) {
      pts.push({ t: performance.now(), midi: pitch?.midi ?? null, cents: pitch?.cents ?? 0 });
    },
    setKey(k) {
      key = k;
    },
    clear() {
      pts = [];
    },
  };
}

// ── Chroma bars ────────────────────────────────────────────────────────────
export function mountChroma(root) {
  root.innerHTML = NOTE_NAMES.map(
    (n, i) => `<div class="chroma-col" data-pc="${i}"><i></i><span class="mono">${n}</span></div>`,
  ).join("");
  const cols = [...root.children];
  return {
    update(chroma, key) {
      const max = Math.max(1e-6, ...chroma);
      const scale = key ? new Set((key.mode === "major" ? MAJOR_STEPS : MINOR_STEPS).map((s) => (s + key.tonic) % 12)) : null;
      cols.forEach((c, i) => {
        c.style.setProperty("--v", (chroma[i] / max).toFixed(3));
        c.classList.toggle("in-key", Boolean(scale?.has(i)));
        c.classList.toggle("is-tonic", key?.tonic === i);
      });
    },
  };
}

// ── Digest ─────────────────────────────────────────────────────────────────
const fmtSec = (s) => (s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`);

export function renderDigest(root, d) {
  const pct = (n) => (d.seconds ? `${Math.round((n / d.seconds) * 100)}%` : "--");
  const chips = (pairs, labels) =>
    pairs.length
      ? pairs
          .slice(0, 4)
          .map(([k, n]) => `<span class="chip">${labels?.[k] ?? k} <b>${fmtSec(n)}</b></span>`)
          .join("")
      : `<span class="muted">--</span>`;
  root.innerHTML = `
    <div class="dg"><span class="dg-label mono">listened</span><b class="dg-big">${fmtSec(d.seconds)}</b></div>
    <div class="dg"><span class="dg-label mono">talking</span><b class="dg-big">${pct(d.speaking)}</b></div>
    <div class="dg"><span class="dg-label mono">singing / humming</span><b class="dg-big">${pct(d.singing)}</b></div>
    <div class="dg"><span class="dg-label mono">music playing</span><b class="dg-big">${pct(d.music)}</b></div>
    <div class="dg"><span class="dg-label mono">in tune while singing</span><b class="dg-big">${d.inTune == null ? "--" : `${Math.round(d.inTune * 100)}%`}</b></div>
    <div class="dg dg-wide"><span class="dg-label mono">voices</span><div>${chips(d.who, WHO_LABELS)}</div></div>
    <div class="dg dg-wide"><span class="dg-label mono">keys heard</span><div>${chips(d.keys)}</div></div>
    <div class="dg dg-wide"><span class="dg-label mono">sound sources</span><div>${chips(d.sources, SOURCE_LABELS)}</div></div>
    <div class="dg dg-wide"><span class="dg-label mono">words transcribed</span><b class="dg-big">${d.words}</b></div>
  `;
}
