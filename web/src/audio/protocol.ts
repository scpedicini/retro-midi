// Messages between the page and the audio worklet.
import type { Profile } from '../core/profile';

export type ToWorklet =
  | { type: 'load'; seq: number; profile: Profile; gain: number;
      position: number; duration: number; stream: MessagePort; playing: boolean }
  | { type: 'clear'; seq: number }
  | { type: 'playing'; seq: number; playing: boolean }
  | { type: 'seek'; seq: number; seconds: number; stream: MessagePort; resume: boolean }
  | { type: 'speakers'; on: boolean };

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
