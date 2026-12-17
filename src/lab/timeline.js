// Memory timeline: one row per track, each with its OWN legend so a color only ever
// means one thing per row. Consecutive equal ticks merge into runs (2 px gap between
// runs), labels sit inside runs when they fit, short key flickers are smoothed, and a
// hover crosshair shows every track's value at that moment.
//
// Colors: hues from the dataviz reference palette. On a timeline any two categories can sit
// next to each other, so each row's hues were validated ALL-PAIRS (≤ 3 hues per row), and the
// rows use disjoint hues so a color never means two things on screen:
//   source blue/magenta/green · voice red/violet/yellow · mode aqua/orange
// Rarer categories are neutral greys; in-run labels + the hover readout name them exactly
// (also the relief for hues under 3:1 contrast).

import { SOURCE_LABELS, WHO_LABELS, MODE_LABELS } from "./lab-insights.js";
import { WINDOW_MS } from "./memory.js";

const C = {
  blue: "#257de0", magenta: "#ee7fac", green: "#008a17",
  red: "#ec4647", violet: "#6a4ce2", yellow: "#f2a600",
  aqua: "#00b894", orange: "#f47230",
  greyMid: "#a39d90", greyDark: "#6b665c", greyLight: "#dedad1",
};
const NEUTRAL = C.greyLight;
const INK = "#12110f";
const TICK_MS = 1000;
const MAX_GAP_MS = 2500; // ticks further apart than this = not listening
const KEY_MIN_TICKS = 3; // key runs shorter than this are folded into a neighbor

const TRACKS = [
  {
    id: "src",
    label: "Source",
    labels: SOURCE_LABELS,
    colors: {
      live_voice: C.blue, recorded_music: C.magenta, bird: C.green,
      pet_animal: C.greyMid, household: C.greyMid, traffic_outdoor: C.greyMid, quiet_room: C.greyLight,
    },
  },
  {
    id: "who",
    label: "Voice",
    labels: WHO_LABELS,
    colors: { adult_feminine: C.red, adult_masculine: C.violet, child: C.yellow, mixed_group: C.greyDark },
  },
  {
    id: "mode",
    label: "Mode",
    labels: MODE_LABELS,
    colors: { speaking: C.aqua, singing: C.orange, humming_whistling: C.greyMid, rap_chant: C.greyDark },
  },
  { id: "energy", label: "Energy", kind: "bars" },
  { id: "bpm", label: "Tempo", kind: "tempo" },
  { id: "key", label: "Key", kind: "key" },
];

const ENERGY_LABELS = ["still", "soft", "moderate", "lively", "intense"];

/** Merge consecutive ticks with the same value into runs. */
function runsOf(ticks, field) {
  const runs = [];
  let cur = null;
  for (const t of ticks) {
    const v = t[field] ?? null;
    if (cur && v === cur.v && t.t - cur.t1 <= MAX_GAP_MS) {
      cur.t1 = t.t;
      cur.n++;
    } else {
      if (cur) runs.push(cur);
      cur = { v, t0: t.t, t1: t.t, n: 1 };
    }
  }
  if (cur) runs.push(cur);
  return runs;
}

/** Key detection wobbles; fold short runs into the previous (or next) key so labels stay readable. */
function smoothKeyRuns(runs) {
  const out = [];
  for (const r of runs) {
    const prev = out.at(-1);
    const contiguous = prev && r.t0 - prev.t1 <= MAX_GAP_MS;
    if (contiguous && (r.n < KEY_MIN_TICKS || r.v === prev.v)) {
      prev.t1 = r.t1;
      prev.n += r.n;
    } else out.push({ ...r });
  }
  // a short run at the very start inherits the next key
  if (out.length > 1 && out[0].n < KEY_MIN_TICKS && out[1].t0 - out[0].t1 <= MAX_GAP_MS) {
    out[1].t0 = out[0].t0;
    out.shift();
  }
  return out;
}

function niceStep(spanMs) {
  const steps = [15e3, 30e3, 60e3, 120e3, 300e3, 600e3];
  return steps.find((s) => spanMs / s <= 6) ?? 600e3;
}

