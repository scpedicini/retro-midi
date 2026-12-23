// The synth engines over the WASM module. Port of ADLEngine and FluidEngine in Engines.swift.
import type { Engines } from '../../engines/dist/engines.mjs';
import { MIDIFile } from './midi';
import { Profile } from './profile';

export class EngineError extends Error {}

/** The largest block an engine renders in one call. */
export const MAX_FRAMES = 4096;

/** Where the sound font lives in each WASM instance's in-memory file system. */
export const SOUND_FONT_PATH = '/gm.sf2';

export interface SynthEngine {
  readonly position: number;
  /** Song length as this engine measures it (it can differ from the file's after channel mapping). */
  readonly duration: number;
  /** Renders up to `frames` (at most MAX_FRAMES) frames into the engine's `left`/`right` views.
   *  Returns how many frames were produced; 0 means the song (including its release tail) is over. */
  render(frames: number): number;
  seek(seconds: number): void;
  /** The output of the last render; valid until the next call into the module. */
  left(): Float32Array;
  right(): Float32Array;
  free(): void;
}

/** Allocates WASM memory, throwing (rather than returning address 0) when it runs out. */
export function alloc(E: Engines, bytes: number): number {
  const p = E._malloc(Math.max(1, bytes));
  if (!p) throw new EngineError('Out of memory');
  return p;
}

/** Output buffers in WASM memory, shared by an engine's renders. */
class Buffers {
  readonly l: number;
  readonly r: number;
  constructor(private E: Engines) {
    this.l = alloc(E, MAX_FRAMES * 4);
    try {
      this.r = alloc(E, MAX_FRAMES * 4);
    } catch (e) {
      E._free(this.l);
      throw e;
    }
  }
  left(n = MAX_FRAMES) { return new Float32Array(this.E.HEAPF32.buffer, this.l, n); }
  right(n = MAX_FRAMES) { return new Float32Array(this.E.HEAPF32.buffer, this.r, n); }
  free() { this.E._free(this.l); this.E._free(this.r); }
}

function copyIn(E: Engines, bytes: Uint8Array): number {
  const p = alloc(E, bytes.length);
  E.HEAPU8.set(bytes, p);
  return p;
}

/** libADLMIDI wraps to 0:00 when asked to seek past the song's last event, which can sit a
 *  second or more before its reported length. Finds the furthest point that seeks correctly, on a
 *  device of its own: seeking leaves programs behind that rewinding doesn't clear. It takes a
 *  while on long files, so only do this on demand in a worker. */
export function adlSeekLimit(E: Engines, smf: Uint8Array, sampleRate: number): number | null {
  const probe = E._adl_init(sampleRate);
  if (!probe) return null;
  try {
    E._adl_setLoopEnabled(probe, 0);
    const data = copyIn(E, smf);
    const rc = E._adl_openData(probe, data, smf.length);
    E._free(data);
    if (rc !== 0) return null;
    let lo = 0, hi = E._adl_totalTimeLength(probe);
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      E._adl_positionSeek(probe, mid);
      if (Math.abs(E._adl_positionTell(probe) - mid) < 0.01) lo = mid; else hi = mid;
    }
    return lo;
  } finally {
    E._adl_close(probe);
  }
}

export function makeEngine(E: Engines, profile: Profile, midi: MIDIFile, smf: Uint8Array, sampleRate: number,
  hasSoundFont: boolean): SynthEngine {
  if (profile === Profile.SoundCanvas) throw new EngineError('Sound Canvas needs its own worker');
  if (profile === Profile.Win98) {
    if (!hasSoundFont) throw new EngineError('Windows 98 mode needs GM.SF2: use File > Locate GM.SF2...');
    return new FluidEngine(E, midi, smf, sampleRate);
  }
  if (profile === Profile.PCSpeaker) return new PCSpeakerEngine(E, smf);
  return new ADLEngine(E, smf, profile, sampleRate);
}

// The PC speaker (Sources/CSpeakers/pcspeaker.c, shared with the Mac app). Always 44.1 kHz.

export class PCSpeakerEngine implements SynthEngine {
  private dev: number;
  private buf: Buffers;

  constructor(private E: Engines, smf: Uint8Array) {
    const data = copyIn(E, smf);
    const dev = E._rm_pcspk_new(data, smf.length);
    E._free(data);
    if (!dev) throw new EngineError("The PC speaker can't play this file");
    try {
      this.buf = new Buffers(E);
    } catch (e) {
      E._rm_pcspk_free(dev);
      throw e;
    }
    this.dev = dev;
  }

