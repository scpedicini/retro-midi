// Renders a whole song to a WAV file, like Exporter in Player.swift.
import type { Engines } from '../../engines/dist/engines.mjs';
import { makeEngine } from './engines';
import { measureSlicePeak, slices, songGain } from './level';
import type { MapperMode, MIDIFile } from './midi';
import type { SynthEngine } from './engines';
import { hasFixedLevel, maxGain, Profile } from './profile';
import { Renderer, SpeakerSim } from './renderer';
import { PlaybackBlocks } from '../audio/playback-blocks';
import { WavWriter } from './wav';

export const SAMPLE_RATE = 44100;

/** The song's peak, measured slice by slice on this thread. */
export function measurePeak(E: Engines, midi: MIDIFile, profile: Profile, mapper: MapperMode,
  hasSoundFont: boolean): number {
  const smf = midi.smfData(mapper);
  return Math.max(0, ...slices(midi.duration).map(s =>
    measureSlicePeak(E, midi, smf, profile, s, SAMPLE_RATE, hasSoundFont)));
}

/** `peak` is the song's measured level if already known; otherwise it is measured here.
 *  `progress` gets the fraction done now and then. */
export function renderWav(E: Engines, midi: MIDIFile, profile: Profile, mapper: MapperMode, cheapSpeakers: boolean,
  hasSoundFont: boolean, peak?: number, progress?: (done: number) => void, canvas?: SynthEngine,
  albumGain?: number | null): { wav: Uint8Array; gain: number } {
  if (profile === Profile.SoundCanvas && !canvas) throw Error('Sound Canvas ROMs required');
  // Use the identical 128-frame synth schedule and peak protection as the player.
  if (albumGain != null) {
    const engine = canvas ?? makeEngine(E, profile, midi, midi.smfData(mapper), SAMPLE_RATE, hasSoundFont);
    let speakers: SpeakerSim | undefined;
    try {
      if (cheapSpeakers) speakers = new SpeakerSim(E);
      const blocks = new PlaybackBlocks(engine, profile, albumGain);
      const writer = new WavWriter(SAMPLE_RATE);
      const maxFrames = Math.trunc((midi.duration + 15) * SAMPLE_RATE);
      for (let total = 0; total < maxFrames;) {
        const { pcm, ended } = blocks.next();
        const n = pcm.length / 2;
        const l = pcm.subarray(0, n), r = pcm.subarray(n);
        speakers?.process(l, r, n);
        writer.append(l, r, n);
        if (ended) break;
        total += n;
        if (progress && total % (4096 * 64) === 0) progress(Math.min(1, total / (midi.duration * SAMPLE_RATE)));
      }
      return { wav: writer.finish(), gain: albumGain };
    } finally {
      speakers?.free();
      engine.free();
    }
  }
  const gain = hasFixedLevel(profile) ? maxGain(profile) : songGain(profile, peak ?? measurePeak(E, midi, profile, mapper, hasSoundFont));
  const engine = canvas ?? makeEngine(E, profile, midi, midi.smfData(mapper), SAMPLE_RATE, hasSoundFont);
  const renderer = new Renderer(E, engine, profile, gain);
  try {
    renderer.cheapSpeakers = cheapSpeakers;
    const chunk = 4096;
    const l = new Float32Array(chunk), r = new Float32Array(chunk);
    const writer = new WavWriter(SAMPLE_RATE);
    const maxFrames = Math.trunc((midi.duration + 15) * SAMPLE_RATE);
    let total = 0;
    while (total < maxFrames) {
      const n = renderer.render(l, r, chunk);
      if (n === 0) break;
      writer.append(l, r, n);
      total += n;
      if (progress && total % (chunk * 64) === 0) progress(Math.min(1, total / (midi.duration * SAMPLE_RATE)));
    }
    return { wav: writer.finish(), gain };
  } finally {
    renderer.free();
  }
}
