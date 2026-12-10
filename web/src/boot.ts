// Starts the audio side: loads the WASM engines once and hands them to the audio worklet and the
// background workers.
import wasmUrl from '../engines/dist/engines.wasm?url';
import { AudioOut } from './audio/out';
import { WorkerPool } from './audio/pool';
import { PlayerModel } from './model';
import { loadSoundFont } from './store/soundfont';

export async function boot(): Promise<PlayerModel> {
  const wasm = await (await fetch(wasmUrl)).arrayBuffer();
  const out = new AudioOut(wasm);
  const pool = new WorkerPool(wasm);
  const model = new PlayerModel(out, pool);
  const font = await loadSoundFont();
  if (font) model.useSoundFont(font);
  await out.whenReady();
  return model;
}
