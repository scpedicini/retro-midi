// Messages between the page and the audio worklet.
import type { MapperMode } from '../core/midi';
import type { Profile } from '../core/profile';

export type ToWorklet =
  | { type: 'sf2'; bytes: Uint8Array | null }
  /** Builds a renderer for `file` and swaps it in (the old one stays if building fails). */
  | { type: 'load'; seq: number; file: Uint8Array; profile: Profile; mapper: MapperMode; gain: number;
      position: number; duration: number; stream?: MessagePort; playing: boolean; seekLimit: number | null }
  | { type: 'clear'; seq: number }
  | { type: 'playing'; seq: number; playing: boolean }
  | { type: 'seek'; seq: number; seconds: number; stream?: MessagePort; resume: boolean }
  | { type: 'speakers'; on: boolean }
  /** The FM seek limit for the renderer built by load `load`, if it's still the one playing. */
  | { type: 'seekLimit'; load: number; seconds: number };

export type FromWorklet =
  | { type: 'ready' }
  | { type: 'error'; message: string }
  | { type: 'loaded'; seq: number; error: string | null }
  /** Sent every ~23 ms while there's a renderer, and after every command. `seq` is the last
   *  command applied. */
  | { type: 'status'; seq: number; position: number; duration: number; playing: boolean; hasRenderer: boolean; underruns: number }
  /** The song ran out. `gen` is the seq of the last load, clear or seek: a finish only counts if
   *  nothing has replaced or moved the song since (play/pause don't matter). */
  | { type: 'streamError'; message: string; gen: number }
  | { type: 'finished'; gen: number };