export function mountTimeline(root) {
  root.classList.add("tl");
  root.innerHTML = `
    ${TRACKS.map(
      (tr) => `<div class="tl-row" data-track="${tr.id}">
        <div class="tl-label mono">${tr.label}</div>
        <div class="tl-plot"><canvas></canvas></div>
        <div class="tl-legend"></div>
      </div>`,
    ).join("")}
    <div class="tl-row tl-axis-row"><div></div><div class="tl-axis mono"></div><div></div></div>
    <div class="tl-cursor" hidden></div>
    <div class="tl-tip mono" hidden></div>`;

  const rows = TRACKS.map((tr) => {
    const el = root.querySelector(`[data-track="${tr.id}"]`);
    return { tr, el, canvas: el.querySelector("canvas"), legend: el.querySelector(".tl-legend") };
  });
  const axis = root.querySelector(".tl-axis");
  const cursor = root.querySelector(".tl-cursor");
  const tip = root.querySelector(".tl-tip");

  let view = { ticks: [], start: 0, end: 0 };

  function draw(allTicks) {
    const now = Date.now();
    const ticks = allTicks.filter((t) => now - t.t <= WINDOW_MS);
    const first = ticks[0]?.t ?? now - 60_000;
    const span = Math.max(60_000, now - first);
    view = { ticks, start: now - span, end: now };

    for (const { tr, canvas, legend } of rows) {
      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w) continue;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const g = canvas.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.fillStyle = "rgba(18,17,15,0.035)";
      g.fillRect(0, 0, w, h);
      const x = (t) => ((t - view.start) / span) * w;
      const cell = Math.max(1, (w * TICK_MS) / span);

      if (tr.kind === "bars") {
        g.fillStyle = "rgba(18,17,15,0.42)";
        for (const t of ticks) {
          const v = Math.max(0, Math.min(1, (t.energy ?? 0) / 4));
          const bh = Math.max(1, (h - 4) * v);
          g.fillRect(x(t.t), h - 2 - bh, Math.max(1, cell - (cell > 3 ? 1 : 0)), bh);
        }
        legend.innerHTML = `<span class="tl-note">bar height = loudness / intensity</span>`;
        continue;
      }

      if (tr.kind === "tempo") {
        // one dash per tick at its BPM (60 at the bottom, 200 at the top); a label where a beat starts
        const y = (bpm) => h - 3 - ((Math.max(60, Math.min(200, bpm)) - 60) / 140) * (h - 6);
        g.fillStyle = "rgba(18,17,15,0.55)";
        g.font = "600 10px 'JetBrains Mono', monospace";
        g.textBaseline = "middle";
        let prev = null;
        let lastLabelEnd = -Infinity;
        for (const t of ticks) {
          if (!t.bpm) {
            prev = null;
            continue;
          }
          g.fillRect(x(t.t), y(t.bpm) - 1, Math.max(1.5, cell), 2.5);
          const starts = !prev || t.t - prev.t > MAX_GAP_MS || Math.abs(t.bpm - prev.bpm) > 6;
          if (starts && x(t.t) + 4 >= lastLabelEnd) {
            const text = `${t.bpm}`;
            const ty = y(t.bpm) > h / 2 ? y(t.bpm) - 7 : y(t.bpm) + 8;
            g.fillText(text, x(t.t) + 3, ty);
            lastLabelEnd = x(t.t) + 3 + g.measureText(text).width + 8;
          }
          prev = t;
        }
        legend.innerHTML = `<span class="tl-note">height = BPM (60–200) from the edge beat tracker · blank = no steady beat</span>`;
        continue;
      }

      let runs = runsOf(ticks, tr.id);
      if (tr.kind === "key") runs = smoothKeyRuns(runs);
      const seen = new Set();
      let lastLabelEnd = -Infinity;
      let shade = 0;
      g.font = "600 10px 'JetBrains Mono', monospace";
      g.textBaseline = "middle";

      for (const r of runs) {
        if (r.v == null || r.v === "none") continue;
        const x0 = x(r.t0);
        const x1 = x(r.t1) + cell;
        const gap = x1 - x0 > 4 ? 1 : 0; // 2 px surface gap between adjacent runs
        const rw = Math.max(1, x1 - x0 - gap * 2);
        let fill;
        let text;
        if (tr.kind === "key") {
          fill = shade++ % 2 ? "#ddd5ff" : "#ebe6ff";
          text = r.v;
        } else {
          fill = tr.colors[r.v] ?? NEUTRAL;
          text = tr.labels[r.v] ?? r.v;
          seen.add(r.v);
        }
        g.fillStyle = fill;
        g.beginPath();
        g.roundRect(x0 + gap, 3, rw, h - 6, 3);
        g.fill();
        const tw = g.measureText(text).width;
        if (rw >= tw + 10 && x0 + gap + 5 >= lastLabelEnd) {
          g.fillStyle = INK;
          g.fillText(text, x0 + gap + 5, h / 2 + 0.5);
          lastLabelEnd = x0 + gap + 5 + tw + 6;
        }
      }

      if (tr.kind === "key") {
        legend.innerHTML = `<span class="tl-note">from the edge key detector · flickers &lt; ${KEY_MIN_TICKS}s smoothed</span>`;
      } else {
        // legend lists every category in fixed order; ones not heard in this window are dimmed
        // categories sharing a neutral grey get one legend entry ("Pet · Household · Outdoors")
        const byColor = new Map();
        for (const [k, c] of Object.entries(tr.colors)) {
          const e = byColor.get(c) ?? { names: [], heard: false };
          e.names.push(tr.labels[k] ?? k);
          e.heard ||= seen.has(k);
          byColor.set(c, e);
        }
        legend.innerHTML = [...byColor]
          .map(([c, e]) => `<span class="${e.heard ? "" : "is-absent"}"><i style="background:${c}"></i>${e.names.join(" · ")}</span>`)
          .join("");
      }
    }

    // time axis
    const step = niceStep(span);
    const labels = [];
    for (let t = Math.ceil(view.start / step) * step; t <= view.end; t += step) {
      const ago = Math.round((view.end - t) / 1000);
      const pos = ((t - view.start) / span) * 100;
      if (pos > 92) continue;
      labels.push(
        `<span style="left:${pos}%">${ago >= 60 ? `−${Math.round(ago / 60)}m` : `−${ago}s`}</span>`,
      );
    }
    labels.push(`<span class="is-now" style="left:100%">now</span>`);
    axis.innerHTML = labels.join("");
  }

  // ── hover: crosshair + every track's value at that moment ─────────────
  const fmt = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
  function onMove(e) {
    const plot = rows[0].canvas.getBoundingClientRect();
    const rootBox = root.getBoundingClientRect();
    const fx = (e.clientX - plot.left) / plot.width;
    if (fx < 0 || fx > 1 || !view.ticks.length) return hide();
    const t = view.start + fx * (view.end - view.start);
    let best = null;
    for (const k of view.ticks) if (!best || Math.abs(k.t - t) < Math.abs(best.t - t)) best = k;
    cursor.hidden = false;
    cursor.style.left = `${e.clientX - rootBox.left}px`;
    cursor.style.top = `${plot.top - rootBox.top}px`;
    cursor.style.height = `${rows.at(-1).canvas.getBoundingClientRect().bottom - plot.top}px`;
    const near = best && Math.abs(best.t - t) <= MAX_GAP_MS;
    const sw = (tr, v) => (v && v !== "none" ? `<i style="background:${tr.colors[v] ?? NEUTRAL}"></i>${tr.labels[v] ?? v}` : "—");
    tip.innerHTML = near
      ? `<b>${fmt(best.t)}</b>
         <span>source</span><span>${sw(TRACKS[0], best.src)}</span>
         <span>voice</span><span>${sw(TRACKS[1], best.who)}</span>
         <span>mode</span><span>${sw(TRACKS[2], best.mode)}</span>
         <span>energy</span><span>${ENERGY_LABELS[Math.round(best.energy ?? 0)] ?? "—"} (${(best.energy ?? 0).toFixed(1)})</span>
         <span>key</span><span>${best.key ?? "—"}</span>
         <span>tempo</span><span>${best.bpm ? `${best.bpm} BPM` : "—"}</span>`
      : `<b>${fmt(t)}</b><span class="tl-tip-wide">not listening</span>`;
    tip.hidden = false;
    const tipW = tip.offsetWidth;
    const left = e.clientX - rootBox.left + 12;
    tip.style.left = `${left + tipW > rootBox.width ? left - tipW - 24 : left}px`;
    tip.style.top = `${plot.top - rootBox.top}px`;
  }
  function hide() {
    cursor.hidden = true;
    tip.hidden = true;
  }
  root.addEventListener("pointermove", onMove);
  root.addEventListener("pointerleave", hide);

  return { draw };
}
