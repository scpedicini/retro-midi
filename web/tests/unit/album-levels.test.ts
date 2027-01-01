// Measure the actual streaming render offline, on every device.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { makeEngine, SOUND_FONT_PATH } from '../../src/core/engines';
import { MapperMode, MIDIFile } from '../../src/core/midi';
import { isMono, Profile, PROFILES } from '../../src/core/profile';
import { CanvasEngine, Device } from '../../src/core/canvas';
import { albumGain } from '../../src/core/level';
import { verifyROMs } from '../../src/store/roms';
import { SAMPLES } from '../../src/samples';
import levels from '../../src/album-levels.json';
import { loadEngines, repo } from './engines-node';
import { Loudness } from './loudness';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('album loudness matches the MIDI, mapper, hardware and sound font', async () => {
  const refresh = process.env.UPDATE_ALBUM_LEVELS === '1';
  const sf = process.env.RETROMIDI_SF2;
  const font = sf ? readFileSync(sf) : null;
  const id = JSON.parse(readFileSync(repo('tests/fixtures/golden.json'), 'utf8')).sf2;
  const matched = font && hash(font) === id;
  if (refresh && !matched) throw Error('Set RETROMIDI_SF2 to the reference gm.sf2');
  const folder = process.env.RETROMIDI_SC55_ROMS;
  const files = folder && (statSync(folder).isDirectory() ? readdirSync(folder).map(f => join(folder, f)) : [folder]);
  const roms = files ? await verifyROMs(files.map(f => new Uint8Array(readFileSync(f)))) : null;
  const binary = new Uint8Array(readFileSync(repo('web/engines/dist/sc55.wasm')));
  const E = await loadEngines();
  if (matched) E.FS.writeFile(SOUND_FONT_PATH, font);
  const measured: Record<string, number> = {};
  for (const album of SAMPLES) {
    for (const { name, preset, url } of album.songs) {
      const bytes = readFileSync(repo('web' + decodeURIComponent(url.split('?')[0])));
      const midi = new MIDIFile(bytes);
      for (const profile of PROFILES) {
        const mode = midi.resolve(preset.mapper ?? MapperMode.Auto, profile);
        const gs = profile === Profile.Win98;
        const key = [hash(bytes).slice(0, 24), profile, mode, gs ? id.slice(0, 16) : ''].join('|');
        const label = name + ' / ' + Profile[profile];
        const stored = (levels as Record<string, number>)[key];
        const canvas = profile === Profile.SoundCanvas;
        // CI has no private sound banks. Still require a matching measurement
        // for every song, and never discard one when refreshing another device.
        if ((gs && !matched) || (canvas && !roms)) {
          const source = gs ? 'RETROMIDI_SF2' : 'RETROMIDI_SC55_ROMS';
          expect(stored, label + ': set ' + source + ' to measure this track').toBeLessThan(0);
          measured[key] = stored;
          continue;
        }
        const meter = new Loudness();
        const engine = canvas
          ? new CanvasEngine(await Device.boot(roms!, binary.buffer), midi, mode)
          : makeEngine(E, profile, midi, midi.smfData(mode), 44100, gs);
        try {
          const mono = isMono(profile);
          for (let frames = 0; frames < (midi.duration + 15) * 44100;) {
            const n = engine.render(128);
            if (!n) break;
            const l = engine.left(), r = engine.right();
            for (let i = 0; i < n; i++) {
              if (mono) {
                const x = (l[i] + r[i]) * 0.5;
                meter.sample(x, x);
              } else meter.sample(l[i], r[i]);
            }
            frames += n;
          }
        } finally {
          engine.free();
        }
        const lufs = Number(meter.integrated().toFixed(2));
        expect(Number.isFinite(lufs), label).toBe(true);
        measured[key] = lufs;
        if (!refresh) expect(stored, label).toBe(lufs);
      }
    }
  }
  for (const [key, lufs] of Object.entries(measured)) {
    const profile = Number(key.split('|')[1]) as Profile;
    expect(lufs + 20 * Math.log10(albumGain(profile, lufs)), key).toBeGreaterThanOrEqual(-17);
  }
  const sorted = Object.fromEntries(Object.entries(measured).sort(([a], [b]) => a.localeCompare(b)));
  if (refresh) writeFileSync(repo('web/src/album-levels.json'), JSON.stringify(sorted, null, 2) + '\n');
  else expect(levels).toEqual(sorted);
}, 900_000);

test('a stereo 1 kHz sine at -20 dBFS measures about -20 LUFS even with trailing silence', () => {
  const meter = new Loudness();
  for (let i = 0; i < 44100 * 10; i++) {
    const x = 0.1 * Math.sin(2 * Math.PI * 1000 * i / 44100);
    meter.sample(x, x);
  }
  for (let i = 0; i < 44100 * 10; i++) meter.sample(0, 0);
  expect(Math.abs(meter.integrated() + 20)).toBeLessThan(0.15);
});
