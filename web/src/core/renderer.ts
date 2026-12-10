// Engine output -> song gain, mono, speakers. Port of Renderer in Engines.swift.
// Swift does this in 32-bit floats; Math.fround reproduces its rounding step by step. The speaker
// filter is the C one the Mac app also uses (Sources/CSpeakers), so the output is identical.
import type { Engines } from '../../engines/dist/engines.mjs';
import { alloc, EngineError, MAX_FRAMES, type SynthEngine } from './engines';
import { isMono, Profile } from './profile';

const f = Math.fround;

export class SpeakerSim {
  private state = 0;
  private l = 0;
  private r = 0;

  constructor(private E: Engines) {
    try {
      this.state = E._rm_speakers_new();
      if (!this.state) throw new EngineError('Out of memory');
      this.l = alloc(E, MAX_FRAMES * 4);
      this.r = alloc(E, MAX_FRAMES * 4);
    } catch (e) {
      this.free();
      throw e;
    }
  }

  process(left: Float32Array, right: Float32Array, frames: number) {
    const E = this.E;
    for (let done = 0; done < frames; done += MAX_FRAMES) {
      const n = Math.min(MAX_FRAMES, frames - done);
      new Float32Array(E.HEAPF32.buffer, this.l, n).set(left.subarray(done, done + n));
      new Float32Array(E.HEAPF32.buffer, this.r, n).set(right.subarray(done, done + n));
      E._rm_speakers_run(this.state, this.l, this.r, n);
      left.set(new Float32Array(E.HEAPF32.buffer, this.l, n), done);
      right.set(new Float32Array(E.HEAPF32.buffer, this.r, n), done);
    }
  }

  /** Freeing address 0 does nothing, so this is safe on a half-built filter. */
  free() {
    this.E._free(this.state);
    this.E._free(this.l);
    this.E._free(this.r);
  }
}

export class Renderer {
  cheapSpeakers = false;
  private speakers: SpeakerSim;

  /** Takes ownership of `engine`: it's freed with the renderer, or here if setting up fails. */
  constructor(E: Engines, readonly engine: SynthEngine, readonly profile: Profile, readonly gain: number) {
    try {
      this.speakers = new SpeakerSim(E);
    } catch (e) {
      engine.free();
      throw e;
    }
  }

  /** Fills `left`/`right` (at least `frames` long) and returns how many frames came from the song;
   *  the rest are silence. */
  render(left: Float32Array, right: Float32Array, frames: number): number {
    let done = 0;
    while (done < frames) {
      const n = this.engine.render(Math.min(frames - done, MAX_FRAMES));
      if (n <= 0) break;
      left.set(this.engine.left().subarray(0, n), done);
      right.set(this.engine.right().subarray(0, n), done);
      done += n;
    }
    left.fill(0, done, frames);
    right.fill(0, done, frames);
    const g = f(this.gain);
    const mono = isMono(this.profile);
    for (let i = 0; i < done; i++) {
      let l = f(left[i] * g), r = f(right[i] * g);
      if (mono) { const m = f(f(l + r) * 0.5); l = m; r = m; }
      left[i] = l;
      right[i] = r;
    }
    if (this.cheapSpeakers) this.speakers.process(left, right, frames);
    for (let i = 0; i < frames; i++) {
      left[i] = Math.min(1, Math.max(-1, left[i]));
      right[i] = Math.min(1, Math.max(-1, right[i]));
    }
    return done;
  }

  /** Frees the engine and the filter. */
  free() {
    this.engine.free();
    this.speakers.free();
  }
}
