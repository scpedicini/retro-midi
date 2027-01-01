// Each directory in web/samples/ is an album on the desktop. An optional samples.json in
// that directory can give the folder a title, put the songs in order, and give a song the
// settings it's meant to be heard with, set when it's opened from the folder:
//
//   {
//     "title": "Sample MIDIs",
//     "songs": {
//       "CANYON.MID": { "hardware": "3.1" },
//       "PASSPORT.MID": { "hardware": "98", "speakers": false, "mapper": "auto" }
//     }
//   }
//
// "hardware" is "3.1", "95", "98" or "speaker" (the PC speaker); "speakers" is Cheap speakers on or off; "mapper" is "auto",
// "base", "extended" or "all". Whatever a song leaves out stays as the visitor had it. Songs listed
// come first, in that order. Other files follow in natural order (2 before 10).
//
// Text files in the directory (.nfo, .txt, .diz) follow the songs and open in Notepad. Notepad's
// font has the characters of IBM code page 437, so keep a UTF-8 file to those. A file with a number
// before its extension is a narrower layout of the file without it (RELEASE.36.NFO of RELEASE.NFO):
// it has no icon of its own, and Notepad shows it where the wider one doesn't fit, as on a phone.
import { MapperMode } from './core/midi';
import { Profile } from './core/profile';

export interface Preset {
  profile?: Profile;
  mapper?: MapperMode;
  speakers?: boolean;
}

export interface Sample {
  name: string;
  alias?: string;
  url: string;
  preset: Preset;
}

/** A text file that comes with an album, with any narrower layouts of it for small screens. */
export interface Doc {
  name: string;
  text: string;
  narrower?: string[];
}

export interface SampleFolder {
  title: string;
  songs: Sample[];
  docs?: Doc[];
}

export interface Manifest {
  title?: string;
  songs?: Record<string, { hardware?: string; speakers?: boolean; mapper?: string; alias?: string }>;
}

const HARDWARE: Record<string, Profile> = {
  '3.1': Profile.Win31, '95': Profile.Win95, '98': Profile.Win98, speaker: Profile.PCSpeaker,
};
const MAPPERS: Record<string, MapperMode> = {
  auto: MapperMode.Auto, base: MapperMode.Base, extended: MapperMode.Extended, all: MapperMode.All,
};
export const DEFAULT_TITLE = 'Sample MIDIs';
const order = new Intl.Collator('en', { numeric: true });

/** The folder's songs from file URLs (by path) and the manifest. Throws on a manifest mistake (an
 *  unknown song or value), so a build or test catches it rather than a visitor. */
export function sampleFolder(files: Record<string, string>, manifest: Manifest = {}): SampleFolder {
  const byName = new Map(Object.entries(files).map(([path, url]) => [path.split('/').pop()!, url]));
  const listed = Object.entries(manifest.songs ?? {});
  const songs: Sample[] = listed.map(([name, s]) => {
    const url = byName.get(name);
    if (!url) throw new Error(`samples.json lists ${name}, which isn't in the folder`);
    const preset: Preset = {};
    if (s.hardware !== undefined) {
      if (!(s.hardware in HARDWARE)) throw new Error(`${name}: hardware must be "3.1", "95", "98" or "speaker", not ${JSON.stringify(s.hardware)}`);
      preset.profile = HARDWARE[s.hardware];
    }
    if (s.mapper !== undefined) {
      if (!(s.mapper in MAPPERS)) throw new Error(`${name}: mapper must be "auto", "base", "extended" or "all", not ${JSON.stringify(s.mapper)}`);
      preset.mapper = MAPPERS[s.mapper];
    }
    if (s.speakers !== undefined) {
      if (typeof s.speakers !== 'boolean') throw new Error(`${name}: speakers must be true or false`);
      preset.speakers = s.speakers;
    }
    return { name, url, preset, alias: s.alias };
  });
  const rest = [...byName.keys()].filter(n => !manifest.songs?.[n]).sort(order.compare);
  for (const name of rest) songs.push({ name, url: byName.get(name)!, preset: {} });
  return { title: manifest.title || DEFAULT_TITLE, songs };
}

/** A folder's text files by name, in natural order, each with its narrower layouts: files named
 *  like it with a number before the extension. */
export function textFiles(byName: Record<string, string>): Doc[] {
  const docs = new Map<string, Doc>();
  const wider = (name: string) => name.replace(/\.\d+(\.[^.]+)$/, '$1');
  const names = Object.keys(byName).sort(order.compare);
  for (const name of names) if (wider(name) === name || !(wider(name) in byName)) docs.set(name, { name, text: byName[name] });
  for (const name of names) {
    const doc = docs.has(name) ? undefined : docs.get(wider(name));
    if (doc) (doc.narrower ??= []).push(byName[name]);
  }
  return [...docs.values()];
}

export function albums(files: Record<string, string>, manifests: Record<string, Manifest>,
  texts: Record<string, string> = {}): SampleFolder[] {
  const folders = new Map<string, Record<string, string>>();
  for (const [path, url] of Object.entries(files)) {
    const dir = path.slice(0, path.lastIndexOf('/'));
    if (!folders.has(dir)) folders.set(dir, {});
    folders.get(dir)![path] = url;
  }
  return [...folders].sort(([a], [b]) => order.compare(a, b)).map(([dir, songs]) => {
    const manifest = manifests[dir + '/samples.json'];
    const folder = sampleFolder(songs, { ...manifest, title: manifest?.title || dir.split('/').pop() });
    const docs = textFiles(Object.fromEntries(Object.entries(texts)
      .filter(([path]) => path.slice(0, path.lastIndexOf('/')) === dir).map(([path, text]) => [path.split('/').pop()!, text])));
    return docs.length ? { ...folder, docs } : folder;
  });
}

// The site's connect-src permits same-origin fetches but blocks inline data: URLs.
const files = import.meta.glob<string>(['../samples/*/*.{mid,midi,rmi,kar,smf}', '!../samples/Sample MIDIs/**'],
  { query: '?url&no-inline', import: 'default', eager: true, caseSensitive: false });
const manifests = import.meta.glob<Manifest>(['../samples/*/samples.json', '!../samples/Sample MIDIs/**'],
  { import: 'default', eager: true });
const texts = import.meta.glob<string>(['../samples/*/*.{nfo,txt,diz}', '!../samples/Sample MIDIs/**'],
  { query: '?raw', import: 'default', eager: true, caseSensitive: false });

// Sample MIDIs holds test songs (a long name, two channels, a scale) for pnpm dev and the tests. A
// build leaves its files out entirely, which takes a lazy glob: an eager one emits them even here.
if (import.meta.env.DEV) {
  const dev = import.meta.glob<string>('../samples/Sample MIDIs/*.{mid,midi,rmi,kar,smf}',
    { query: '?url&no-inline', import: 'default', caseSensitive: false });
  for (const [path, load] of Object.entries(dev)) files[path] = await load();
  Object.assign(manifests, import.meta.glob<Manifest>('../samples/Sample MIDIs/samples.json', { import: 'default', eager: true }));
}

export const SAMPLES = albums(files, manifests, texts);
