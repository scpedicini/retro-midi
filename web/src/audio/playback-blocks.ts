import type { SynthEngine } from '../core/engines';
import { CEILING, songGain } from '../core/level';
import { hasFixedLevel, isMono, maxGain, Profile } from '../core/profile';

const FRAMES = 2048;
const RELEASE = 1 - Math.exp(-128 / (44100 * 0.060));

// An album gets one loudness adjustment for the whole song. Protect brief peaks
// in both channels together. For unknown files retain the conservative one-way trim.
export class PlaybackBlocks {
  private pending?: ReturnType<PlaybackBlocks['read']>;
  private gain: number | null;
  private readonly limitPeaks: boolean;
  private readonly fixed: number | null;

  constructor(private engine: SynthEngine, private profile: Profile, albumGain: number | null) {
    this.limitPeaks = albumGain !== null;
    this.fixed = albumGain ?? (hasFixedLevel(profile) ? Math.fround(maxGain(profile)) : null);
    this.gain = this.fixed;
  }

  private read() {
    // libADLMIDI scheduling depends on the render size. Preserve the original
    // 128-frame calls, batching only the transfer across the worker boundary.
    const pcm = new Float32Array(FRAMES * 2);
    const mono = isMono(this.profile);
    const peaks = this.limitPeaks ? new Float32Array(FRAMES / 128) : null;
    let peak = 0, done = 0;
    while (done < FRAMES) {
      const n = this.engine.render(Math.min(128, FRAMES - done));
      if (!n) break;
      const l = this.engine.left(), r = this.engine.right();
      for (let i = 0; i < n; i++) {
        const j = done + i;
        if (mono) pcm[j] = pcm[j + FRAMES] = (l[i] + r[i]) * 0.5;
        else { pcm[j] = l[i]; pcm[j + FRAMES] = r[i]; }
        const amplitude = Math.max(Math.abs(pcm[j]), Math.abs(pcm[j + FRAMES]));
        if (peaks) peaks[j >> 7] = Math.max(peaks[j >> 7], amplitude);
        else peak = Math.max(peak, amplitude);
      }
      done += n;
    }
    if (done < FRAMES) pcm.copyWithin(done, FRAMES, FRAMES + done);
    return { peaks, pcm: pcm.subarray(0, done * 2), ended: done < FRAMES, position: this.engine.position,
      gain: this.fixed ?? songGain(this.profile, peak) };
  }

  next() {
    const block = this.pending ?? this.read();
    if (!block.pcm.length) return block;
    if (this.fixed === null || this.limitPeaks) this.pending = block.ended ? undefined : this.read();
    const { pcm, peaks } = block, n = pcm.length / 2;
    if (peaks) {
      // Each 128-frame ramp starts and ends below the current chunk's safe
      // gain. Look ahead one chunk (~3 ms), including across transfers and
      // after seeks. Recover toward the song gain with a 60 ms time constant.
      // Sound Canvas drum transients have higher intersample peaks. Leave
      // another 1.4 dB for reconstruction on the output device.
      const ceiling = this.profile === Profile.SoundCanvas ? 0.68 : CEILING;
      let gain = Math.min(this.gain!, ceiling / peaks[0]);
      for (let i = 0; i < n; i += 128) {
        const j = i / 128;
        const next = peaks[j + 1] ?? this.pending?.peaks?.[0] ?? 0;
        const release = gain + (block.gain - gain) * RELEASE;
        const end = Math.min(release, ceiling / Math.max(peaks[j], next));
        const count = Math.min(128, n - i);
        for (let k = 0; k < count; k++) {
          const g = gain + (end - gain) * (k + 1) / count;
          pcm[i + k] *= g;
          pcm[n + i + k] *= g;
        }
        gain = end;
      }
      this.gain = gain;
      return block;
    }
    const start = this.gain ?? block.gain;
    const end = this.gain = Math.min(start, this.pending?.gain ?? start);
    for (let i = 0; i < n; i++) {
      const g = start + (end - start) * (i + 1) / n;
      pcm[i] *= g;
      pcm[i + n] *= g;
    }
    return block;
  }
}
