import type { Sample, SampleFolder } from './samples';

/** A song's address on the site: "Dunes and Saloons.MID" is /dunes-and-saloons. */
export const slug = (name: string) =>
  name.replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The song a page address names, if any. */
export function songAt(pathname: string, albums: SampleFolder[]): Sample | undefined {
  const wanted = pathname.replace(/^\/|\/$/g, '').toLowerCase();
  return wanted ? albums.flatMap(a => a.songs).find(s => slug(s.name) === wanted || s.alias === wanted) : undefined;
}
