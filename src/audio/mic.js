import workletUrl from "./pcm-worklet.js?url";
import { RingBuffer } from "./ring-buffer.js";

export const SAMPLE_RATE = 16000;
export const WINDOW_SECONDS = 3;

export const canShareTab = () => typeof navigator.mediaDevices?.getDisplayMedia === "function";

export class CaptureError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

async function openMic() {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: false, // keep the acoustics honest for clarity/event questions
      autoGainControl: true,
    },
  });
}

async function openTab() {
  // Chrome requires video to be requested to get tab audio; we ignore the video track.
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      suppressLocalAudioPlayback: false, // keep the tab audible to the user
    },
    preferCurrentTab: false,
    selfBrowserSurface: "exclude",
    surfaceSwitching: "include",
    systemAudio: "include",
  });
  if (stream.getAudioTracks().length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    throw new CaptureError("no_audio", "No audio shared — pick a tab and enable “Share tab audio”.");
  }
  return stream;
}

/**
 * Opens the mic or a shared tab, runs audio through the downsampling worklet into a
 * 3 s ring buffer, and exposes an AnalyserNode for waveform drawing.
 * Must be called from a user gesture (iOS requires it to start the AudioContext).
 *
 * Pass `hiRate` (e.g. 32000) to also receive a higher-rate stream through `onHiSamples`.
 * It's capped at the device rate; the returned `hiRate` is the rate actually delivered.
 *
 * @param {{source?: "mic"|"tab", hiRate?: number, onLevel?: (rms:number)=>void, onSamples?: (s:Float32Array)=>void,
 *          onHiSamples?: (s:Float32Array)=>void, onEnded?: ()=>void}} opts
 */
export async function startCapture({ source = "mic", hiRate = 0, onLevel, onSamples, onHiSamples, onEnded } = {}) {
  const stream = source === "tab" ? await openTab() : await openMic();

  const ctx = new AudioContext({ latencyHint: "interactive" });
  if (ctx.state === "suspended") await ctx.resume();
  await ctx.audioWorklet.addModule(workletUrl);

  const audioOnly = new MediaStream(stream.getAudioTracks());
  const sourceNode = ctx.createMediaStreamSource(audioOnly);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = 0.6;

  const effectiveHiRate = hiRate ? Math.min(hiRate, ctx.sampleRate) : 0;
  const node = new AudioWorkletNode(ctx, "pcm-downsampler", {
    processorOptions: { rates: effectiveHiRate ? [SAMPLE_RATE, effectiveHiRate] : [SAMPLE_RATE] },
    numberOfInputs: 1,
    numberOfOutputs: 0,
    channelCount: 2, // tab audio is often stereo; the worklet downmixes
    channelCountMode: "explicit",
  });

  const ring = new RingBuffer(SAMPLE_RATE, WINDOW_SECONDS);
  node.port.onmessage = (e) => {
    ring.push(e.data.samples);
    onSamples?.(e.data.samples);
    if (effectiveHiRate) onHiSamples?.(e.data.extra[0]);
    onLevel?.(e.data.rms);
  };

  sourceNode.connect(analyser);
  sourceNode.connect(node);

  // User clicked the browser's "Stop sharing" (or unplugged the mic).
  let stopped = false;
  const handleEnded = () => !stopped && onEnded?.();
  stream.getTracks().forEach((t) => t.addEventListener("ended", handleEnded));

  async function stop() {
    stopped = true;
    node.port.onmessage = null;
    try {
      sourceNode.disconnect();
      node.disconnect();
    } catch {}
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close().catch(() => {});
  }

  return { ring, analyser, stop, source, hiRate: effectiveHiRate };
}
