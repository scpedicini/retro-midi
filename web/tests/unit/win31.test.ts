// Exercise the file player, including libADLMIDI's own event scheduling, without a sound font.
import { expect, test } from 'vitest';
import { ADLEngine } from '../../src/core/engines';
import { Profile } from '../../src/core/profile';
import { loadEngines } from './engines-node';

const rate = 44100;

// Format 0, 40 ticks per quarter at 120 bpm. The events below use one-byte deltas.
function track(events: number[]): Uint8Array {
  const data = [...events, 120, 0xff, 0x2f, 0];
  return Uint8Array.of(0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 40,
    0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, data.length, ...data);
}

async function player() {
  const E = await loadEngines();
  return (events: number[], block = 4096, seconds = 1) => {
    const engine = new ADLEngine(E, track(events), Profile.Win31, rate);
    const out = new Float32Array(rate * seconds);
    try {
      for (let i = 0; i < out.length;) {
        const n = engine.render(Math.min(block, out.length - i));
        if (!n) throw Error('Unexpected end of MIDI');
        out.set(engine.left().subarray(0, n), i);
        i += n;
      }
      return out;
    } finally {
      engine.free();
    }
  };
}

function amplitude(samples: Float32Array, hz: number) {
  let re = 0, im = 0;
  for (let i = 0; i < samples.length; ++i) {
    const phase = 2 * Math.PI * hz * i / rate;
    re += samples[i] * Math.cos(phase);
    im += samples[i] * Math.sin(phase);
  }
  return Math.hypot(re, im) / samples.length;
}

test('Canyon glockenspiel and voice lead play C6 in the written register', async () => {
  const play = await player();
  for (const [program, oldHz] of [[9, 4165], [85, 2082]]) {
    const attack = play([0, 0xc0, program, 0, 0x90, 84, 96, 80, 0x80, 84, 0]).subarray(0, rate / 2);
    expect(amplitude(attack, 1041)).toBeGreaterThan(0.001);
    expect(amplitude(attack, 1041)).toBeGreaterThan(amplitude(attack, oldHz));
  }
});

test('MS-AdLib drum aliases match and all four chips share a single hi-hat voice', async () => {
  const play = await player();
  const drum = (...keys: number[]) => play([
    ...keys.flatMap(key => [0, 0x99, key, 96]),
    ...keys.flatMap((key, i) => [i === 0 ? 100 : 0, 0x89, key, 0]),
  ]);
  for (const [a, b] of [[56, 67], [65, 47], [66, 45]]) {
    expect(Buffer.from(drum(a).buffer).equals(Buffer.from(drum(b).buffer))).toBe(true);
  }
  const closed = drum(42);
  expect(closed.some(x => Math.abs(x) > 0.001)).toBe(true);
  expect(Buffer.from(drum(46, 42).buffer).equals(Buffer.from(closed.buffer))).toBe(true);
});

test('filter history carries across render blocks of different sizes', async () => {
  const play = await player();
  const sustained = [0, 0x90, 60, 96, 100, 0x80, 60, 0];
  expect(Buffer.from(play(sustained).buffer).equals(Buffer.from(play(sustained, 128).buffer))).toBe(true);
});

test('a twelve-note organ chord retains every note', async () => {
  const play = await player();
  const keys = [36, 43, 48, 52, 55, 60, 64, 67, 72, 76, 79, 84];
  const chord = (omit = -1) => {
    const events = [0, 0xc0, 19];
    let last = 0;
    keys.forEach((key, i) => {
      if (key === omit) return;
      events.push(i - last, 0x90, key, 83);
      last = i;
    });
    for (const key of keys) {
      if (key === omit) continue;
      events.push(100 - last, 0x80, key, 0);
      last = 100;
    }
    return events;
  };
  const all = play(chord());
  for (const key of keys) {
    const fewer = play(chord(key));
    let power = 0;
    for (let i = rate / 2; i < rate; i++) power += (all[i] - fewer[i]) ** 2;
    expect(Math.sqrt(power / (rate / 2)), 'key ' + key).toBeGreaterThan(0.0001);
  }
});

test('releasing the first of two overlapping melodic notes leaves the second sounding', async () => {
  const play = await player();
  const notes = play([0, 0xc0, 19, 0, 0x90, 60, 120, 20, 0x90, 60, 70, 20, 0x80, 60, 0, 60, 0x80, 60, 0]);
  expect(notes.subarray(3 * rate / 4).some(x => Math.abs(x) > 0.001)).toBe(true);
});

test('released bass notes clear during a Canyon-style run while the final G rings', async () => {
  const play = await player();
  // Bright piano in the Base arrangement. Each note ends two ticks before the next.
  const events = [0, 0xc0, 1];
  for (const key of [36, 43, 45, 36, 43, 45, 48, 47, 45, 43, 41, 41, 42, 43, 40, 38, 36, 31]) {
    events.push(2, 0x90, key, 120, 12, 0x80, key, 0);
  }
  // The final key lifts at 3.15 s. With delayed voice reuse, earlier notes
  // still rival its strong 196 Hz harmonic in the release.
  const tail = play(events, 4096, 4).subarray(rate * 3.2, rate * 3.6);
  const g = amplitude(tail, 196);
  expect(g).toBeGreaterThan(0.001);
  for (const hz of [65, 110, 130, 220]) {
    expect(amplitude(tail, hz), hz + ' Hz').toBeLessThan(g / 5);
  }
});
