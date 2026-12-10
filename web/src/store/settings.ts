// Settings kept between visits (UserDefaults on the Mac).
const KEY = 'retromidi.';

function read(name: string): string | null {
  try { return localStorage.getItem(KEY + name); } catch { return null; }
}

function write(name: string, value: string) {
  try { localStorage.setItem(KEY + name, value); } catch { /* private mode or full: settings just aren't kept */ }
}

export const settings = {
  int(name: string, fallback: number): number {
    const v = Number(read(name));
    return read(name) !== null && Number.isInteger(v) ? v : fallback;
  },
  bool(name: string): boolean { return read(name) === 'true'; },
  set(name: string, value: number | boolean) { write(name, String(value)); },
  json<T>(name: string): T | null {
    const s = read(name);
    if (s === null) return null;
    try { return JSON.parse(s) as T; } catch { return null; }
  },
  setJSON(name: string, value: unknown) { write(name, JSON.stringify(value)); },
};

/** Measured song levels, kept between visits so a song played before starts at once. */
export const levelStore = {
  limit: 5000,
  peak(id: string): number | null {
    const v = settings.json<Record<string, number>>('songLevels.v1')?.[id];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  },
  save(peak: number, id: string) {
    let all = settings.json<Record<string, number>>('songLevels.v1') ?? {};
    if (Object.keys(all).length >= this.limit) all = {}; // only a cache: start over rather than grow forever
    all[id] = peak;
    settings.setJSON('songLevels.v1', all);
  },
};
