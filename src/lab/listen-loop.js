// Slow lane: collects audio (16 kHz by default) into fixed segments. When a segment is full it
// asks a gate (fed by the fast Decisions lane) whether it's worth sending to the
// generative model. That cascade is cheap: most quiet or noisy seconds are never sent.

import { listenSegment } from "../api.js";
import { encodeWav, bytesToBase64 } from "../audio/wav.js";
import { SAMPLE_RATE } from "../audio/mic.js";

export const SEGMENT_SECONDS = 6;

export class ListenLoop {
  /**
   * @param {object} o
   * @param {number} [o.sampleRate] rate of the samples passed to push()
   * @param {(pcm:Int16Array, rate:number)=>Uint8Array} [o.encodeForModel] WAV bytes to send; defaults to the
   *   segment as-is. The replay clip handed to onSend is always the segment at its true rate.
   */
  constructor({
    gate,
    getContext,
    getProvider,
    request,
    segmentSeconds = SEGMENT_SECONDS,
    sampleRate = SAMPLE_RATE,
    encodeForModel,
    onSend,
    onResult,
    onSkip,
    onError,
  }) {
    this.gate = gate;
    this.sampleRate = sampleRate;
    this.encodeForModel = encodeForModel;
    this.getContext = getContext;
    this.getProvider = getProvider;
    this.onSend = onSend;
    this.onResult = onResult;
    this.onSkip = onSkip;
    this.onError = onError;
    // request(seq, audioB64, signal) → Promise<response>; defaults to the Lab's /api/listen.
    this.request =
      request ?? ((seq, audio, signal) => listenSegment(seq, audio, this.getContext?.() ?? "", this.getProvider?.(), signal));
    this.capacity = Math.round(sampleRate * segmentSeconds);
    this.buf = new Int16Array(this.capacity);
    this.len = 0;
    this.seq = 0;
    this.inFlight = 0;
    this.prev = new Int16Array(0);
    this.abort = new AbortController();
    this.stopped = false;
  }

  get fill() {
    return this.len / this.capacity;
  }

  /**
   * Sends the most recent full segment's worth of audio right now, bypassing the gate:
   * the tail of the previous segment plus whatever is buffered. Returns false if busy.
   */
  sendNow(reason = "manual") {
    if (this.inFlight >= 1) return false;
    const fromPrev = Math.min(this.prev.length, this.capacity - this.len);
    const pcm = new Int16Array(fromPrev + this.len);
    pcm.set(this.prev.subarray(this.prev.length - fromPrev), 0);
    pcm.set(this.buf.subarray(0, this.len), fromPrev);
    if (pcm.length < this.sampleRate) return false;
    this.len = 0;
    this.prev = new Int16Array(0);
    this.send(pcm, { send: true, reason });
    return true;
  }

  /** Discards buffered audio (used by Reset). */
  clearBuffer() {
    this.len = 0;
    this.prev = new Int16Array(0);
  }

  /** @param {Float32Array} samples mono at this.sampleRate, in [-1, 1] */
  push(samples) {
    if (this.stopped) return;
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      this.buf[this.len++] = s < 0 ? s * 0x8000 : s * 0x7fff;
      if (this.len === this.capacity) this.flush();
    }
  }

  flush() {
    const pcm = this.buf.slice(0, this.len);
    this.len = 0;
    this.prev = pcm; // kept so "send now" can always reach back a full segment
    const verdict = this.gate();
    if (!verdict.send) {
      this.onSkip?.(verdict.reason);
      return;
    }
    if (this.inFlight >= 1) {
      this.onSkip?.("busy");
      return;
    }
    this.send(pcm, verdict);
  }

  send(pcm, verdict) {
    const wav = encodeWav(pcm, this.sampleRate);
    const modelWav = this.encodeForModel?.(pcm, this.sampleRate) ?? wav;
    const audio = bytesToBase64(modelWav);
    const seq = ++this.seq;
    const sentAt = performance.now();
    const endedAt = Date.now();
    this.inFlight++;
    const provider = this.getProvider?.();
    this.onSend?.({ seq, provider, reason: verdict.reason, wav, wavBytes: modelWav.length, b64Bytes: audio.length });
    this.request(seq, audio, this.abort.signal)
      .then((res) => {
        // Results are kept even after stop: the last segment is still worth remembering.
        this.onResult?.({
          ...res,
          seq,
          roundTripMs: Math.round(performance.now() - sentAt),
          segmentEndedAt: endedAt,
          reason: verdict.reason,
        });
      })
      .catch((err) => {
        if (err.name === "AbortError") return;
        this.onError?.(err);
      })
      .finally(() => this.inFlight--);
  }

  /** Stops collecting. A partial segment of 2 s or more is sent first so the tail isn't lost. */
  stop() {
    if (this.stopped) return;
    if (this.len >= this.sampleRate * 2) this.flush();
    this.stopped = true;
  }

  /** Cancels any in-flight request (page teardown). */
  cancel() {
    this.stopped = true;
    this.abort.abort();
  }
}
