// Measure album presets offline so even the first play can use the same gain as export.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { SOUND_FONT_PATH } from '../../src/core/engines';
import { measurePeak } from '../../src/core/export';
import { MIDIFile } from '../../src/core/midi';
import { Profile } from '../../src/core/profile';
import { SAMPLES } from '../../src/samples';
import levels from '../../src/album-levels.json';
import { loadEngines, repo } from './engines-node';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('album levels match the MIDI, mapper, hardware and sound font', async () => {
  const refresh = process.env.UPDATE_ALBUM_LEVELS === '1';
  const sf = process.env.RETROMIDI_SF2;
  const font = sf ? readFileSync(sf) : null;
  const id = JSON.parse(readFileSync(repo('tests/fixtures/golden.json'), 'utf8')).sf2;
  const matched = font && hash(font) === id;
  const E = await loadEngines();
  if (matched) E.FS.writeFile(SOUND_FONT_PATH, font);
  const measured: Record<string, number> = {};
  for (const album of SAMPLES) {
    for (const { name, preset, url } of album.songs) {
      const { profile, mapper } = preset;
      if (profile === undefined || mapper === undefined) continue;
      const bytes = readFileSync(repo('web' + decodeURIComponent(url.split('?')[0])));
      const midi = new MIDIFile(bytes);
      const mode = midi.resolve(mapper, profile);
      const gs = profile === Profile.Win98;
      const key = [hash(bytes).slice(0, 24), profile, mode, gs ? id.slice(0, 16) : ''].join('|');
      if (gs && !matched) {
        if (refresh) throw Error('Set RETROMIDI_SF2 to the reference gm.sf2');
        expect(levels, name).toHaveProperty(key);
        continue;
      }
      const peak = measurePeak(E, midi, profile, mode, gs);
      measured[key] = peak;
      if (!refresh) expect(levels, name).toHaveProperty(key, peak);
    }
  }
  if (refresh) writeFileSync(repo('web/src/album-levels.json'), JSON.stringify(measured, null, 2) + '\n');
});
