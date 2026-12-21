// Synthesis runs ahead in workers. The audio thread consumes PCM and applies the live speaker switch.
import '../core/polyfill';
import { PCMStream } from './pcm-stream';
import createEngines, { type Engines } from '../../engines/dist/engines.mjs';
import { Profile } from '../core/profile';
import { Renderer } from '../core/renderer';
import type { FromWorklet, ToWorklet } from './protocol';

declare class AudioWorkletProcessor {
  readonly port: MessagePort;
  constructor(options?: unknown);
}
declare function registerProcessor(name: string, ctor: unknown): void;

const STATUS_EVERY = 1024; // frames, about 23 ms

class RetroMIDIProcessor extends AudioWorkletProcessor {
  private E: Engines | null = null;
  private queue: ToWorklet[] = [];
  private renderer: Renderer | null = null;
  private playing = false;
  private cheap = false;
  private seq = 0;
  private gen = 0; // seq of the last load, clear or seek
  private sinceStatus = 0;
  private spareRight = new Float32Array(128);

  constructor(options: { processorOptions: { wasm: ArrayBuffer } }) {
    super();
    this.port.onmessage = e => {
      if (this.E) this.command(e.data as ToWorklet);
      else this.queue.push(e.data as ToWorklet);
    };
    createEngines({ wasmBinary: options.processorOptions.wasm, print() {}, printErr() {} })
      .then(E => {
        this.E = E;
        this.post({ type: 'ready' });
        for (const m of this.queue.splice(0)) this.command(m);
      })
      .catch(e => this.post({ type: 'error', message: String(e) }));
  }

  private post(m: FromWorklet) { this.port.postMessage(m); }

  private status() {
    const r = this.renderer;
    this.post({
      type: 'status', seq: this.seq, playing: this.playing, hasRenderer: !!r,
      underruns: r?.engine instanceof PCMStream ? r.engine.underruns : 0,
      position: r ? r.engine.position : 0, duration: r ? r.engine.duration : 0,
    });
    this.sinceStatus = 0;
  }

  private command(m: ToWorklet) {
    const E = this.E!;
    switch (m.type) {
      case 'speakers':
        this.cheap = m.on;
        return;
      case 'load': {
        this.seq = m.seq;
        let error: string | null = null;
        try {
          const engine = new PCMStream(m.stream, m.position, m.duration,
            message => this.post({ type: 'streamError', gen: this.gen, message }), m.profile !== Profile.SoundCanvas);
          this.swap(new Renderer(E, engine, m.profile, m.gain), m.playing);
          this.gen = m.seq;
        } catch (e) {
          error = e instanceof Error ? e.message : String(e);
        }
        this.post({ type: 'loaded', seq: m.seq, error });
        break;
      }
      case 'clear':
        this.seq = m.seq;
        this.gen = m.seq;
        this.swap(null, false);
        break;
      case 'playing':
        this.seq = m.seq;
        this.playing = m.playing && !!this.renderer;
        break;
      case 'seek':
        this.seq = m.seq;
        if (this.renderer) {
          const engine = this.renderer.engine;
          if (engine instanceof PCMStream) engine.replace(m.stream, m.seconds);
          this.gen = m.seq;
          if (m.resume) this.playing = true;
        }
        break;
    }
    this.status();
  }

  private swap(r: Renderer | null, playing: boolean) {
    this.renderer?.free();
    this.renderer = r;
    this.playing = playing && !!r;
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const [left, right] = outputs[0];
    const n = left.length;
    const r = this.renderer;
    if (this.playing && r) {
      if (!right && this.spareRight.length < n) this.spareRight = new Float32Array(n);
      r.cheapSpeakers = this.cheap;
      if (r.render(left, right ?? this.spareRight, n) === 0) {
        this.playing = false;
        this.post({ type: 'finished', gen: this.gen });
      }
    }
    this.sinceStatus += n;
    if (r && this.sinceStatus >= STATUS_EVERY) this.status();
    return true;
  }
}

registerProcessor('retromidi', RetroMIDIProcessor);
