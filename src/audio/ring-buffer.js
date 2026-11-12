// Fixed-size rolling buffer of 16-bit PCM. Holds the most recent `seconds` of audio.

export class RingBuffer {
  constructor(sampleRate, seconds) {
    this.sampleRate = sampleRate;
    this.capacity = Math.round(sampleRate * seconds);
    this.data = new Int16Array(this.capacity);
    this.writeIndex = 0;
    this.total = 0; // samples written since reset
  }

  reset() {
    this.writeIndex = 0;
    this.total = 0;
  }

  /** @param {Float32Array} samples in [-1, 1] */
  push(samples) {
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      this.data[this.writeIndex] = s < 0 ? s * 0x8000 : s * 0x7fff;
      this.writeIndex = (this.writeIndex + 1) % this.capacity;
    }
    this.total += samples.length;
  }

  get filledSamples() {
    return Math.min(this.total, this.capacity);
  }

  get filledSeconds() {
    return this.filledSamples / this.sampleRate;
  }

  /** Returns a chronological copy of the buffered audio. */
  snapshot() {
    const n = this.filledSamples;
    const out = new Int16Array(n);
    const start = (this.writeIndex - n + this.capacity) % this.capacity;
    const firstPart = Math.min(n, this.capacity - start);
    out.set(this.data.subarray(start, start + firstPart), 0);
    if (firstPart < n) out.set(this.data.subarray(0, n - firstPart), firstPart);
    return out;
  }
}
