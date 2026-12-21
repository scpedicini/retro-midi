// The sample folder's songs and settings: web/samples/ and samples.json (see src/samples.ts).
import { existsSync, readdirSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { MapperMode } from '../../src/core/midi';
import { Profile } from '../../src/core/profile';
import { albums, DEFAULT_TITLE, sampleFolder, SAMPLES, textFiles } from '../../src/samples';

const files = { '../samples/B.MID': '/b.mid', '../samples/A.MID': '/a.mid', '../samples/C.MID': '/c.mid' };

describe('sampleFolder', () => {
  test('listed songs come first, in order, with their settings; the rest follow alphabetically, as they are', () => {
    const f = sampleFolder(files, {
      title: 'Demos',
      songs: { 'C.MID': { hardware: '98', speakers: false, mapper: 'all' }, 'B.MID': { hardware: '3.1' } },
    });
    expect(f.title).toBe('Demos');
    expect(f.songs).toEqual([
      { name: 'C.MID', url: '/c.mid', preset: { profile: Profile.Win98, speakers: false, mapper: MapperMode.All } },
      { name: 'B.MID', url: '/b.mid', preset: { profile: Profile.Win31 } },
      { name: 'A.MID', url: '/a.mid', preset: {} },
    ]);
  });

  test('no manifest: every song as it is, and the default title; no songs: an empty folder', () => {
    expect(sampleFolder(files).songs.map(s => s.name)).toEqual(['A.MID', 'B.MID', 'C.MID']);
    expect(sampleFolder({}).songs).toEqual([]);
    expect(sampleFolder({}).title).toBe(DEFAULT_TITLE);
  });

  test('mistakes are caught', () => {
    expect(() => sampleFolder(files, { songs: { 'D.MID': {} } })).toThrow("isn't in the folder");
    expect(() => sampleFolder(files, { songs: { 'A.MID': { hardware: '2000' } } })).toThrow('hardware');
    expect(() => sampleFolder(files, { songs: { 'A.MID': { mapper: 'some' } } })).toThrow('mapper');
    expect(() => sampleFolder(files, { songs: { 'A.MID': { speakers: 'yes' as unknown as boolean } } })).toThrow('speakers');
  });

  test('album folders have independent names, presets and natural track ordering', () => {
    const list = albums({
      'B/1.mid': '/b1', 'A/10.mid': '/a10', 'A/2.mid': '/a2', 'A/1.mid': '/a1',
    }, { 'B/samples.json': { title: 'Bonus', songs: { '1.mid': { speakers: true } } } });
    expect(list.map(a => a.title)).toEqual(['A', 'Bonus']);
    expect(list[0].songs.map(s => s.url)).toEqual(['/a1', '/a2', '/a10']);
    expect(list[0].songs[0].preset).toEqual({});
    expect(list[1].songs[0].preset).toEqual({ speakers: true });
    expect(albums({}, {})).toEqual([]);
  });

  test("an album's text files follow its songs, in natural order; other folders' are left out", () => {
    const list = albums({ 'A/1.mid': '/a1', 'B/1.mid': '/b1' }, {},
      { 'A/README.TXT': 'read me', 'A/2.nfo': 'two', 'C/LOST.TXT': 'no songs here' });
    expect(list[0].docs).toEqual([{ name: '2.nfo', text: 'two' }, { name: 'README.TXT', text: 'read me' }]);
    expect(list[1].docs).toBeUndefined();
    expect(list.length).toBe(2);
  });

  test('a file with a number before its extension is a narrower layout of the file without it', () => {
    expect(textFiles({ 'RELEASE.36.NFO': 'narrow', 'RELEASE.NFO': 'wide', 'RELEASE.50.NFO': 'medium', 'NOTES.TXT': 'notes',
      'V1.2.TXT': 'on its own: there is no V1.TXT', 'RELEASE copy.NFO': 'a copy' })).toEqual([
      { name: 'NOTES.TXT', text: 'notes' },
      { name: 'RELEASE copy.NFO', text: 'a copy' },
      { name: 'RELEASE.NFO', text: 'wide', narrower: ['narrow', 'medium'] },
      { name: 'V1.2.TXT', text: 'on its own: there is no V1.TXT' },
    ]);
  });

  test('every album file has its own fetchable URL', () => {
    const root = new URL('../../samples/', import.meta.url);
    const names = existsSync(root) ? readdirSync(root, { recursive: true, encoding: 'utf8' }) : [];
    const midis = names.filter(n => /^[^/]+\/[^/]+\.(mid|midi|rmi|kar|smf)$/i.test(n));
    const songs = SAMPLES.flatMap(a => a.songs);
    expect(songs.map(s => s.name).sort()).toEqual(midis.map(n => n.split('/')[1]).sort());
    for (const s of songs) expect(s.url).toMatch(/^\//);
  });
});
