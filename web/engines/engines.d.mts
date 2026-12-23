// Types for the Emscripten module built by engines/build.sh (copied next to engines.mjs).
export interface Engines {
  HEAPU8: Uint8Array;
  HEAPF32: Float32Array;
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    unlink(path: string): void;
    analyzePath(path: string): { exists: boolean };
  };
  UTF8ToString(ptr: number): string;
  stringToNewUTF8(s: string): number;
  _malloc(n: number): number;
  _free(ptr: number): void;
  // libADLMIDI (through shim.c where settings matter)
  _rm_adl_new(sampleRate: number, profile: number): number;
  _rm_adl_emulator(dev: number): number;
  _rm_card_new(sampleRate: number): number;
  _rm_card_reset(filter: number): void;
  _rm_adl_render(dev: number, frames: number, left: number, right: number, filter: number): number;
  _adl_init(sampleRate: number): number;
  _adl_setLoopEnabled(dev: number, on: number): void;
  _adl_openData(dev: number, data: number, size: number): number;
  _adl_errorInfo(dev: number): number;
  _adl_totalTimeLength(dev: number): number;
  _adl_positionSeek(dev: number, seconds: number): void;
  _adl_positionTell(dev: number): number;
  _adl_positionRewind(dev: number): void;
  _adl_reset(dev: number): void;
  _adl_panic(dev: number): void;
  _adl_atEnd(dev: number): number;
  _adl_close(dev: number): void;
  // Cheap speakers (Sources/CSpeakers)
  _rm_speakers_new(): number;
  _rm_speakers_run(state: number, left: number, right: number, frames: number): void;
  // The PC speaker (Sources/CSpeakers/pcspeaker.c)
  _rm_pcspk_new(smf: number, size: number): number;
  _rm_pcspk_free(dev: number): void;
  _rm_pcspk_duration(dev: number): number;
  _rm_pcspk_position(dev: number): number;
  _rm_pcspk_seek(dev: number, seconds: number): void;
  _rm_pcspk_render(dev: number, left: number, right: number, frames: number): number;
  _rm_pcspk_divisor(dev: number): number;
  // FluidSynth
  _rm_fluid_settings(sampleRate: number): number;
  _rm_fluid_synth(settings: number, path: number): number;
  _rm_fluid_player(synth: number, smf: number, size: number): number;
  _rm_fluid_player_free(player: number): void;
  _rm_fluid_player_done(player: number): number;
  _rm_fluid_render(synth: number, frames: number, left: number, right: number): number;
  _fluid_player_get_current_tick(player: number): number;
  _fluid_player_seek(player: number, tick: number): number;
  _fluid_synth_all_sounds_off(synth: number, channel: number): number;
  _fluid_synth_get_active_voice_count(synth: number): number;
  _delete_fluid_synth(synth: number): void;
  _delete_fluid_settings(settings: number): void;
}

export interface EngineOptions {
  wasmBinary: ArrayBuffer | Uint8Array;
  print?: (s: string) => void;
  printErr?: (s: string) => void;
}

export default function createEngines(options: EngineOptions): Promise<Engines>;
