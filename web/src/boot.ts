// Starts the audio side: loads the WASM engines once and hands them to the audio worklet and the
// background workers.
import wasmUrl from '../engines/dist/engines.wasm?url';
import { AudioOut } from './audio/out';
import { WorkerPool } from './audio/pool';
import { PlayerModel } from './model';
import { FontDownload, loadSoundFont, SOUND_FONT_SOURCES } from './store/soundfont';

export async function boot(): Promise<PlayerModel> {
  // GM.SF2 first: the browser may have it from an earlier visit; if not, its download starts now,
  // alongside the engines'. Windows 3.1 and 95 don't need it, so it carries on in the background and
  // only someone who picks Windows 98 before it's here waits for it.
  const stored = loadSoundFont();
  const early = stored.then(font => (font || !SOUND_FONT_SOURCES.length ? null : new FontDownload()));
  let wasm: ArrayBuffer;
  try {
    wasm = await (await fetch(wasmUrl)).arrayBuffer();
  } catch (e) {
    (await early)?.cancel(); // nothing will play: don't fetch it either
    throw e;
  }
  const out = new AudioOut(wasm);
  const pool = new WorkerPool(wasm);
  const model = new PlayerModel(out, pool);
  const font = await stored;
  if (font) model.useSoundFont(font);
  else model.fetchSoundFont((await early) ?? undefined);
  await out.whenReady();
  return model;
}
