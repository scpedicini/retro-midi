import { boot } from './boot';
import { SAMPLES } from './samples';
import { songAt } from './slug';
import { App } from './ui/app';

// Files dropped while the engines are still loading are opened once they're ready.
let early: File[] | null = null;
const holdDrag = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
const holdDrop = (e: DragEvent) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  early = [...e.dataTransfer.files];
};
document.addEventListener('dragover', holdDrag);
document.addEventListener('drop', holdDrop);

const model = await boot();
document.removeEventListener('dragover', holdDrag);
document.removeEventListener('drop', holdDrop);
const app = new App(model);
// /canyon plays CANYON.MID (Caddy serves this page there). A file dropped meanwhile comes first.
const linked = songAt(location.pathname, SAMPLES);
if (early) app.openFiles(early);
else if (linked) void app.openSample(linked);
// For the browser tests.
(window as unknown as { retromidi: unknown }).retromidi = { model, app };
document.body.dataset.ready = 'true';
if (new URLSearchParams(location.search).has('audioDebug')) {
  void import('./audio/diagnostics').then(m => m.showAudioDiagnostics(model));
}
