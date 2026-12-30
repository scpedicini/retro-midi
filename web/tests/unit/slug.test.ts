// Song links such as /canyon (src/slug.ts).
import { expect, test } from 'vitest';
import { SAMPLES } from '../../src/samples';
import { slug, songAt } from '../../src/slug';

test('song links find their songs', () => {
  expect(slug('Dunes and Saloons.MID')).toBe('dunes-and-saloons');
  expect(songAt('/canyon', SAMPLES)?.name).toBe('CANYON.MID');
  expect(songAt('/Dunes-and-Saloons/', SAMPLES)?.name).toBe('Dunes and Saloons.MID');
  for (const path of ['/', '/index.html', '/nope']) expect(songAt(path, SAMPLES)).toBeUndefined();
});

test('every bundled song has a link of its own', () => {
  const all = SAMPLES.flatMap(a => a.songs).map(s => slug(s.name));
  expect(new Set(all).size).toBe(all.length);
  for (const s of all) expect(s).toMatch(/^[a-z0-9-]+$/); // what the Caddy rule lets through
});
