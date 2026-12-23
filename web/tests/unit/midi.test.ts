import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { MapperMode, MIDIError, MIDIFile, route } from '../../src/core/midi';
import { Profile } from '../../src/core/profile';
import { repo } from './engines-node';

const fixture = (n: string) => new MIDIFile(readFileSync(repo('tests/fixtures/' + n)));

describe('MIDIFile', () => {
  test('reads the scale fixture', () => {
    const m = fixture('scale.mid');
    expect(m.format).toBe(0);
    expect(m.tracks.length).toBe(1);
    expect(m.noteCounts[0]).toBeGreaterThan(0);
    expect(m.noteCounts[9]).toBeGreaterThan(0);
    expect(m.duration).toBeGreaterThan(1.5);
  });

  test('unwraps RIFF RMID files', () => {
    const smf = readFileSync(repo('tests/fixtures/scale.mid'));
    const rmi = new Uint8Array(20 + smf.length);
    const v = new DataView(rmi.buffer);
    rmi.set([...'RIFF'].map(c => c.charCodeAt(0)), 0);
    v.setUint32(4, 12 + smf.length, true);
    rmi.set([...'RMIDdata'].map(c => c.charCodeAt(0)), 8);
    v.setUint32(16, smf.length, true);
    rmi.set(smf, 20);
    expect(Array.from(new MIDIFile(rmi).smf)).toEqual(Array.from(smf));
  });

  test('rejects other files', () => {
    expect(() => new MIDIFile(new TextEncoder().encode('hello, this is not MIDI'))).toThrow(MIDIError);
  });

  test('converts between ticks and seconds through tempo changes', () => {
    // 96 ticks per quarter; 120 bpm, then 60 bpm from tick 192.
    const ev = [0x00, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 0x81, 0x40, 0xff, 0x51, 3, 0x0f, 0x42, 0x40,
      0x81, 0x40, 0x90, 60, 100, 0x00, 0xff, 0x2f, 0x00];
    const bytes = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, ev.length, ...ev];
    const m = new MIDIFile(Uint8Array.from(bytes));
    expect(m.secondsAtTick(192)).toBeCloseTo(1.0);
    expect(m.secondsAtTick(384)).toBeCloseTo(3.0);
    expect(m.tickAtSeconds(2.0)).toBe(288);
    expect(m.duration).toBeCloseTo(3.0);
  });

  test('Auto picks the arrangement Windows would have played', () => {
    const dual = fixture('dual.mid');
    expect(dual.isDualAuthored).toBe(true);
    expect(dual.resolve(MapperMode.Auto, Profile.Win31)).toBe(MapperMode.Base);
    expect(dual.resolve(MapperMode.Auto, Profile.Win95)).toBe(MapperMode.Extended);
    expect(dual.resolve(MapperMode.Auto, Profile.PCSpeaker)).toBe(MapperMode.Base);
    expect(fixture('scale.mid').resolve(MapperMode.Auto, Profile.Win31)).toBe(MapperMode.All);
  });

  test('the mapper drops and moves channels', () => {
    expect(route(MapperMode.Base, 15)).toBe(9);
    expect(route(MapperMode.Base, 0)).toBeNull();
    expect(route(MapperMode.Extended, 12)).toBeNull();
    const base = new MIDIFile(fixture('dual.mid').smfData(MapperMode.Base));
    expect(base.noteCounts.slice(0, 9).every(n => n === 0)).toBe(true);
    expect(base.noteCounts[9]).toBe(2); // drums moved from 16 to 10
    expect(base.noteCounts[12]).toBe(4);
    expect(base.duration).toBeCloseTo(fixture('dual.mid').duration);
  });
});
