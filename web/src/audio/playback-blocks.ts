import type { SynthEngine } from '../core/engines';
import { songGain } from '../core/level';
import { isMono, type Profile } from '../core/profile';

const FRAMES = 2048;

// An album preset has a known, constant gain. For other songs look one block
// ahead and ease down before a louder peak. Never raise it during quiet parts.
export class PlaybackBlocks {
  private pending?: ReturnType<PlaybackBlocks['read']>;
  private gain: number | null;

  constructor(private engine: SynthEngine, private profile: Profile, private fixed: number | null) {
    this.gain = fixed;
  }

  private read() {
    // libADLMIDI scheduling depends on the render size. Preserve the original
    // 128-frame calls, batching only the transfer across the worker boundary.
    const pcm = new Float32Array(FRAMES * 2);
    const mono = isMono(this.profile);
    let peak = 0, done = 0;
    while (done < FRAMES) {
      const n = this.engine.render(Math.min(128, FRAMES - done));
      if (!n) break;
      const l = this.engine.left(), r = this.engine.right();
      for (let i = 0; i < n; i++) {
        const j = done + i;
        if (mono) pcm[j] = pcm[j + FRAMES] = (l[i] + r[i]) * 0.5;
        else { pcm[j] = l[i]; pcm[j + FRAMES] = r[i]; }
        if (this.fixed === null) peak = Math.max(peak, Math.abs(pcm[j]), Math.abs(pcm[j + FRAMES]));
      }
      done += n;
    }
    if (done < FRAMES) pcm.copyWithin(done, FRAMES, FRAMES + done);
    return { pcm: pcm.subarray(0, done * 2), ended: done < FRAMES, position: this.engine.position,
      gain: this.fixed ?? songGain(this.profile, peak) };
  }

  next() {
    const block = this.pending ?? this.read();
    if (!block.pcm.length) return block;
    const start = this.gain ?? block.gain;
    if (this.fixed === null) this.pending = block.ended ? undefined : this.read();
    const end = this.gain = Math.min(start, this.pending?.gain ?? start);
    const { pcm } = block, n = pcm.length / 2;
    for (let i = 0; i < n; i++) {
      const g = start + (end - start) * (i + 1) / n;
      pcm[i] *= g;
      pcm[i + n] *= g;
    }
    return block;
  }
}