  get position() { return this.E._rm_pcspk_position(this.dev); }
  get duration() { return this.E._rm_pcspk_duration(this.dev); }
  /** The divisor the 8253 holds on the current 120 Hz tick (0: speaker off). */
  get divisor() { return this.E._rm_pcspk_divisor(this.dev); }
  left() { return this.buf.left(); }
  right() { return this.buf.right(); }
  render(frames: number): number {
    return this.E._rm_pcspk_render(this.dev, this.buf.l, this.buf.r, Math.min(frames, MAX_FRAMES));
  }
  seek(seconds: number) { this.E._rm_pcspk_seek(this.dev, seconds); }
  free() {
    this.E._rm_pcspk_free(this.dev);
    this.buf.free();
  }
}

// OPL FM through libADLMIDI

export class ADLEngine implements SynthEngine {
  private dev: number;
  private buf: Buffers;
  private filter = 0;
  private ended = false;
  private pendingSeek: number | null = null; // applied at the start of the next block

  seekLimit: number | null = null;

  constructor(private E: Engines, private smf: Uint8Array, profile: Profile, private sampleRate: number) {
    // shim.c applies the bank, volume model and emulator the Mac app uses for this profile.
    const dev = E._rm_adl_new(sampleRate, profile === Profile.Win31 ? 0 : 1);
    if (!dev) throw new EngineError('libADLMIDI failed to start');
    try {
      const data = copyIn(E, smf);
      const rc = E._adl_openData(dev, data, smf.length);
      E._free(data);
      if (rc !== 0) throw new EngineError('libADLMIDI: ' + E.UTF8ToString(E._adl_errorInfo(dev)));
      if (profile === Profile.Win31) {
        this.filter = E._rm_card_new(sampleRate);
        if (!this.filter) throw new EngineError('Out of memory');
      }
      this.buf = new Buffers(E);
    } catch (e) {
      E._free(this.filter);
      E._adl_close(dev);
      throw e;
    }
    this.dev = dev;
  }

  /** The furthest point that seeks correctly, found on first use unless passed in. */
  private get lastSeekable(): number {
    this.seekLimit ??= adlSeekLimit(this.E, this.smf, this.sampleRate) ?? this.E._adl_totalTimeLength(this.dev);
    return this.seekLimit;
  }

  get position() { return this.pendingSeek ?? this.E._adl_positionTell(this.dev); }
  get duration() { return this.E._adl_totalTimeLength(this.dev); }
  left() { return this.buf.left(); }
  right() { return this.buf.right(); }

  render(frames: number): number {
    const E = this.E;
    if (this.pendingSeek !== null) {
      E._adl_panic(this.dev);
      // Seeking replays events up to the target but keeps programs set later in the song.
      E._adl_reset(this.dev);
      if (this.filter) E._rm_card_reset(this.filter);
      E._adl_positionSeek(this.dev, this.pendingSeek);
      this.pendingSeek = null;
    }
    if (this.ended) return 0;
    const produced = Math.max(0, E._rm_adl_render(this.dev, Math.min(frames, MAX_FRAMES), this.buf.l, this.buf.r, this.filter));
    if (produced < frames && E._adl_atEnd(this.dev) !== 0) this.ended = produced === 0;
    return produced;
  }

  seek(seconds: number) {
    this.pendingSeek = Math.min(Math.max(0, seconds), this.lastSeekable);
    this.ended = false;
  }

  free() {
    this.E._free(this.filter);
    this.E._adl_close(this.dev);
    this.buf.free();
  }
}

// Sample playback through FluidSynth

export class FluidEngine implements SynthEngine {
  private settings: number;
  private synth: number;
  private player: number;
  private smfPtr: number;
  private buf: Buffers;
  private scratch: number;
  private tailFrames: number | null = null; // reverb tail still to render after the last event
  private ended = false;
  private pendingPosition: number | null = null; // shown until the pending seek has been rendered
  private pendingSeekTick: number | null = null; // applied at the start of the next block
  private loaded = false; // FluidSynth reads the file on the player's first block

  constructor(private E: Engines, private midi: MIDIFile, private smf: Uint8Array, private sampleRate: number) {
    // FluidSynth's player rejects these while loading, which would otherwise just be silence.
    if (midi.format === 2) throw new EngineError("Win98 mode can't play format-2 MIDI files");
    if (midi.division & 0x8000) throw new EngineError("Win98 mode can't play SMPTE-timed MIDI files");
    const s = E._rm_fluid_settings(sampleRate);
    if (!s) throw new EngineError('FluidSynth failed to start');
    const path = E.stringToNewUTF8(SOUND_FONT_PATH);
    const sy = E._rm_fluid_synth(s, path); // loads the sound font, linear interpolation
    E._free(path);
    if (!sy) {
      E._delete_fluid_settings(s);
      throw new EngineError("Can't load gm.sf2");
    }
    const owned: (() => void)[] = [() => E._delete_fluid_synth(sy), () => E._delete_fluid_settings(s)];
    try {
      this.smfPtr = copyIn(E, smf);
      owned.unshift(() => E._free(this.smfPtr));
      this.buf = new Buffers(E);
      owned.unshift(() => this.buf.free());
      this.scratch = alloc(E, 128 * 4);
      owned.unshift(() => E._free(this.scratch));
      const p = E._rm_fluid_player(sy, this.smfPtr, smf.length);
      if (!p) throw new EngineError("FluidSynth can't play this file");
      this.player = p;
    } catch (e) {
      for (const release of owned) release();
      throw e;
    }
    this.settings = s;
    this.synth = sy;
  }

