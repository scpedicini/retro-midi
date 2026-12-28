import { boot } from './boot';
import { Profile } from './core/profile';
import { MapperMode } from './core/midi';

const query = new URLSearchParams(location.search);
const machine = query.get('machine');
if (query.get('host') === 'den-v1' && machine) document.body.dataset.machine = machine;
const display = document.querySelector('output')!;
const [open, play, stop] = document.querySelectorAll('button');
const picker = document.querySelector<HTMLInputElement>('input[type=file]')!;
const position = document.querySelector<HTMLInputElement>('input[type=range]')!;
const clock = document.querySelector('small')!;
const synth = document.querySelector('select')!;

function time(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':');
}

async function start() {
  const player = await boot();
  player.previewSettings(Profile.Win31, MapperMode.Auto, false);
  document.addEventListener('pointerdown', () => player.out.start(), true);
  open.disabled = false;
  open.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    picker.value = '';
    open.disabled = true;
    try {
      await player.open(file.name, new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      player.flash(String(error));
    } finally {
      open.disabled = false;
    }
  };
  play.onclick = () => player.togglePlay();
  stop.onclick = () => player.stop();
  synth.onchange = () => player.setProfile(Number(synth.value));
  position.onchange = () => player.seek(position.valueAsNumber);
  function refresh() {
    player.tick();
    const name = player.statusText ?? player.fileName ?? 'Open a MIDI file';
    if (display.textContent !== name) display.textContent = name;
    play.disabled = stop.disabled = position.disabled = !player.midi;
    play.textContent = player.state === 'playing' ? 'Pause' : 'Play';
    if (!position.matches(':active')) {
      position.max = String(player.duration);
      position.value = String(player.position);
    }
    clock.textContent = time(position.valueAsNumber) + ' / ' + time(player.duration);
  }
  refresh();
  window.setInterval(refresh, 150);
}
start().catch(error => { display.textContent = String(error); });
