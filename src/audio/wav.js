// PCM16 mono → WAV bytes → base64.

export function encodeWav(pcm, sampleRate) {
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const v = new DataView(buf);
  const str = (off, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + dataBytes, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true); // PCM chunk size
  v.setUint16(20, 1, true); // format = PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  str(36, "data");
  v.setUint32(40, dataBytes, true);
  new Int16Array(buf, 44).set(pcm);
  return new Uint8Array(buf);
}

export function bytesToBase64(bytes) {
  if (typeof bytes.toBase64 === "function") return bytes.toBase64(); // Baseline 2025
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

/**
 * Downsamples PCM16 mono with a box filter (averages the input samples behind each
 * output sample). Returns the input unchanged when toRate >= fromRate.
 */
export function downsamplePcm(pcm, fromRate, toRate) {
  if (toRate >= fromRate) return pcm;
  const ratio = fromRate / toRate;
  const out = new Int16Array(Math.floor(pcm.length / ratio));
  for (let o = 0; o < out.length; o++) {
    const a = Math.floor(o * ratio);
    const b = Math.min(pcm.length, Math.floor((o + 1) * ratio));
    let sum = 0;
    for (let i = a; i < b; i++) sum += pcm[i];
    out[o] = Math.round(sum / Math.max(1, b - a));
  }
  return out;
}