  private newPlayer(): number {
    const p = this.E._rm_fluid_player(this.synth, this.smfPtr, this.smf.length);
    if (!p) throw new EngineError("FluidSynth can't play this file");
    return p;
  }

  free() {
    const E = this.E;
    E._rm_fluid_player_free(this.player);
    E._delete_fluid_synth(this.synth);
    E._delete_fluid_settings(this.settings);
    E._free(this.smfPtr);
    E._free(this.scratch);
    this.buf.free();
  }

  get duration() { return this.midi.duration; }

  get position() {
    if (this.pendingPosition !== null) return this.pendingPosition;
    return Math.min(this.midi.duration, this.midi.secondsAtTick(this.E._fluid_player_get_current_tick(this.player)));
  }

  left() { return this.buf.left(); }
  right() { return this.buf.right(); }

  render(frames: number): number {
    const E = this.E;
    frames = Math.min(frames, MAX_FRAMES);
    if (this.pendingSeekTick !== null) {
      if (!this.loaded) {
        // The player ignores seeks until it has loaded the file, which happens on its first
        // block. Spend one silent block on that; notes it starts are cut.
        E._rm_fluid_render(this.synth, 64, this.scratch, this.scratch + 64 * 4);
        E._fluid_synth_all_sounds_off(this.synth, -1);
        this.loaded = true;
      }
      E._fluid_player_seek(this.player, this.pendingSeekTick);
      this.pendingSeekTick = null;
    }
    if (this.ended) return 0;
    E._rm_fluid_render(this.synth, frames, this.buf.l, this.buf.r);
    this.loaded = true;
    this.pendingPosition = null;
    if (this.tailFrames === null) {
      // Past the last event and every voice has finished (or 3 s have passed): let the reverb ring briefly.
      const tick = E._fluid_player_get_current_tick(this.player);
      const done = E._rm_fluid_player_done(this.player) !== 0;
      if (done || tick >= this.midi.lastTick) {
        const overrun = this.midi.secondsAtTick(tick) - this.midi.duration;
        if (done || E._fluid_synth_get_active_voice_count(this.synth) === 0 || overrun > 3) {
          this.tailFrames = Math.trunc(this.sampleRate * 0.4);
        }
      }
    }
    if (this.tailFrames !== null) {
      const t = this.tailFrames;
      this.tailFrames = t - frames;
      if (t - frames <= 0) this.ended = true;
    }
    return frames;
  }

  seek(seconds: number) {
    const E = this.E;
    E._fluid_synth_all_sounds_off(this.synth, -1);
    if (this.ended || this.tailFrames !== null) {
      // Build the new player first, so a failure leaves the old one in place.
      const p = this.newPlayer();
      E._rm_fluid_player_free(this.player);
      this.player = p;
      this.loaded = false;
    }
    // Stored rather than sent now: FluidSynth refuses a seek while another is still pending.
    const target = Math.min(Math.max(0, seconds), Math.max(0, this.midi.duration - 0.05));
    this.pendingSeekTick = this.midi.tickAtSeconds(target);
    this.pendingPosition = target;
    this.ended = false;
    this.tailFrames = null;
  }
}

/** Tries loading a sound font with FluidSynth, the way Windows 98 mode will. Returns why it can't
 *  be used, or null if it loads. */
export function checkSoundFont(E: Engines, bytes: Uint8Array): string | null {
  const file = '/check.sf2';
  E.FS.writeFile(file, bytes);
  try {
    const s = E._rm_fluid_settings(44100);
    if (!s) return 'FluidSynth failed to start';
    const path = E.stringToNewUTF8(file);
    const sy = E._rm_fluid_synth(s, path);
    E._free(path);
    if (sy) E._delete_fluid_synth(sy);
    E._delete_fluid_settings(s);
    return sy ? null : "FluidSynth can't read it (only uncompressed SoundFont 2 and DLS work)";
  } finally {
    E.FS.unlink(file);
  }
}
