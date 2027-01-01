// Offline measurement for WAV export and bundled presets. Live playback also uses songGain for new peaks.
// Port of SongLevel.swift; see there for the reasoning.
import type { Engines } from '../../engines/dist/engines.mjs';
import { makeEngine, MAX_FRAMES } from './engines';
import type { MIDIFile } from './midi';
import { isMono, maxGain, Profile } from './profile';

const f = Math.fround;

export const CEILING = f(0.8); // about -2 dBFS
export const LEAD_IN = 6.0;
export const SHORTEST_SLICE = 12.0;
/** Slices per song. Fixed rather than one per core, so every machine measures the same level. */
export const SLICES = 8;

// Bundled renders are measured at unity, before the playback limiter.
// Cap boosts at +12 dB relative to ordinary playback even for very sparse files.
export function albumGain(profile: Profile, lufs: number): number {
  return Math.min(10 ** ((-16 - lufs) / 20), maxGain(profile) * 4);
}

export function songGain(profile: Profile, peak: number): number {
  const mg = f(maxGain(profile));
  return f(peak * mg) > CEILING ? f(CEILING / peak) : mg;
}

export interface Slice {
  start: number;
  end: number | null; // null: to the end of the song, release tail included
}

export function slices(duration: number, atMost = SLICES): Slice[] {
  const count = Math.max(1, Math.min(atMost, Math.trunc(duration / SHORTEST_SLICE)));
  const length = duration / count;
  return Array.from({ length: count }, (_, i) => ({
    start: length * i,
    end: i === count - 1 ? null : length * (i + 1),
  }));
}

/** The largest sample one slice produces before any gain. */
export function measureSlicePeak(E: Engines, midi: MIDIFile, smf: Uint8Array, profile: Profile, slice: Slice,
  sampleRate: number, hasSoundFont: boolean): number {
  const engine = makeEngine(E, profile, midi, smf, sampleRate, hasSoundFont);
  try {
    const from = Math.max(0, slice.start - LEAD_IN);
    if (from > 0) engine.seek(from);
    let unmeasured = Math.trunc((slice.start - from) * sampleRate);
    const stop = slice.end ?? Math.max(midi.duration, engine.duration) + 15;
    let remaining = Math.trunc((stop - from) * sampleRate);
    const mono = isMono(profile);
    let peak = 0;
    while (remaining > 0) {
      const n = engine.render(Math.min(MAX_FRAMES, remaining));
      if (n <= 0) break;
      const l = engine.left(), r = engine.right();
      const first = Math.min(unmeasured, n);
      unmeasured -= first;
      for (let i = first; i < n; i++) {
        peak = mono ? Math.max(peak, Math.abs(f(f(l[i] + r[i]) * 0.5))) : Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
      }
      remaining -= n;
    }
    return peak;
  } finally {
    engine.free();
  }
}
