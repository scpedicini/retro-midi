import type { SynthEngine } from '../core/engines';

// 2048 frames per block. Windows modes can start after rendering 93 ms
// of PCM and run up to 557 ms ahead. The heavier Sound Canvas needs more.
const WINDOWS = { start: 2, credits: 12 };
const CANVAS = { start: 5, credits: 44 };

export class PCMStream implements SynthEngine {
  private blocks: { pcm: Float32Array; position?: number }[] = [];
  private reserve: typeof WINDOWS;
  private cursor = 0;
  private requested = false;
  private started = false;
  private ended = false;
  private l = new Float32Array(4096);
  private r = new Float32Array(4096);
  underruns = 0;
  constructor(private port: MessagePort, public position: number, public duration: number,
    private onError: (error: string) => void, windows = false) {
    this.reserve = windows ? WINDOWS : CANVAS;
    this.listen();
  }

  private listen() {
    this.port.onmessage = ({ data }) => {
      if (data.error) {
        this.ended = true;
        this.onError(data.error);
        return;
      }
      if (data.duration !== undefined) this.duration = data.duration;
      if (data.pcm.length) this.blocks.push(data);
      this.ended = data.ended;
    };
  }

  replace(port: MessagePort, position: number) {
    this.free();
    this.port = port;
    this.position = position;
    this.cursor = this.underruns = 0;
    this.blocks.length = 0;
    this.started = this.ended = this.requested = false;
    this.listen();
  }

  free() {
    this.port.onmessage = null;
    this.port.close();
  }

  seek() { throw Error('Seeking requires a new stream'); }
  left() { return this.l; }
  right() { return this.r; }

  render(frames: number) {
    if (!this.requested) {
      this.port.postMessage(this.reserve.credits);
      this.requested = true;
    }
    this.l.fill(0, 0, frames);
    this.r.fill(0, 0, frames);
    if (!this.started && this.blocks.length < this.reserve.start && !this.ended) return frames;
    this.started = true;
    let done = 0;
    while (this.blocks.length && done < frames) {
      const { pcm, position } = this.blocks[0], n = pcm.length / 2;
      const take = Math.min(n - this.cursor, frames - done);
      for (let i = 0; i < take; i++) {
        this.l[done + i] = pcm[this.cursor + i];
        this.r[done + i] = pcm[n + this.cursor + i];
      }
      this.position = Math.min(this.duration, this.position + take / 44100);
      done += take;
      this.cursor += take;
      if (this.cursor === n) {
        // FM and FluidSynth report their own transport clock (including seek clamps).
        if (position !== undefined) this.position = position;
        this.blocks.shift();
        this.cursor = 0;
        if (!this.ended) this.port.postMessage(1);
      }
    }
    if (this.ended) return done;
    if (done < frames) {
      this.underruns++;
      this.started = false; // rebuild the reserve instead of stuttering block by block
    }
    return frames;
  }
}
