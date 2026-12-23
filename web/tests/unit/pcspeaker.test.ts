// The PC speaker: what the arranger writes to the timer on each 120 Hz tick, and what comes out
// of the cone.
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { PCSpeakerEngine } from '../../src/core/engines';
import { loadEngines, repo } from './engines-node';

const rate = 44100;
const PIT = 1193182;
const hz = (key: number) => 440 * 2 ** ((key - 69) / 12);
const divisor = (frequency: number) => Math.round(PIT / frequency);

// Format 0, 60 ticks per quarter at 120 bpm, so one MIDI tick is one 120 Hz timer tick. The
// events below use one-byte deltas.
function track(events: number[]): Uint8Array {
  const data = [...events, 0, 0xff, 0x2f, 0];
  return Uint8Array.of(0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 60,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, data.length, ...data);
}

async function play(smf: Uint8Array, block = 4096) {
  const engine = new PCSpeakerEngine(await loadEngines(), smf);
  const pcm: number[] = [], divisors: number[] = [];
  try {
    for (;;) {
      // Stop on the last frame of each timer tick (367.5 frames long) to read what it wrote.
      const tickEnd = Math.floor((divisors.length + 1) * rate / 120);
      const n = engine.render(Math.min(block, tickEnd - pcm.length));
      if (!n) break;
      pcm.push(...engine.left().subarray(0, n));
      if (pcm.length === tickEnd) divisors.push(engine.divisor);
    }
    return { pcm: Float32Array.from(pcm), divisors, duration: engine.duration };
  } finally {
    engine.free();
  }
}

function amplitude(samples: Float32Array, frequency: number) {
  let re = 0, im = 0;
  for (let i = 0; i < samples.length; ++i) {
    const phase = 2 * Math.PI * frequency * i / rate;
    re += samples[i] * Math.cos(phase);
    im += samples[i] * Math.sin(phase);
  }
  return 2 * Math.hypot(re, im) / samples.length;
}

test('one note holds one divisor and sounds at its pitch', async () => {
  const { pcm, divisors, duration } = await play(track([0, 0xc0, 80, 0, 0x90, 69, 100, 60, 0x80, 69, 0]));
  expect(duration).toBe(0.5);
  expect(divisors.slice(0, 60)).toEqual(Array(60).fill(divisor(440)));
  expect(divisors.slice(60).every(d => d === 0)).toBe(true);
  // The cone rings on for a moment after the timer stops.
  expect(pcm.length).toBe(rate * 0.6);
  const note = pcm.subarray(2205, 19845);
  expect(amplitude(note, PIT / divisor(440))).toBeGreaterThan(0.1);
  expect(amplitude(note, 660)).toBeLessThan(amplitude(note, PIT / divisor(440)) / 50); // between harmonics
  // A square wave: almost no second harmonic.
  expect(amplitude(note, 2 * PIT / divisor(440))).toBeLessThan(amplitude(note, PIT / divisor(440)) / 30);
  expect(pcm.every(s => Math.abs(s) < 0.8)).toBe(true);
});

test('the same samples whatever the block size', async () => {
  const smf = readFileSync(repo('tests/fixtures/dual.mid'));
  const whole = await play(smf), small = await play(smf, 128);
  expect(small.divisors).toEqual(whole.divisors);
  expect(Buffer.from(small.pcm.buffer).equals(Buffer.from(whole.pcm.buffer))).toBe(true);
});

test('a chord is its top note, a quick roll up through the others, then the top note alone', async () => {
  // C major on a string ensemble, which is held rather than decaying.
  const { divisors } = await play(track([0, 0xc0, 48, 0, 0x90, 60, 100, 0, 0x90, 64, 100, 0, 0x90, 67, 100, 60, 0xb0, 123, 0]));
  const [c, e, g] = [60, 64, 67].map(key => divisor(hz(key)));
  expect(divisors.slice(0, 9)).toEqual([g, g, g, c, c, c, e, e, e]);
  expect(divisors.slice(9, 60)).toEqual(Array(51).fill(g));
  expect(divisors[60]).toBe(0);
});

