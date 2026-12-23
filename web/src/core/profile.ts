// The sound setups. Each one names the real hardware and driver data it reproduces.
// Port of Profile in Engines.swift.
export enum Profile { Win31 = 0, Win95 = 1, Win98 = 2, SoundCanvas = 3, PCSpeaker = 4 }

export const PROFILES = [Profile.Win31, Profile.Win95, Profile.Win98, Profile.SoundCanvas, Profile.PCSpeaker];

export function radioLabel(p: Profile): string {
  return ['Windows 3.1 - Sound Blaster (OPL2 FM)', 'Windows 95 - Sound Blaster 16 (OPL3 FM)',
    'Windows 98/XP - GS Wavetable SW Synth', 'Roland Sound Canvas', 'IBM PC Speaker'][p];
}

export function shortName(p: Profile): string {
  return ['Win31 OPL2', 'Win95 OPL3', 'Win98 GS', 'Roland Sound Canvas', 'PC Speaker'][p];
}

export function hardwareLine(p: Profile): string {
  return ['Sound Blaster 2.0 / Yamaha YM3812 (OPL2)', 'Sound Blaster 16 / Yamaha YMF262 (OPL3)',
    'Microsoft GS Wavetable SW Synth', 'Roland Sound Canvas', 'IBM PC speaker / Intel 8253 timer'][p];
}

export function voiceLine(p: Profile): string {
  return ['MSADLIB.DRV patches, mono', 'Win9x FM driver patches (Fat Man)', 'Roland GS samples (GM.DLS)', 'Original Roland ROMs (emulated)',
    'Single-voice square wave, mono'][p];
}

/** Fixed gain for the Sound Canvas and the PC speaker. The Windows modes reduce this gain for loud songs. */
export function maxGain(p: Profile): number {
  return [6.0, 2.2, 1.1, 1.8, 1.0][p];
}

/** Plays every song at maxGain, with no level to measure. A speaker driven by one bit has a
 *  single loudness. */
export const hasFixedLevel = (p: Profile) => p === Profile.SoundCanvas || p === Profile.PCSpeaker;

export const isMono = (p: Profile) => p === Profile.Win31 || p === Profile.PCSpeaker;
