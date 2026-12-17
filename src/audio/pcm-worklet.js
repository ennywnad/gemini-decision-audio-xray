// AudioWorkletProcessor: downsamples the mic from the context's native rate
// (44.1/48 kHz) to mono at one or more target rates.
//
// processorOptions.rates: [primary, ...extra], default [16000]. Every ~50 ms of primary
// audio it posts { samples, rms, extra } where `samples` is at the primary rate and
// `extra[i]` holds the matching stretch of audio at rates[i + 1].
// A rate above the context's rate is capped at the context's rate (no upsampling).
// Kept dependency-free: it's loaded as a raw asset via `?url`.

const BATCH_SECONDS = 0.05;

/** Box-filter decimator: averages every input sample that maps to one output sample. */
class Decimator {
  constructor(rate, capacity) {
    this.ratio = Math.max(1, sampleRate / rate); // `sampleRate` is a worklet global
    this.acc = 0;
    this.accCount = 0;
    this.pos = 0; // fractional position toward the next output sample
    this.out = new Float32Array(capacity);
    this.len = 0;
  }

  /** Feeds one input sample; returns the new output sample or null. */
  step(s) {
    this.acc += s;
    this.accCount++;
    this.pos += 1;
    if (this.pos < this.ratio) return null;
    this.pos -= this.ratio;
    const v = this.acc / this.accCount;
    this.acc = 0;
    this.accCount = 0;
    if (this.len < this.out.length) this.out[this.len++] = v;
    return v;
  }

  take() {
    const out = this.out.slice(0, this.len);
    this.len = 0;
    return out;
  }
}

class PcmDownsampler extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const rates = options?.processorOptions?.rates ?? [16000];
    this.batch = Math.round(rates[0] * BATCH_SECONDS);
    this.primary = new Decimator(rates[0], this.batch);
    // Extra streams can run a few samples ahead of the primary batch; leave headroom.
    this.extras = rates.slice(1).map((r) => new Decimator(r, Math.ceil(Math.min(r, sampleRate) * BATCH_SECONDS * 2) + 8));
    this.sumSq = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    const ch1 = input[1];

    for (let i = 0; i < ch0.length; i++) {
      const s = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      for (const d of this.extras) d.step(s);
      const v = this.primary.step(s);
      if (v === null) continue;
      this.sumSq += v * v;
      if (this.primary.len === this.batch) {
        const samples = this.primary.take();
        const extra = this.extras.map((d) => d.take());
        const rms = Math.sqrt(this.sumSq / this.batch);
        this.sumSq = 0;
        this.port.postMessage({ samples, rms, extra }, [samples.buffer, ...extra.map((e) => e.buffer)]);
      }
    }
    return true;
  }
}

registerProcessor("pcm-downsampler", PcmDownsampler);
