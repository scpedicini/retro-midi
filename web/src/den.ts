import { SAMPLES } from "./samples";
import { boot } from './boot';
import { Profile } from './core/profile';
import type { PlayerModel } from './model';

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

/** Do not replace a running renderer until the chosen bank passes FluidSynth validation. */
function requestBank(player: PlayerModel, album: boolean): Promise<Profile | null> {
  const box = document.querySelector('dialog')!;
  const bank = box.querySelector('input')!;
  const message = box.querySelector('p')!;
  const [load, fm, cancel] = box.querySelectorAll('button');
  message.textContent = 'Choose GM.SF2 or GM.DLS';
  fm.hidden = !album;
  return new Promise(resolve => {
    let pending = false;
    let closed = false;
    let choice: Profile | null = null;
    function busy(value: boolean) {
      pending = load.disabled = fm.disabled = cancel.disabled = value;
    }
    function finish(profile: Profile | null) {
      if (closed || !box.open) return;
      choice = profile;
      box.close();
    }
    // A browser-initiated close must also release the waiting transport.
    box.onclose = () => {
      closed = true;
      bank.onchange = null;
      busy(false);
      resolve(choice);
    };
    box.oncancel = event => {
      event.preventDefault();
      if (!pending) finish(null);
    };
    cancel.onclick = () => finish(null);
    fm.onclick = () => finish(Profile.Win95);
    load.onclick = () => bank.click();
    bank.onchange = async () => {
      const file = bank.files?.[0];
      if (!file || pending || closed || !box.open) return;
      bank.value = '';
      busy(true);
      message.textContent = 'Checking bank...';
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (closed || !box.open) return;
        await player.adoptSoundFont(file.name, bytes);
        finish(Profile.Win98);
      } catch {
        if (closed || !box.open) return;
        busy(false);
        load.focus();
        message.textContent = 'Cannot load bank. Try GM.SF2 or GM.DLS.';
      }
    };
    box.showModal();
  });
}

async function start() {
  const player = await boot();
  // The compact shell has no Sound Canvas ROM controls.
  if (player.profile === Profile.SoundCanvas || (player.profile === Profile.Win98 && !player.soundFont))
    player.previewSettings(Profile.Win31, player.mapper, player.cheapSpeakers);
  let returnTo: Element | null = null;
  function busy(value: boolean) {
    if (value) returnTo = document.activeElement;
    synth.value = String(player.profile);
    synth.disabled = album.disabled = open.disabled = value;
    if (!value && returnTo instanceof HTMLElement) {
      const target = returnTo;
      returnTo = null;
      // The CRT host mirrors disabled state onto the visible menu trigger in a MutationObserver.
      queueMicrotask(() => {
        if (document.activeElement === document.body) target.focus({ preventScroll: true });
      });
    }
  }
  document.addEventListener('pointerdown', () => player.out.start(), true);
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
  busy(false);
  album.onchange = async () => {
    if (!album.value) return;
    const track = choices.get(album.value);
    if (!track) throw new Error('Unknown album track');
    busy(true);
    try {
      const settings = { ...track.preset };
      if (settings.profile === Profile.Win98 && !player.soundFont) {
        const choice = await requestBank(player, true);
        if (choice === null) return;
        settings.profile = choice;
      }
      const response = await fetch(track.url);
      if (!response.ok) throw new Error("Can't load " + track.name);
      await player.open(track.name, new Uint8Array(await response.arrayBuffer()), settings);
    } catch (error) {
      player.flash(String(error));
    } finally {
      busy(false);
      album.value = '';
    }
  };
  open.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file) return;
    picker.value = '';
    busy(true);
    try {
      await player.open(file.name, new Uint8Array(await file.arrayBuffer()));
    } catch (error) {
      player.flash(String(error));
    } finally {
      busy(false);
    }
  };
  play.onclick = () => player.togglePlay();
  stop.onclick = () => player.stop();
  synth.onchange = async () => {
    const choice = Number(synth.value);
    // The modal makes the page inert. Keep the trigger enabled so the browser
    // can return focus to it after Escape, a forced close, or a successful load.
    synth.value = String(player.profile);
    if (choice === Profile.Win98 && !player.soundFont && await requestBank(player, false) === null) return;
    player.setProfile(choice);
    synth.value = String(player.profile);
    synth.dispatchEvent(new Event('input', { bubbles: true }));
  };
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
