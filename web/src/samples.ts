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
// "hardware" is "3.1", "95" or "98"; "speakers" is Cheap speakers on or off; "mapper" is "auto",
// "base", "extended" or "all". Whatever a song leaves out stays as the visitor had it. Songs listed
// come first, in that order. Other files follow in natural order (2 before 10).
import { MapperMode } from './core/midi';
import { Profile } from './core/profile';

export interface Preset {
  profile?: Profile;
  mapper?: MapperMode;
  speakers?: boolean;
}

export interface Sample {
  name: string;
  url: string;
  preset: Preset;
}

export interface SampleFolder {
  title: string;
  songs: Sample[];
}

export interface Manifest {
  title?: string;
  songs?: Record<string, { hardware?: string; speakers?: boolean; mapper?: string }>;
}

const HARDWARE: Record<string, Profile> = { '3.1': Profile.Win31, '95': Profile.Win95, '98': Profile.Win98 };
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
      if (!(s.hardware in HARDWARE)) throw new Error(`${name}: hardware must be "3.1", "95" or "98", not ${JSON.stringify(s.hardware)}`);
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
    return { name, url, preset };
  });
  const rest = [...byName.keys()].filter(n => !manifest.songs?.[n]).sort(order.compare);
  for (const name of rest) songs.push({ name, url: byName.get(name)!, preset: {} });
  return { title: manifest.title || DEFAULT_TITLE, songs };
}

export function albums(files: Record<string, string>, manifests: Record<string, Manifest>): SampleFolder[] {
  const folders = new Map<string, Record<string, string>>();
  for (const [path, url] of Object.entries(files)) {
    const dir = path.slice(0, path.lastIndexOf('/'));
    if (!folders.has(dir)) folders.set(dir, {});
    folders.get(dir)![path] = url;
  }
  return [...folders].sort(([a], [b]) => order.compare(a, b)).map(([dir, songs]) => {
    const manifest = manifests[dir + '/samples.json'];
    return sampleFolder(songs, { ...manifest, title: manifest?.title || dir.split('/').pop() });
  });
}

// The site's connect-src permits same-origin fetches but blocks inline data: URLs.
const files = import.meta.glob<string>(['../samples/*/*.{mid,midi,rmi,kar,smf}', '!../samples/Sample MIDIs/**'],
  { query: '?url&no-inline', import: 'default', eager: true, caseSensitive: false });
const manifests = import.meta.glob<Manifest>(['../samples/*/samples.json', '!../samples/Sample MIDIs/**'],
  { import: 'default', eager: true });

// Sample MIDIs holds test songs (a long name, two channels, a scale) for pnpm dev and the tests. A
// build leaves its files out entirely, which takes a lazy glob: an eager one emits them even here.
if (import.meta.env.DEV) {
  const dev = import.meta.glob<string>('../samples/Sample MIDIs/*.{mid,midi,rmi,kar,smf}',
    { query: '?url&no-inline', import: 'default', caseSensitive: false });
  for (const [path, load] of Object.entries(dev)) files[path] = await load();
  Object.assign(manifests, import.meta.glob<Manifest>('../samples/Sample MIDIs/samples.json', { import: 'default', eager: true }));
}

export const SAMPLES = albums(files, manifests);
