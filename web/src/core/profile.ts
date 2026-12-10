// The three sound setups. Each one names the real hardware and driver data it reproduces.
// Port of Profile in Engines.swift.
export enum Profile { Win31 = 0, Win95 = 1, Win98 = 2 }

export const PROFILES = [Profile.Win31, Profile.Win95, Profile.Win98];

export function radioLabel(p: Profile): string {
  return ['Windows 3.1 - Sound Blaster (OPL2 FM)', 'Windows 95 - Sound Blaster 16 (OPL3 FM)',
    'Windows 98/XP - GS Wavetable SW Synth'][p];
}

export function shortName(p: Profile): string {
  return ['Win31 OPL2', 'Win95 OPL3', 'Win98 GS'][p];
}

export function hardwareLine(p: Profile): string {
  return ['Sound Blaster 2.0 / Yamaha YM3812 (OPL2)', 'Sound Blaster 16 / Yamaha YMF262 (OPL3)',
    'Microsoft GS Wavetable SW Synth'][p];
}

export function voiceLine(p: Profile): string {
  return ['MSADLIB.DRV patches, mono', 'Win9x FM driver patches (Fat Man)', 'Roland GS samples (GM.DLS)'][p];
}

/** The loudest this profile plays, chosen so sparse songs are similar in loudness on all three.
 *  A dense song would clip at this gain, so the level scan turns it down. */
export function maxGain(p: Profile): number {
  return [6.0, 2.2, 1.1][p];
}

export const isMono = (p: Profile) => p === Profile.Win31;