test('the tune holds the speaker; a new note in another part interrupts it briefly', async () => {
  // A held lead note. Under it a bass note (five ticks, being low), then a piano chord, which
  // is strummed from the bottom for as long as interruptions may take, and no longer.
  const { divisors } = await play(track([
    0, 0xc0, 80, 0, 0xc1, 33, 0, 0xc2, 0, 0, 0x90, 81, 100,
    12, 0x91, 36, 100, 24, 0x92, 60, 90, 0, 0x92, 64, 90, 0, 0x92, 67, 90, 0, 0x92, 72, 90,
    24, 0xb0, 123, 0, 0, 0xb1, 123, 0, 0, 0xb2, 123, 0]));
  const lead = divisor(hz(81)), bass = divisor(hz(48)), [c, e] = [60, 64].map(key => divisor(hz(key)));
  expect(divisors.slice(0, 12)).toEqual(Array(12).fill(lead));
  expect(divisors.slice(12, 18)).toEqual([bass, bass, bass, bass, bass, lead]);
  expect(divisors.slice(34, 36)).toEqual([lead, lead]);
  expect(divisors.slice(36, 42)).toEqual([c, c, c, e, e, e]);
  expect(divisors.slice(42, 60)).toEqual(Array(18).fill(lead));
});

test('a rest in the tune is silent; an accompaniment only comes forward after a longer one', async () => {
  // A pad holds a note throughout. The lead plays, rests for six ticks, plays, then stops.
  const { divisors } = await play(track([
    0, 0xc0, 80, 0, 0xc1, 89, 0, 0x91, 55, 70, 0, 0x90, 76, 110, 30, 0x80, 76, 0,
    6, 0x90, 79, 110, 30, 0x80, 79, 0, 54, 0x81, 55, 0]));
  const pad = divisor(hz(55)), [e, g] = [76, 79].map(key => divisor(hz(key)));
  expect(divisors.slice(0, 3)).toEqual([e, e, e]);        // the lead's attack
  expect(divisors.slice(3, 6)).toEqual([pad, pad, pad]);  // the pad is heard where it starts
  expect(divisors.slice(6, 30)).toEqual(Array(24).fill(e));
  expect(divisors.slice(30, 36)).toEqual(Array(6).fill(0));
  expect(divisors.slice(36, 66)).toEqual(Array(30).fill(g));
  expect(divisors.slice(66, 78)).toEqual(Array(12).fill(0));
  expect(divisors.slice(78, 120)).toEqual(Array(42).fill(pad));
});

test('a repeated note is separated by a tick of silence', async () => {
  const { divisors } = await play(track([0, 0xc0, 80, 0, 0x90, 72, 100, 12, 0x80, 72, 0, 0, 0x90, 72, 100, 12, 0x80, 72, 0]));
  const c = divisor(hz(72));
  expect(divisors.slice(10, 15)).toEqual([c, c, 0, c, c]);
});

test('kick and snare are pitch slides that interrupt the music; hits in quick succession are cut short', async () => {
  const { divisors } = await play(track([
    0, 0xc0, 80, 0, 0x90, 69, 100, 12, 0x99, 36, 110, 30, 0x99, 38, 110, 12, 0x99, 38, 110, 3, 0x99, 36, 110, 15, 0x80, 69, 0]));
  const a = divisor(440);
  expect(divisors.slice(10, 16)).toEqual([a, a, divisor(329.63), divisor(207.65), divisor(130.81), a]);
  expect(divisors.slice(42, 49)).toEqual([divisor(1046.5), divisor(698.46), divisor(466.16), 0, divisor(311.13), 0, a]);
  // A tenth of a second later: two ticks. Three ticks after that: left out.
  expect(divisors.slice(54, 60)).toEqual([divisor(1046.5), divisor(466.16), a, a, a, a]);
});

test('hi-hats are left out, and bass notes move up into the speaker\'s range', async () => {
  const { divisors } = await play(track([0, 0xc0, 33, 0, 0x90, 28, 100, 6, 0x99, 42, 110, 18, 0x80, 28, 0]));
  expect(divisors.slice(0, 24)).toEqual(Array(24).fill(divisor(hz(40))));
});

test('pitch bend moves the divisor; a seek picks up the notes already sounding', async () => {
  const smf = track([0, 0xc0, 80, 0, 0x90, 69, 100, 30, 0xe0, 0, 0x60, 30, 0x80, 69, 0]);
  const { divisors } = await play(smf);
  expect(divisors[29]).toBe(divisor(440));
  expect(divisors[30]).toBe(divisor(hz(70))); // half of the default two semitones

  const engine = new PCSpeakerEngine(await loadEngines(), smf);
  try {
    engine.seek(0.3);
    expect(engine.position).toBeCloseTo(0.3, 2);
    expect(engine.render(64)).toBe(64);
    expect(engine.divisor).toBe(divisor(hz(70)));
  } finally {
    engine.free();
  }
});
