import { SAMPLES } from "./samples";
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
  const album = document.querySelector<HTMLSelectElement>('#album')!;
  const choices = new Map<string, (typeof SAMPLES)[number]['songs'][number]>();
  for (const folder of SAMPLES) {
    const group = document.createElement('optgroup');
    group.label = folder.title;
    for (const track of folder.songs) {
      choices.set(track.url, track);
      group.append(new Option(track.name.replace(/\.mid$/i, ''), track.url));
    }
    album.append(group);
  }
  if (!choices.size) throw new Error('Missing MIDI album');
  album.options[0].text = SAMPLES.length === 1 ? SAMPLES[0].title + ' ▾' : 'Albums';
  album.disabled = false;
  album.onchange = async () => {
    if (!album.value) return;
    const track = choices.get(album.value);
    if (!track) throw new Error('Unknown album track');
    album.disabled = open.disabled = true;
    try {
      const response = await fetch(track.url);
      if (!response.ok) throw new Error("Can't load " + track.name);
      const settings = { ...track.preset };
      // The offline player has no GM soundfont download. Offer the built-in FM synth.
      const needsFont = settings.profile === Profile.Win98 && !player.soundFont;
      if (needsFont) settings.profile = Profile.Win95;
      await player.open(track.name, new Uint8Array(await response.arrayBuffer()), settings);
      if (needsFont) player.flash('No GM.SF2 · using Win 95');
      synth.value = String(player.profile);
    } catch (error) {
      player.flash(String(error));
    } finally {
      album.disabled = open.disabled = false;
      album.value = '';
    }
  };
  open.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    picker.value = '';
    album.disabled = open.disabled = true;
    try {
      await player.open(file.name, new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      player.flash(String(error));
    } finally {
      album.disabled = open.disabled = false;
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
