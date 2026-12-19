import type { SynthEngine } from '../core/engines';

// Up to two seconds of PCM can be in flight, even with a suspended context.
// Start on a smaller reserve, then return a credit per consumed block.
const CREDITS = 44;
const START = 5;
export class CanvasStream implements SynthEngine {
  private blocks: Float32Array[] = [];
  private cursor = 0;
  private requested = false;
  private started = false;
  private ended = false;
  private l = new Float32Array(4096);
  private r = new Float32Array(4096);
  underruns = 0;
  constructor(private port: MessagePort, public position: number, readonly duration: number,
    private onError: (error: string) => void) {
    this.listen();
  }

  private listen() {
    this.port.onmessage = ({ data }) => {
      if (data.error) {
        this.ended = true;
        this.onError(data.error);
        return;
      }
      if (data.pcm.length) this.blocks.push(data.pcm);
      this.ended = data.ended;
    };
  }

  replace(port: MessagePort, position: number) {
    this.free();
    this.port = port;
    this.position = position;
    this.cursor = 0;
    this.blocks.length = 0;
    this.started = this.ended = this.requested = false;
    this.listen();
  }

  free() {
    this.port.onmessage = null;
    this.port.close();
  }

  seek() { throw Error('Seeking requires a new Sound Canvas stream'); }
  left() { return this.l; }
  right() { return this.r; }

  render(frames: number) {
    if (!this.requested) {
      this.port.postMessage(CREDITS);
      this.requested = true;
    }
    this.l.fill(0, 0, frames);
    this.r.fill(0, 0, frames);
    if (!this.started && this.blocks.length < START && !this.ended) return frames;
    this.started = true;
    let done = 0;
    while (this.blocks.length && done < frames) {
      const pcm = this.blocks[0], n = pcm.length / 2;
      const take = Math.min(n - this.cursor, frames - done);
      for (let i = 0; i < take; i++) {
        this.l[done + i] = pcm[this.cursor + i];
        this.r[done + i] = pcm[n + this.cursor + i];
      }
      done += take;
      this.cursor += take;
      if (this.cursor === n) {
        this.blocks.shift();
        this.cursor = 0;
        if (!this.ended) this.port.postMessage(1);
      }
    }
    this.position = Math.min(this.duration, this.position + done / 44100);
    if (this.ended) return done;
    if (done < frames) this.underruns++;
    return frames;
  }
}
