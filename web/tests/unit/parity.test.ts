// The web export must be byte-identical to the Mac app's (tests/fixtures/golden.json, made by
// tests/make-golden.sh). Windows 98 renders run when RETROMIDI_SF2 points at the gm.sf2 they were
// recorded with.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { SOUND_FONT_PATH } from '../../src/core/engines';
import { renderWav } from '../../src/core/export';
import { MapperMode, MIDIFile } from '../../src/core/midi';
import { Profile } from '../../src/core/profile';
import { loadEngines, repo } from './engines-node';

const golden = JSON.parse(readFileSync(repo('tests/fixtures/golden.json'), 'utf8')) as {
  sf2: string | null;
  renders: Record<string, string>;
};
const sf2 = process.env.RETROMIDI_SF2 ? readFileSync(process.env.RETROMIDI_SF2) : null;
const sf2Matches = !!sf2 && createHash('sha256').update(sf2).digest('hex') === golden.sf2;
const profiles: Record<string, Profile> = { 31: Profile.Win31, 95: Profile.Win95, 98: Profile.Win98, spk: Profile.PCSpeaker };

describe('web export matches the Mac export', () => {
  test('every fixture has golden renders', () => {
    for (const f of readdirSync(repo('tests/fixtures')).filter(n => n.endsWith('.mid'))) {
      expect(golden.renders[`${f}|31|`], f).toBeDefined();
      expect(golden.renders[`${f}|spk|`], f).toBeDefined();
    }
  });

  for (const [key, expected] of Object.entries(golden.renders)) {
    const [file, p, speakers] = key.split('|');
    const profile = profiles[p];
    test.skipIf(profile === Profile.Win98 && !sf2Matches)(key, async () => {
      const E = await loadEngines();
      if (sf2) E.FS.writeFile(SOUND_FONT_PATH, sf2);
      const midi = new MIDIFile(readFileSync(repo('tests/fixtures/' + file)));
      const { wav } = renderWav(E, midi, profile, midi.resolve(MapperMode.Auto, profile), speakers === 'speakers', !!sf2);
      expect(createHash('sha256').update(wav.subarray(44)).digest('hex')).toBe(expected);
    });
  }
});
