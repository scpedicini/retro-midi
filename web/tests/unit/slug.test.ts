// Song links such as /canyon (src/slug.ts).
import { expect, test } from 'vitest';
import { Profile } from '../../src/core/profile';
import { SAMPLES } from '../../src/samples';
import { slug, songAt } from '../../src/slug';

test('song links find their songs', () => {
  expect(slug('Dunes and Saloons.MID')).toBe('dunes-and-saloons');
  expect(songAt('/canyon', SAMPLES)?.name).toBe('CANYON.MID');
  expect(songAt('/Dunes-and-Saloons/', SAMPLES)?.name).toBe('Dunes and Saloons.MID');
  for (const path of ['/', '/index.html', '/nope']) expect(songAt(path, SAMPLES)).toBeUndefined();
});

test('the short link opens Discombobulation Station with its Windows 3.1 preset', () => {
  const song = songAt('/discombobulation', SAMPLES);
  expect(song).toMatchObject({ name: 'Discombobulation Station.MID', preset: { profile: Profile.Win31 } });
  expect(song).toBe(songAt('/discombobulation-station', SAMPLES));
});

test('bundled song links and aliases are unique', () => {
  const songs = SAMPLES.flatMap(a => a.songs);
  const all = songs.flatMap(s => s.alias === undefined ? [slug(s.name)] : [slug(s.name), s.alias]);
  expect(new Set(all).size).toBe(all.length);
  for (const s of all) expect(s).toMatch(/^[a-z0-9-]+$/); // what the Caddy rule lets through
});
