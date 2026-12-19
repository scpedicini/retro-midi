// A background worker with its own WASM engines: measures song levels slice by slice, finds FM
// seek limits and renders exports. The work LevelScanner and Exporter do on the Mac's background
// threads.
import createEngines, { type Engines } from '../../engines/dist/engines.mjs';
import { adlSeekLimit, checkSoundFont, SOUND_FONT_PATH } from '../core/engines';
import { renderWav } from '../core/export';
import { measureSlicePeak, type Slice } from '../core/level';
import { type MapperMode, MIDIFile } from '../core/midi';
import type { ROMs } from '../store/roms';
import type { Profile } from '../core/profile';

export type WorkerTask =
  | { type: 'slice'; id: number; file: Uint8Array; profile: Profile; mapper: MapperMode; slice: Slice }
  | { type: 'probe'; id: number; file: Uint8Array; mapper: MapperMode }
  | { type: 'export'; id: number; file: Uint8Array; profile: Profile; mapper: MapperMode; cheapSpeakers: boolean;
      peak: number | null; roms?: ROMs }
  | { type: 'checkFont'; id: number; bytes: Uint8Array };

export type ToWorker =
  | { type: 'init'; wasm: ArrayBuffer }
  /** Installs the sound font for the tasks that follow (null: none). */
  | { type: 'sf2'; bytes: Uint8Array | null; fontId: string | null }
  | WorkerTask;

export type FromWorker =
  /** `fontId`: the sound font this worker actually holds now. */
  | { type: 'result'; id: number; fontId: string | null; peak?: number; seekLimit?: number | null; wav?: Uint8Array;
      error?: string }
  | { type: 'progress'; id: number; done: number };

let engines: Promise<Engines> = new Promise(() => {});
let fontId: string | null = null; // the sound font installed, if any

const postRaw = (m: FromWorker, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  if (m.type === 'init') {
    engines = createEngines({ wasmBinary: m.wasm, print() {}, printErr() {} });
    return;
  }
  let E: Engines;
  try {
    E = await engines;
  } catch (err) {
    if (m.type !== 'sf2') postRaw({ type: 'result', id: m.id, fontId, error: "The sound engines didn't start: " + message(err) });
    return;
  }
  if (m.type === 'sf2') {
    // If this fails, fontId says so in the next result and the pool sends the font again.
    fontId = null;
    try {
      if (E.FS.analyzePath(SOUND_FONT_PATH).exists) E.FS.unlink(SOUND_FONT_PATH);
      if (m.bytes) { E.FS.writeFile(SOUND_FONT_PATH, m.bytes); fontId = m.fontId; }
    } catch { /* out of memory: the next Windows 98 task reports it */ }
    return;
  }
  const hasSoundFont = fontId !== null;
  const post = (r: Omit<Extract<FromWorker, { type: 'result' }>, 'fontId'>, transfer: Transferable[] = []) =>
    postRaw({ ...r, fontId }, transfer);
  try {
    if (m.type === 'checkFont') {
      post({ type: 'result', id: m.id, error: checkSoundFont(E, m.bytes) ?? undefined });
      return;
    }
    const midi = new MIDIFile(m.file);
    if (m.type === 'slice') {
      const peak = measureSlicePeak(E, midi, midi.smfData(m.mapper), m.profile, m.slice, 44100, hasSoundFont);
      post({ type: 'result', id: m.id, peak });
    } else if (m.type === 'probe') {
      post({ type: 'result', id: m.id, seekLimit: adlSeekLimit(E, midi.smfData(m.mapper), 44100) });
    } else {
      let canvas;
      if (m.roms) {
        const { Device, CanvasEngine } = await import('../core/canvas');
        canvas = new CanvasEngine(await Device.boot(m.roms), midi, m.mapper);
      }
      const { wav } = renderWav(E, midi, m.profile, m.mapper, m.cheapSpeakers, hasSoundFont, m.peak ?? undefined,
        done => postRaw({ type: 'progress', id: m.id, done }), canvas);
      post({ type: 'result', id: m.id, wav }, [wav.buffer]);
    }
  } catch (err) {
    post({ type: 'result', id: m.id, error: message(err) });
  }
};
