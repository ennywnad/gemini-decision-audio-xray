// Compact linear oscilloscope for the console + level glow on the active source button.

export function mountScope({ canvas, levelTarget }) {
  const ctx = canvas.getContext("2d");
  let analyser = null;
  let buf = null;
  let level = 0;
  let phase = 0;

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvas.clientWidth * dpr;
    canvas.height = canvas.clientHeight * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resize();
  new ResizeObserver(resize).observe(canvas);

  const layers = [
    { amp: 1.0, color: "rgba(18, 17, 15, 0.88)", width: 1.6 },
    { amp: 0.55, color: "rgba(196, 56, 32, 0.45)", width: 1.2 },
  ];

  function draw() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const mid = h / 2;
    ctx.clearRect(0, 0, w, h);

    const N = Math.max(32, Math.floor(w / 3));
    const pts = new Float32Array(N);
    if (analyser) {
      analyser.getFloatTimeDomainData(buf);
      const step = Math.floor(buf.length / N);
      for (let i = 0; i < N; i++) pts[i] = buf[i * step];
    } else {
      phase += 0.03;
      for (let i = 0; i < N; i++) pts[i] = Math.sin(i * 0.18 + phase) * 0.04;
    }

    const gain = analyser ? h * 1.4 : h * 1.2;
    for (const L of layers) {
      ctx.beginPath();
      for (let i = 0; i < N; i++) {
        const x = (i / (N - 1)) * w;
        // taper the edges so the line fades into the scope frame
        const taper = Math.sin((i / (N - 1)) * Math.PI);
        const y = mid + pts[i] * gain * L.amp * taper;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      }
      ctx.strokeStyle = L.color;
      ctx.lineWidth = L.width;
      ctx.shadowColor = "rgba(18, 17, 15, 0.08)";
      ctx.shadowBlur = 2;
      ctx.stroke();
    }
    ctx.shadowBlur = 0;

    levelTarget.style.setProperty("--level", level.toFixed(3));
    requestAnimationFrame(draw);
  }
  requestAnimationFrame(draw);

  return {
    attach(a) {
      analyser = a;
      buf = new Float32Array(a.fftSize);
    },
    detach() {
      analyser = null;
      level = 0;
    },
    setLevel(rms) {
      const target = Math.min(1, Math.sqrt(rms) * 2.2);
      level += (target - level) * 0.35;
    },
  };
}
