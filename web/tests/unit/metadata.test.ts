import { expect, test } from 'vitest';
import { MIDIFile } from '../../src/core/midi';

function meta(type: number, text: string | number[]) {
  const data = typeof text === 'string' ? [...new TextEncoder().encode(text)] : text;
  return [0, 0xff, type, ...(data.length < 128 ? [data.length] : [0x81, data.length - 128]), ...data];
}

function midi(...tracks: number[][]) {
  const bytes = [77, 84, 104, 100, 0, 0, 0, 6, 0, tracks.length > 1 ? 1 : 0, 0, tracks.length, 0, 96];
  for (const t of tracks) bytes.push(77, 84, 114, 107, 0, 0, 0, t.length + 4, ...t, 0, 255, 47, 0);
  return new MIDIFile(Uint8Array.from(bytes));
}

test('sequence title and labelled credits survive without confusing copyright with authorship', () => {
  const m = midi([
    ...meta(2, '1995 Studio'), ...meta(3, '  Étude\0'), ...meta(1, 'Composer: Shaun Pedicini'),
    ...meta(1, 'author: Someone else'), ...meta(1, 'Just a comment'),
  ], meta(3, 'Piano'));
  expect(m.metadata).toEqual({ title: 'Étude', composer: 'Shaun Pedicini', author: 'Someone else', copyright: '1995 Studio' });
});

test('track names, empty titles and unlabelled comments do not replace filenames', () => {
  expect(midi([...meta(3, '  '), ...meta(1, 'unlabelled')], meta(3, 'Drums')).metadata).toEqual({});
});

test('legacy text and multi-byte event lengths', () => {
  expect(midi(meta(3, [67, 97, 102, 233])).metadata.title).toBe('Café');
  expect(midi(meta(3, 'x'.repeat(140))).metadata.title).toBe('x'.repeat(140));
});
