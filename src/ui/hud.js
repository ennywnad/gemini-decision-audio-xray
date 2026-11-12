// Sticky speed HUD: latest Google latency (big), sparkline of last 30, p50, tokens, chunks.

const HISTORY = 30;

export function mountHud(root) {
  const latEl = root.querySelector("#hud-latency");
  const p50El = root.querySelector("#hud-p50");
  const tokEl = root.querySelector("#hud-tokens");
  const chunkEl = root.querySelector("#hud-chunks");
  const rttEl = root.querySelector("#hud-rtt");
  const canvas = root.querySelector("#hud-spark");
  const ctx = canvas.getContext("2d");

  let history = [];
  let chunks = 0;
  let shownLatency = 0;
  let raf = 0;

  function animateNumber(target) {
    cancelAnimationFrame(raf);
    const from = shownLatency;
    const t0 = performance.now();
    const dur = 350;
    const step = (t) => {
      const k = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      shownLatency = Math.round(from + (target - from) * e);
      latEl.textContent = shownLatency;
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
  }

  function median(arr) {
    const s = [...arr].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
  }

  function drawSpark() {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== w * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (history.length < 2) return;

    const max = Math.max(...history) * 1.15;
    const min = Math.min(...history) * 0.85;
    const range = Math.max(1, max - min);
    const x = (i) => (i / (HISTORY - 1)) * w;
    const y = (v) => h - ((v - min) / range) * (h - 4) - 2;
    const offset = HISTORY - history.length;

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, "rgba(15, 98, 254, 0.22)");
    grad.addColorStop(1, "rgba(15, 98, 254, 0)");

    ctx.beginPath();
    history.forEach((v, i) => {
      const px = x(i + offset);
      const py = y(v);
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    });
    ctx.lineTo(x(HISTORY - 1), h);
    ctx.lineTo(x(offset), h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    history.forEach((v, i) => {
      const px = x(i + offset);
      const py = y(v);
      i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
    });
    ctx.strokeStyle = "#0f62fe";
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.stroke();

    const last = history.at(-1);
    ctx.beginPath();
    ctx.arc(x(HISTORY - 1), y(last), 2.75, 0, Math.PI * 2);
    ctx.fillStyle = "#12110f";
    ctx.fill();
  }

  window.addEventListener("resize", drawSpark);

  return {
    record({ latencyMs, roundTripMs, usage }) {
      chunks++;
      history.push(latencyMs);
      if (history.length > HISTORY) history.shift();
      animateNumber(latencyMs);
      p50El.textContent = median(history);
      rttEl.textContent = roundTripMs ?? "--";
      tokEl.textContent = usage?.total_input_tokens ?? usage?.total_tokens ?? "--";
      chunkEl.textContent = chunks;
      root.classList.remove("tick");
      void root.offsetWidth;
      root.classList.add("tick");
      drawSpark();
    },
    reset() {
      history = [];
      chunks = 0;
      shownLatency = 0;
      latEl.textContent = "--";
      p50El.textContent = "--";
      rttEl.textContent = "--";
      tokEl.textContent = "--";
      chunkEl.textContent = "0";
      drawSpark();
    },
  };
}
