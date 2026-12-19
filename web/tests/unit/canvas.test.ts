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

function messages(track: number[]) {
  const body = [...track, 0, 255, 47, 0];
  return new MIDIFile(new Uint8Array([
    77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96,
    77, 84, 114, 107, 0, 0, body.length >> 8, body.length & 255, ...body,
  ]));
}

test('the 56 repeated controls at a section change do not delay the crash', () => {
  // The mixer burst at 1:00 in Fell in a Wishing Well, reduced to two beats.
  const setup = Array.from({ length: 8 }, (_, ch) =>
    [1, 7, 10, 11, 74, 91, 93].flatMap(cc => [0, 176 + ch, cc, 64])).flat();
  const repeat = setup.slice();
  repeat[0] = 96;
  const midi = messages([...setup, ...repeat, 0, 153, 49, 112, 1, 153, 36, 91]);
  const { events } = score(midi, MapperMode.All);
  expect(events.filter(e => e.frame === 0)).toHaveLength(56);
  expect(events.slice(56)).toEqual([
    { frame: 22050, bytes: [153, 49, 112] },
    { frame: 22280, bytes: [153, 36, 91] },
  ]);
});

test('changed controls and writes after reset, program or SysEx survive', () => {
  const volume = [176, 7, 80];
  const wire = [[176, 7, 90], volume, [176, 121, 0], volume, [192, 12], volume,
    [240, 126, 127, 9, 1, 247], volume, [176, 6, 1], [176, 6, 1]];
  const midi = messages(wire.flatMap(b => b[0] === 240 ? [0, 240, b.length - 1, ...b.slice(1)] : [0, ...b]));
  expect(score(midi, MapperMode.All).events.map(e => e.bytes)).toEqual(wire);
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
