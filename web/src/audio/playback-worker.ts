// Windows synths render ahead of the audio clock. Each load/seek gets a new port,
// so even a block in flight from a previous song can never reach its replacement.
import createEngines, { type Engines } from '../../engines/dist/engines.mjs';
import { ADLEngine, makeEngine, SOUND_FONT_PATH, type SynthEngine } from '../core/engines';
import { MIDIFile, type MapperMode } from '../core/midi';
import type { Profile } from '../core/profile';
import { PlaybackBlocks } from './playback-blocks';

export type Command =
  | { type: 'init'; wasm: ArrayBuffer }
  | { type: 'sf2'; bytes: Uint8Array | null }
  | { type: 'stop' }
  | { type: 'start'; file: Uint8Array; profile: Profile; mapper: MapperMode; gain: number | null;
      position: number; port: MessagePort };

let engines: Promise<Engines | Error>;
let hasFont = false;
let current: MessagePort | null = null;
let engine: SynthEngine | null = null;
// Seeks replace the stream. Keep only the most recent mapped file's FM probe.
let limit: { smf: Uint8Array; seconds: number } | undefined;

function stop() {
  current?.close();
  current = null;
  engine?.free();
  engine = null;
}

self.onmessage = async ({ data: m }: MessageEvent<Command>) => {
  if (m.type === 'init') {
    engines = createEngines({ wasmBinary: m.wasm, print() {}, printErr() {} })
      .catch(error => new Error(String(error)));
    return;
  }
  const E = await engines;
  if (E instanceof Error) {
    if (m.type === 'start') {
      m.port.postMessage({ error: E.message });
      m.port.close();
    }
    return;
  }
  if (m.type === 'sf2') {
    hasFont = false;
    try {
      if (E.FS.analyzePath(SOUND_FONT_PATH).exists) E.FS.unlink(SOUND_FONT_PATH);
      if (m.bytes) {
        E.FS.writeFile(SOUND_FONT_PATH, m.bytes);
        hasFont = true;
      }
    } catch { /* makeEngine reports a missing bank if Windows 98 is selected. */ }
    return;
  }
  stop();
  if (m.type === 'stop') return;
  const port = current = m.port;
  let blocks: PlaybackBlocks | undefined;
  port.onmessage = ({ data: credits }) => {
    if (port !== current) return;
    try {
      if (!blocks) {
        const midi = new MIDIFile(m.file);
        const smf = midi.smfData(m.mapper);
        engine = makeEngine(E, m.profile, midi, smf, 44100, hasFont);
        if (m.position > 0) {
          const cached = limit;
          if (engine instanceof ADLEngine && cached && smf.length === cached.smf.length &&
              smf.every((byte, i) => byte === cached.smf[i])) engine.seekLimit = cached.seconds;
          engine.seek(m.position);
          if (engine instanceof ADLEngine && engine.seekLimit !== null) limit = { smf, seconds: engine.seekLimit };
        }
        blocks = new PlaybackBlocks(engine, m.profile, m.gain);
      }
      for (let i = 0; i < credits; i++) {
        const { pcm, ended, position } = blocks.next();
        port.postMessage({ pcm, ended, position, duration: engine!.duration }, [pcm.buffer]);
        if (ended) return stop();
      }
    } catch (error) {
      port.postMessage({ error: error instanceof Error ? error.message : String(error) });
      stop();
    }
  };
};
