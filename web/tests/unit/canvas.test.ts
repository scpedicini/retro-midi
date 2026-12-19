import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { CanvasEngine, Device, score } from '../../src/core/canvas';
import { renderWav } from '../../src/core/export';
import { MapperMode, MIDIFile } from '../../src/core/midi';
import { Profile } from '../../src/core/profile';
import { verifyROMs } from '../../src/store/roms';
import { loadEngines, repo } from './engines-node';

const folder = process.env.RETROMIDI_SC55_ROMS;
const golden: Record<string, string> = JSON.parse(readFileSync(repo('tests/fixtures/golden-sc55.json'), 'utf8'));

test('GS wire format, setup order and end of track', () => {
  const midi = new MIDIFile(readFileSync(repo('tests/fixtures/gs/setup.mid')));
  const { events, end } = score(midi, MapperMode.All);
  expect(events[0].bytes).toEqual([240,65,16,66,18,64,0,127,0,65,247]);
  expect(events[2].bytes).toEqual([176,7,100]);
  expect(end).toBe(44100);
});

for (const [key, hash] of Object.entries(golden)) {
  test.skipIf(!folder)(key, async () => {
    const paths = statSync(folder!).isDirectory() ? readdirSync(folder!).map(f => join(folder!, f)) : [folder!];
    const roms = await verifyROMs(paths.map(p => new Uint8Array(readFileSync(p))));
    const binary = new Uint8Array(readFileSync(repo('web/engines/dist/sc55.wasm')));
    const [name, mode] = key.split('|');
    const midi = new MIDIFile(readFileSync(repo('tests/fixtures/' + name)));
    const mapper = midi.resolve(MapperMode.Auto, Profile.SoundCanvas);
    const engine = new CanvasEngine(await Device.boot(roms, binary.buffer), midi, mapper);
    const { wav } = renderWav(await loadEngines(), midi, Profile.SoundCanvas, mapper,
      mode === 'speakers', false, undefined, undefined, engine);
    expect(createHash('sha256').update(wav.subarray(44)).digest('hex')).toBe(hash);
  }, 30000);
}
