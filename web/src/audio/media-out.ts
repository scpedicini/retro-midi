// Firefox on Android can underrun its low-latency Web Audio output even for
// a single sine wave (Mozilla 2087144). Use the regular media mixer there,
// without ever opening an AudioContext. The synth still works in small blocks.
import createEngines, { type Engines } from '../../engines/dist/engines.mjs';
import type { MapperMode } from '../core/midi';
import { Profile } from '../core/profile';
import { SpeakerSim } from '../core/renderer';
import { toInt16, wavHeader } from '../core/wav';
import { SAMPLE_RATE, type Source, SynthOutput } from './out';

async function control() {
  const sw = navigator.serviceWorker;
  const script = new URL('/midi-stream.js', location.href).href;
  if (sw.controller && sw.controller.scriptURL !== script) return false;
  await sw.register(script);
  await sw.ready;
  if (!sw.controller) await new Promise(resolve => sw.addEventListener('controllerchange', resolve, { once: true }));
  return sw.controller?.scriptURL === script;
}

export async function mediaOutput(engineBytes: Promise<ArrayBuffer>, synth: Worker) {
  try {
    const ready = await Promise.race([control(), new Promise<false>(r => setTimeout(() => r(false), 2000))]);
    if (!ready) return null;
    const wasm = await engineBytes;
    return new MediaOut(wasm, synth, await createEngines({ wasmBinary: wasm, print() {}, printErr() {} }));
  } catch { /* Private mode or untrusted HTTPS can block service workers. */ }
  return null;
}

export class MediaOut extends SynthOutput {
  private audio = new Audio();
  private source: Source | null = null;
  private offset = 0;
  private playing = false;
  private speakers = false;
  private filter?: SpeakerSim;
  private sink?: MessagePort;
  private port?: MessagePort;
  private requested = 0;
  private complete = false;
  private retried = false;
  private lastTime = 0;
  private heartbeat?: number;
  duration: number | null = null;
  underruns = 0;

  constructor(wasm: ArrayBuffer, synth: Worker, private E: Engines) {
    super(wasm, synth);
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.source !== navigator.serviceWorker.controller || event.data?.type !== 'midi-stream') return;
      const sink = event.ports[0];
      if (!this.source || this.audio.src !== event.data.url || this.sink) {
        sink.postMessage(null);
        sink.close();
        return;
      }
      this.sink = sink;
      // Firefox retires the service worker after ~60 s even with an open
      // response and active MessagePort. Deliver a worker event while streaming.
      this.heartbeat = window.setInterval(() => {
        navigator.serviceWorker.controller?.postMessage({ type: 'midi-stream-active' });
      }, 10000);
      // The synth determines the exact release tail. Close the stream at EOF.
      const seconds = Math.max(0, this.duration! - this.offset) + 15;
      sink.postMessage(wavHeader(SAMPLE_RATE, Math.min(0xffffffd8, Math.ceil(seconds * SAMPLE_RATE) * 4)));
      const source = this.source;
      const port = this.port = this.connect(source, this.offset);
      port.onmessage = ({ data }) => {
        if (port !== this.port) return;
        if (data.error) return this.onStreamError?.(data.error);
        if (data.duration !== undefined) this.duration = data.duration;
        const pcm: Float32Array = data.pcm;
        const n = pcm.length / 2, l = pcm.subarray(0, n), r = pcm.subarray(n);
        if (source.profile === Profile.SoundCanvas) {
          for (let i = 0; i < pcm.length; i++) pcm[i] *= source.gain!;
        }
        if (this.speakers) (this.filter ??= new SpeakerSim(this.E)).process(l, r, n);
        const samples = new Int16Array(pcm.length);
        for (let i = 0; i < n; i++) {
          samples[2 * i] = toInt16(l[i]);
          samples[2 * i + 1] = toInt16(r[i]);
        }
        if (n) sink.postMessage(new Uint8Array(samples.buffer), [samples.buffer]);
        if (data.ended) {
          this.complete = true;
          this.disconnect();
        }
      };
      this.fill();
    });
    this.audio.ontimeupdate = () => {
      // Firefox jumps to the header length on EOF, even for a truncated stream.
      if (!this.audio.ended && this.audio.currentTime <= this.requested * 2048 / SAMPLE_RATE) {
        this.lastTime = this.audio.currentTime;
        this.fill();
      }
    };
    this.audio.onwaiting = () => {
      if (this.audio.currentTime > 0) {
        this.underruns++;
        this.fill(64);
      }
    };
    this.audio.onerror = () => { if (this.audio.error) this.recover(); };
  }

  // A lost media response can look exactly like a normal end to the decoder.
  private recover() {
    if (!this.source) return;
    if (this.retried) return this.onStreamError?.('Firefox could not play the audio stream');
    const position = this.offset + this.lastTime;
    this.reset();
    this.offset = position;
    this.retried = true;
    this.start();
  }

  // Bound synthesis even if Firefox reads ahead aggressively or playback pauses.
  private fill(reserve = 32) {
    if (!this.port || !this.playing) return;
    const target = Math.floor(this.audio.currentTime * SAMPLE_RATE / 2048) + reserve;
    if (target > this.requested) {
      this.port.postMessage(target - this.requested);
      this.requested = target;
    }
  }

  private disconnect() {
    clearInterval(this.heartbeat);
    this.port?.close();
    this.port = undefined;
    this.sink?.postMessage(null);
    this.sink?.close();
    this.sink = undefined;
    this.filter?.free();
    this.filter = undefined;
  }

  private reset() {
    this.disconnect();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.requested = this.lastTime = 0;
    this.complete = false;
  }

  whenReady() { return Promise.resolve(); }
  get loadedProfile() { return this.source?.profile ?? null; }
  get hasRenderer() { return !!this.source; }
  get position() { return this.duration === null ? null : Math.min(this.duration, this.offset + this.audio.currentTime); }
  get running() { return !this.audio.paused; }
  setMuted(muted: boolean) { this.audio.muted = muted; }
  setCheapSpeakers(on: boolean) {
    this.speakers = on;
    if (!on) {
      this.filter?.free();
      this.filter = undefined;
    }
  }

  takeFinished() {
    if (!this.audio.ended) return false;
    if (this.complete) return true;
    this.recover();
    return false;
  }

  start() {
    if (!this.source || !this.playing) return;
    if (!this.audio.hasAttribute('src')) this.audio.src = '/_midi_stream/' + crypto.randomUUID() + '.wav';
    if (this.audio.paused && !this.audio.ended) void this.audio.play().catch(() => { /* retry on user activation */ });
    this.fill();
  }

  setPlaying(playing: boolean) {
    this.playing = playing;
    if (playing) this.start();
    else this.audio.pause();
  }

  async load(file: Uint8Array, profile: Profile, mapper: MapperMode, gain: number | null, position: number,
    playing: boolean, duration: number) {
    this.source = { file, mapper, profile, gain };
    this.duration = duration;
    this.seek(position, playing);
    return null;
  }

  seek(seconds: number, resume: boolean) {
    this.reset();
    this.underruns = 0;
    this.retried = false;
    this.offset = seconds;
    this.setPlaying(resume);
  }

  clear() {
    this.source = this.duration = null;
    this.playing = false;
    this.reset();
    this.synth.postMessage({ type: 'stop' });
  }
}
