declare const __APP_VERSION__: string;
declare const __SOUND_FONT_SOURCES__: string[];
declare const __SOUND_FONT_SHA256__: string | null;
declare const __ROLAND_SOURCES__: string[];
declare const __SC55_HASHES__: Record<string, string>;
declare module '*sc55.mjs' {
  interface Module {
    FS: { writeFile(path: string, bytes: Uint8Array): void; mkdir(path: string): void };
    HEAPU8: Uint8Array;
    HEAPF32: Float32Array;
    stringToNewUTF8(s: string): number;
    _malloc(size: number): number;
    _free(pointer: number): void;
    _emu88_set_rom_path(path: number): number;
    _emu88_create_context(): number;
    _emu88_select_device(context: number, device: number): number;
    _emu88_set_stereo_output_samplerate(context: number, rate: number): void;
    _emu88_open_synth(context: number): number;
    _emu88_free_context(context: number): void;
    _emu88_play_msg(context: number, msg: number): void;
    _emu88_play_sysex(context: number, pointer: number, size: number): void;
    _emu88_parse_stream(context: number, pointer: number, size: number): void;
    _emu88_render_float(context: number, pointer: number, frames: number): void;
    _rm_dc_filter(state: number, pointer: number, frames: number): void;
  }
  export default function create(options: { wasmBinary: ArrayBuffer; printErr(): void }): Promise<Module>;
}
