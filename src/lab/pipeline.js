// Live architecture diagram: three lanes of nodes. Each node shows what it is,
// which engine (if any) does the work, and a live metric. Nodes flash in sequence
// as data moves through them, so you can watch a request travel.

export const LAB_LANES = [
  {
    id: "edge",
    title: "Edge lane",
    cadence: "~30×/s · in browser · no network",
    nodes: [
      { id: "src", name: "Mic / Tab", engine: "getUserMedia", desc: "Raw audio at the device rate." },
      { id: "fft", name: "AnalyserNode", engine: "Web Audio FFT", desc: "8192-point FFT + time samples." },
      { id: "yin", name: "Pitch", engine: "YIN · DSP", desc: "Autocorrelation finds the period → note + cents." },
      { id: "key", name: "Key", engine: "Krumhansl–Schmuckler", desc: "12 pitch-class energies vs 24 key profiles." },
      { id: "beat", name: "Tempo", engine: "spectral flux · autocorr", desc: "Onsets every 16 ms from the 16 kHz stream → BPM + beat phase." },
      { id: "ui", name: "Pitch & key panel", engine: "canvas", desc: "Draws the trace and the key." },
    ],
  },
  {
    id: "fast",
    title: "Fast lane",
    cadence: "1×/s · 3 s sliding window · ≤2 in flight",
    nodes: [
      { id: "worklet", name: "AudioWorklet", engine: "box-filter decimation", desc: "Downmix to mono, downsample to 16 kHz off the main thread." },
      { id: "ring", name: "Ring buffer", engine: "Int16 · 3 s", desc: "Always holds the latest 3 s." },
      { id: "wav", name: "WAV + base64", engine: "browser", desc: "44-byte header + PCM, base64 for JSON." },
      { id: "proxy", name: "/api/lab", engine: "Express proxy", desc: "Holds the API key, rate-limits, times the upstream call." },
      { id: "model", name: "Decisions API", engine: "gemini-decision-1", desc: "10 questions, 1 call, calibrated probabilities.", model: true },
      { id: "cards", name: "Cards + memory", engine: "browser", desc: "Out-of-order responses dropped by sequence number." },
    ],
  },
  {
    id: "slow",
    title: "Slow lane",
    cadence: "every 6 s · only when the gate opens",
    nodes: [
      { id: "seg", name: "Segment buffer", engine: "Int16 · 6 s", desc: "Non-overlapping 6 s chunks of 16 kHz audio." },
      { id: "gate", name: "Cascade gate", engine: "rule on fast lane", desc: "Send only if words, singing or music were detected." },
      { id: "proxy", name: "/api/listen", engine: "Express proxy", desc: "Routes to the chosen provider." },
      { id: "model", name: "Generative ear", engine: "gemini-flash-latest", desc: "Transcript, lyrics, sound labels and a note, as JSON.", model: true },
      { id: "mem", name: "Memory", engine: "localStorage", desc: "Feed, word counts, timeline." },
    ],
  },
];

export function mountPipeline(root, lanes = LAB_LANES) {
  const nodes = new Map(); // "lane.node" → {el, metric, engine}
  root.innerHTML = "";
  for (const lane of lanes) {
    const row = document.createElement("div");
    row.className = `pl-lane lane-${lane.id}`;
    row.innerHTML = `
      <div class="pl-lane-head">
        <span class="pl-lane-title">${lane.title}</span>
        <span class="pl-lane-cadence mono">${lane.cadence}</span>
      </div>
      <ol class="pl-nodes"></ol>`;
    const list = row.querySelector(".pl-nodes");
    for (const n of lane.nodes) {
      const li = document.createElement("li");
      li.className = `pl-node${n.model ? " is-model" : ""}`;
      li.title = n.desc;
      li.innerHTML = `
        <span class="pl-name">${n.name}</span>
        <span class="pl-engine mono">${n.engine}</span>
        <span class="pl-metric mono">--</span>`;
      list.append(li);
      nodes.set(`${lane.id}.${n.id}`, {
        el: li,
        metric: li.querySelector(".pl-metric"),
        engine: li.querySelector(".pl-engine"),
      });
    }
    root.append(row);
  }

  const timers = new Set();

  return {
    set(id, text) {
      const n = nodes.get(id);
      if (n && n.metric.textContent !== text) n.metric.textContent = text;
    },
    engine(id, text) {
      const n = nodes.get(id);
      if (n) n.engine.textContent = text;
    },
    state(id, cls, on) {
      nodes.get(id)?.el.classList.toggle(cls, on);
    },
    /** Flash a sequence of nodes, e.g. flow("fast", ["worklet","ring","wav","proxy"]). */
    flow(lane, ids, stagger = 70) {
      ids.forEach((id, i) => {
        const t = setTimeout(() => {
          timers.delete(t);
          const el = nodes.get(`${lane}.${id}`)?.el;
          if (!el) return;
          el.classList.remove("hot");
          void el.offsetWidth;
          el.classList.add("hot");
        }, i * stagger);
        timers.add(t);
      });
    },
  };
}

/** Log-scale latency bars: edge vs fast vs slow, so the 1000× spread is visible. */
const LAB_LADDER = [
  { id: "edge", label: "Edge DSP (per frame)", cls: "lane-edge" },
  { id: "fast", label: "Decisions API (upstream)", cls: "lane-fast" },
  { id: "fastE2E", label: "Fast lane end-to-end", cls: "lane-fast" },
  { id: "slow", label: "Slow lane (upstream)", cls: "lane-slow" },
  { id: "recap-gemini", label: "Recap · Gemini (cloud)", cls: "lane-slow" },
  { id: "recap-ollama", label: "Recap · Ollama (local)", cls: "lane-local" },
];

export function mountLadder(root, rows = LAB_LADDER) {
  root.innerHTML = rows
    .map(
      (r) => `<div class="ladder-row ${r.cls}" data-id="${r.id}">
        <span class="ladder-label mono">${r.label}</span>
        <div class="ladder-track"><i></i></div>
        <span class="ladder-val mono">--</span></div>`,
    )
    .join("");
  const MIN = 0.1,
    MAX = 10000; // ms
  const pos = (ms) => Math.min(1, (Math.log10(Math.max(MIN, ms)) - Math.log10(MIN)) / (Math.log10(MAX) - Math.log10(MIN)));
  return {
    set(id, ms) {
      const row = root.querySelector(`[data-id="${id}"]`);
      if (!row || ms == null) return;
      row.querySelector("i").style.width = `${(pos(ms) * 100).toFixed(1)}%`;
      row.querySelector(".ladder-val").textContent = ms < 10 ? `${ms.toFixed(2)} ms` : `${Math.round(ms)} ms`;
    },
  };
}
