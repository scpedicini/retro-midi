// The page's side of the audio worklet: AudioOut in Player.swift. Commands go to the worklet by
// message; position and duration come back every ~23 ms. Until the worklet has applied the latest
// command, the values that command implies are reported instead.
import type { MapperMode } from '../core/midi';
import type { CanvasService } from './canvas-service';
import { Profile } from '../core/profile';
import type { FromWorklet, ToWorklet } from './protocol';
import type { Command } from './playback-worker';
import workletUrl from './worklet?worker&url';

export const SAMPLE_RATE = 44100;

export interface Source { file: Uint8Array; mapper: MapperMode; profile: Profile; gain: number | null }

export class SynthOutput {
  canvas?: CanvasService;
  onStreamError?: (message: string) => void;

  constructor(wasm: ArrayBuffer, protected synth: Worker) {
    this.synth.postMessage({ type: 'init', wasm } satisfies Command);
    this.synth.onerror = e => this.onStreamError?.(e.message || 'Playback worker failed');
  }

  setSoundFont(bytes: Uint8Array | null) { this.synth.postMessage({ type: 'sf2', bytes } satisfies Command); }

  protected connect(source: Source, position: number) {
    const { file, mapper, profile, gain } = source;
    if (profile === Profile.SoundCanvas) {
      this.synth.postMessage({ type: 'stop' } satisfies Command);
      return this.canvas!.connect(file, mapper, position);
    }
    const { port1, port2 } = new MessageChannel();
    this.synth.postMessage({ type: 'start', file, mapper, profile, gain, position, port: port1 } satisfies Command, [port1]);
    return port2;
  }
}

export class AudioOut extends SynthOutput {
  get underruns() { return this.status?.underruns ?? 0; }
  readonly ctx: AudioContext;
  private node: AudioWorkletNode | null = null;
  private ready: Promise<void>;
  private seq = 0;
  private gen = 0; // seq of the last load, clear or seek (see 'finished' in protocol.ts)
  private lastLoad: (Source & { seq: number }) | null = null;
  /** The hardware of the renderer the worklet built last (for tests and diagnostics). */
  loadedProfile: Profile | null = null;
  private status: Extract<FromWorklet, { type: 'status' }> | null = null;
  /** What the latest command implies, until a status with its seq arrives. */
  private expected: { seq: number; position: number | null; duration: number | null; hasRenderer: boolean } | null = null;
  private finished = false;
  private loadErrors = new Map<number, (error: string | null) => void>();
  private out: GainNode;

  constructor(wasm: ArrayBuffer, synth: Worker) {
    super(wasm, synth);
    this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'playback' });
    this.out = new GainNode(this.ctx);
    this.out.connect(this.ctx.destination);
    this.ready = this.ctx.audioWorklet.addModule(workletUrl).then(() => new Promise<void>((resolve, reject) => {
      const node = new AudioWorkletNode(this.ctx, 'retromidi', {
        numberOfInputs: 0, outputChannelCount: [2], processorOptions: { wasm: wasm.slice(0) },
      });
      node.port.onmessage = (e: MessageEvent<FromWorklet>) => {
        const m = e.data;
        if (m.type === 'ready') resolve();
        else if (m.type === 'error') reject(new Error(m.message));
        else this.onMessage(m);
      };
      node.connect(this.out);
      this.node = node;
    }));
  }

  whenReady() { return this.ready; }

  private onMessage(m: FromWorklet) {
    if (m.type === 'status') {
      this.status = m;
      if (this.expected && m.seq >= this.expected.seq) this.expected = null;
    } else if (m.type === 'streamError') {
      if (m.gen === this.gen) this.onStreamError?.(m.message);
    } else if (m.type === 'finished') {
      if (m.gen === this.gen) this.finished = true;
    } else if (m.type === 'loaded') {
      if (m.error === null && m.seq === this.lastLoad?.seq) this.loadedProfile = this.lastLoad.profile;
      this.loadErrors.get(m.seq)?.(m.error);
      this.loadErrors.delete(m.seq);
    }
  }

  private send(m: ToWorklet, transfer: Transferable[] = []) {
    this.ready.then(() => this.node!.port.postMessage(m, transfer));
  }

  /** Whether sound can play: browsers keep audio suspended until the page gets a click or key. */
  get running() { return this.ctx.state === 'running'; }

  /** Tries to start audio output. Only works during (or after) a click or key press. */
  start() {
    if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
  }

  setMuted(muted: boolean) { this.out.gain.value = muted ? 0 : 1; }

  /** Installs the stream. Errors during synthesis arrive separately via onStreamError. */
  load(file: Uint8Array, profile: Profile, mapper: MapperMode, gain: number | null, position: number, playing: boolean,
    duration: number): Promise<string | null> {
    const seq = ++this.seq;
    this.gen = seq;
    this.finished = false;
    this.expected = { seq, position, duration, hasRenderer: true };
    this.lastLoad = { seq, file, mapper, profile, gain };
    const result = new Promise<string | null>(resolve => this.loadErrors.set(seq, resolve));
    const stream = this.connect(this.lastLoad, position);
    this.send({ type: 'load', seq, profile, gain: profile === Profile.SoundCanvas ? gain! : 1,
      position, duration, stream, playing }, [stream]);
    return result;
  }

  clear() {
    const seq = ++this.seq;
    this.gen = seq;
    this.finished = false;
    this.expected = { seq, position: null, duration: null, hasRenderer: false };
    this.lastLoad = null;
    this.synth.postMessage({ type: 'stop' } satisfies Command);
    this.send({ type: 'clear', seq });
  }

  get hasRenderer(): boolean { return this.expected?.hasRenderer ?? this.status?.hasRenderer ?? false; }

  /** The renderer's position and duration, or null without one. */
  get position(): number | null {
    if (this.expected) return this.expected.position;
    return this.status?.hasRenderer ? this.status.position : null;
  }

  get duration(): number | null {
    if (this.expected) return this.expected.duration;
    return this.status?.hasRenderer ? this.status.duration : null;
  }

  setPlaying(playing: boolean) {
    const seq = ++this.seq;
    this.expected = { seq, position: this.position, duration: this.duration, hasRenderer: this.hasRenderer };
    this.send({ type: 'playing', seq, playing });
  }

  setCheapSpeakers(on: boolean) { this.send({ type: 'speakers', on }); }

  /** If the song had just finished, the seek wins: playback resumes when the user was playing. */
  seek(seconds: number, resume: boolean) {
    if (!this.hasRenderer) return;
    const seq = ++this.seq;
    this.gen = seq;
    this.finished = false;
    this.expected = { seq, position: seconds, duration: this.duration, hasRenderer: true };
    const stream = this.connect(this.lastLoad!, seconds);
    this.send({ type: 'seek', seq, seconds, resume, stream }, [stream]);
  }

  takeFinished(): boolean {
    const f = this.finished;
    this.finished = false;
    return f;
  }
}
