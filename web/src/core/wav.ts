// 16-bit stereo PCM WAV files.

/** Converts a float sample to 16-bit the way AVAudioFile does for the Mac app's export: scaled by
 *  32768, halves rounded away from zero (checked against every sample of a Mac export). */
export function toInt16(x: number): number {
  const s = x * 32768;
  const v = s < 0 ? -Math.round(-s) : Math.round(s);
  return v > 32767 ? 32767 : v < -32768 ? -32768 : v;
}

export function wavHeader(sampleRate: number, dataLen: number) {
  const out = new Uint8Array(44);
  const v = new DataView(out.buffer);
  const tag = (p: number, s: string) => [...s].forEach((c, i) => (out[p + i] = c.charCodeAt(0)));
  tag(0, 'RIFF'); v.setUint32(4, 36 + dataLen, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 4, true);
  v.setUint16(32, 4, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, dataLen, true);
  return out;
}

export class WavWriter {
  private chunks: Uint8Array[] = [];
  private frames = 0;

  constructor(private sampleRate: number) {}

  append(left: Float32Array, right: Float32Array, n: number) {
    const out = new Uint8Array(n * 4);
    const v = new DataView(out.buffer);
    for (let i = 0; i < n; i++) {
      v.setInt16(i * 4, toInt16(left[i]), true);
      v.setInt16(i * 4 + 2, toInt16(right[i]), true);
    }
    this.chunks.push(out);
    this.frames += n;
  }

  finish(): Uint8Array {
    const dataLen = this.frames * 4;
    const out = new Uint8Array(44 + dataLen);
    out.set(wavHeader(this.sampleRate, dataLen));
    let p = 44;
    for (const c of this.chunks) { out.set(c, p); p += c.length; }
    return out;
  }
}

/** The 16-bit samples of a WAV file (any chunk layout), interleaved. */
export function readWav16(file: Uint8Array): Int16Array {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength);
  let p = 12;
  while (p + 8 <= file.length) {
    const id = String.fromCharCode(...file.subarray(p, p + 4));
    const len = v.getUint32(p + 4, true);
    if (id === 'data') {
      const n = Math.floor(Math.min(len, file.length - p - 8) / 2);
      const out = new Int16Array(n);
      for (let i = 0; i < n; i++) out[i] = v.getInt16(p + 8 + i * 2, true);
      return out;
    }
    p += 8 + len + (len & 1);
  }
  throw new Error('no data chunk');
}
