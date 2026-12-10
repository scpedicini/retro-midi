// Starts the audio side: loads the WASM engines once and hands them to the audio worklet and the
// background workers.
import wasmUrl from '../engines/dist/engines.wasm?url';
import { AudioOut } from './audio/out';
import { WorkerPool } from './audio/pool';
import { PlayerModel } from './model';
import { loadSoundFont } from './store/soundfont';

export async function boot(): Promise<PlayerModel> {
  const stored = loadSoundFont(); // GM.SF2 from an earlier visit, looked up meanwhile
  const wasm = await (await fetch(wasmUrl)).arrayBuffer();
  const out = new AudioOut(wasm);
  const pool = new WorkerPool(wasm);
  const model = new PlayerModel(out, pool);
  const font = await stored;
  if (font) model.useSoundFont(font);
  // Not kept from an earlier visit: fetch it now, in the background. Not alongside the engines: on a
  // slow connection its 3 MB would hold them back (a first visit took 5 s instead of 3 on slow 4G).
  // Windows 3.1 and 95 don't need it, so only someone who picks Windows 98 before it's here waits.
  else model.fetchSoundFont();
  await out.whenReady();
  return model;
}
