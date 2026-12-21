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
};
