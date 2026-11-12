import { analyzeChunk } from "./api.js";
import { encodeWav, bytesToBase64 } from "./audio/wav.js";
import { SAMPLE_RATE } from "./audio/mic.js";

const TICK_MS = 1000;
const MAX_IN_FLIGHT = 2;
const MIN_WINDOW_SECONDS = 1;

// Auto-stop: 3 s of acoustic silence (low RMS) after sound was heard, or 10 s with no sound.
const SILENCE_RMS = 0.015;
const SILENCE_STOP_MS = 3_000;
const NO_SOUND_GRACE_MS = 10_000;

/**
 * Sends the last 3 s of audio every second, keeps ≤2 requests in flight,
 * drops out-of-order responses, and decides when to auto-stop.
 */
export class LiveLoop {
  constructor({
    ring,
    onResult,
    onError,
    onSkip,
    onAutoStop,
    autoStop = true,
    mode = "xray",
    tickMs = TICK_MS,
    minWindowSeconds = MIN_WINDOW_SECONDS,
  }) {
    this.ring = ring;
    this.mode = mode;
    this.tickMs = tickMs;
    this.minWindowSeconds = minWindowSeconds;
    this.autoStop = autoStop;
    this.onResult = onResult;
    this.onError = onError;
    this.onSkip = onSkip;
    this.onAutoStop = onAutoStop;
    this.seq = 0;
    this.latestShown = 0;
    this.inFlight = 0;
    this.soundSeen = false;
    this.lastSoundAt = 0;
    this.lastTick = 0;
    this.startedAt = 0;
    this.abort = new AbortController();
    this.stopped = false;
  }

  start() {
    this.startedAt = performance.now();
    this.lastTick = this.startedAt;
    this.lastSoundAt = this.startedAt;
  }

  /**
   * Called on every audio batch (~50 ms). Driving ticks from audio instead of setInterval
   * keeps tab sessions running when this page is hidden and timers are throttled.
   */
  poll(rms = 0) {
    if (this.stopped) return;
    const now = performance.now();
    if (rms >= SILENCE_RMS) {
      this.soundSeen = true;
      this.lastSoundAt = now;
    } else if (this.autoStop) {
      if (this.soundSeen && now - this.lastSoundAt >= SILENCE_STOP_MS) {
        this.onAutoStop?.("silence");
        return;
      }
      if (!this.soundSeen && now - this.startedAt >= NO_SOUND_GRACE_MS) {
        this.onAutoStop?.("no_sound_detected");
        return;
      }
    }
    if (now - this.lastTick < this.tickMs) return;
    this.lastTick = now;
    this.tick();
  }

  stop() {
    this.stopped = true;
    this.abort.abort();
  }

  tick() {
    if (this.stopped) return;
    if (this.ring.filledSeconds < this.minWindowSeconds) return;
    if (this.inFlight >= MAX_IN_FLIGHT) {
      this.onSkip?.();
      return;
    }

    const pcm = this.ring.snapshot();
    const windowSeconds = pcm.length / SAMPLE_RATE;
    const audio = bytesToBase64(encodeWav(pcm, SAMPLE_RATE));
    const seq = ++this.seq;
    const sentAt = performance.now();
    this.inFlight++;

    analyzeChunk(seq, audio, this.abort.signal, this.mode)
      .then((res) => {
        if (this.stopped || seq <= this.latestShown) return; // stale — a newer chunk already rendered
        this.latestShown = seq;
        const roundTripMs = Math.round(performance.now() - sentAt);
        this.onResult?.({ ...res, seq, roundTripMs, windowSeconds });
      })
      .catch((err) => {
        if (err.name === "AbortError" || this.stopped) return;
        this.onError?.(err);
      })
      .finally(() => {
        this.inFlight--;
      });
  }
}
