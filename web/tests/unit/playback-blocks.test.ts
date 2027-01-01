import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { PCMStream } from '../../src/audio/pcm-stream';
import { PlaybackBlocks } from '../../src/audio/playback-blocks';
import { makeEngine } from '../../src/core/engines';
import { CEILING } from '../../src/core/level';
import { MapperMode, MIDIFile } from '../../src/core/midi';
import { Profile } from '../../src/core/profile';
import { Renderer } from '../../src/core/renderer';
import { loadEngines, repo } from './engines-node';

test('streaming Final Showdown preserves the original first ten seconds of stereo PCM', async () => {
  const E = await loadEngines();
  const midi = new MIDIFile(readFileSync(repo('web/samples/Lands of Aeroth/Final Showdown.MID')));
  const profile = Profile.Win95;
  const make = () => makeEngine(E, profile, midi, midi.smfData(MapperMode.All), 44100, false);
  const engine = make();
  const gain = Math.fround(2.2);
  const blocks = new PlaybackBlocks(engine, profile, gain);
  const reference = new Renderer(E, make(), profile, gain);
  let credits = 0;
  const port = { postMessage(n: number) { credits += n; }, close() {} } as unknown as MessagePort;
  const stream = new PCMStream(port, 0, midi.duration, message => { throw Error(message); }, true);
  const output = new Renderer(E, stream, profile, 1);
  const l = new Float32Array(128), r = new Float32Array(128);
  const left = new Float32Array(128), right = new Float32Array(128);
  try {
    output.render(left, right, 128); // request the initial reserve
    for (let frame = 0; frame < 441000; frame += 128) {
      // Deliver bursts, with gaps of ~200 ms between them.
      if (frame % (70 * 128) === 0) {
        while (credits > 0) {
          credits--;
          port.onmessage?.(new MessageEvent('message', { data: blocks.next() }));
        }
      }
      output.render(left, right, 128);
      reference.render(l, r, 128);
      for (let i = 0; i < 128; i++) {
        if (l[i] !== left[i] || r[i] !== right[i]) throw Error('PCM mismatch at frame ' + (frame + i));
      }
    }
    expect(stream.underruns).toBe(0);
  } finally {
    output.free();
    engine.free();
    reference.free();
  }
});

test('unmeasured songs ease down ahead of a peak and keep that gain through quieter blocks', () => {
  const data = [0.1, 1, 0.1];
  let index = -1;
  const samples = () => new Float32Array(128).fill(data[Math.floor(index / 16)]);
  const blocks = new PlaybackBlocks({
    position: 0, duration: 1, render: () => ++index < data.length * 16 ? 128 : 0,
    left: samples, right: samples, seek() {}, free() {},
  }, Profile.Win95, null);
  const first = blocks.next().pcm;
  expect(first[0]).toBeGreaterThan(first[1]);
  expect(first[1]).toBeGreaterThan(first[2]);
  expect(first[2]).toBeGreaterThan(first[3]);
  expect(first[2047]).toBeCloseTo(0.08);
  expect(blocks.next().pcm[0]).toBe(CEILING);
  expect(blocks.next().pcm[0]).toBe(first[2047]);
  expect(blocks.next().ended).toBe(true);
});

test('album limiting anticipates a stereo peak across blocks and releases back to the song gain', () => {
  const l = new Float32Array(128).fill(0.1), r = new Float32Array(128);
  let chunk = 0;
  const blocks = new PlaybackBlocks({
    position: 0, duration: 1,
    render() {
      r.fill(0.2);
      if (chunk === 16) r[0] = -1;
      return chunk++ < 200 ? 128 : 0;
    },
    left: () => l, right: () => r, seek() {}, free() {},
  }, Profile.Win95, 3);
  const a = blocks.next().pcm, b = blocks.next().pcm;
  expect(a[0]).toBeCloseTo(0.3);
  expect(a[2047]).toBeCloseTo(0.08);
  expect(a[4095]).toBeCloseTo(0.16);
  expect(b[2048]).toBe(-CEILING);
  expect(b[0]).toBeCloseTo(0.08);
  expect(b[2047]).toBeGreaterThan(b[0]);
  let last = blocks.next();
  while (!last.ended) last = blocks.next();
  expect(last.pcm.at(-1)).toBeCloseTo(0.6);
});
