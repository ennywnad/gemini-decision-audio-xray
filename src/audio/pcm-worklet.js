// AudioWorkletProcessor: downsamples the mic from the context's native rate
// (44.1/48 kHz) to 16 kHz mono and posts ~50 ms batches of Float32 samples.
// Kept dependency-free: it's loaded as a raw asset via `?url`.

const TARGET_RATE = 16000;
const BATCH = 800; // 50 ms @ 16 kHz

class PcmDownsampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / TARGET_RATE; // `sampleRate` is a worklet global
    this.acc = 0; // running sum for the current output sample
    this.accCount = 0;
    this.pos = 0; // fractional position toward the next output sample
    this.out = new Float32Array(BATCH);
    this.outLen = 0;
    this.sumSq = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    const ch1 = input[1];

    for (let i = 0; i < ch0.length; i++) {
      const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      // Box-filter decimation: average all input samples that map to one output sample.
      this.acc += s;
      this.accCount++;
      this.pos += 1;
      if (this.pos >= this.ratio) {
        this.pos -= this.ratio;
        const v = this.acc / this.accCount;
        this.acc = 0;
        this.accCount = 0;
        this.out[this.outLen++] = v;
        this.sumSq += v * v;
        if (this.outLen === BATCH) {
          const rms = Math.sqrt(this.sumSq / BATCH);
          this.port.postMessage({ samples: this.out, rms }, [this.out.buffer]);
          this.out = new Float32Array(BATCH);
          this.outLen = 0;
          this.sumSq = 0;
        }
      }
    }
    return true;
  }
}

registerProcessor("pcm-downsampler", PcmDownsampler);
