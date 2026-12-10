// The visitor's gm.sf2, kept in IndexedDB so it's fetched or asked for only once (SoundFontLocator
// on the Mac).

export const DOWNLOAD_PAGE = 'https://musical-artifacts.com/artifacts/713';

/** Where GM.SF2 can be fetched from, best first (set at build time; see vite.config.ts). Empty:
 *  visitors are asked for it. */
export const SOUND_FONT_SOURCES: readonly string[] = __SOUND_FONT_SOURCES__;
/** Its SHA-256 (golden.json's): a copy from any source must be exactly this file. */
const SOUND_FONT_SHA256: string | null = __SOUND_FONT_SHA256__;

export interface SoundFont {
  bytes: Uint8Array;
  name: string;
  /** Changes when a different file is chosen (part of where Windows 98 levels are remembered). */
  id: string;
}

const DB = 'retromidi', STORE = 'files', KEY = 'soundfont';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = body(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function sha256Hex(bytes: Uint8Array, length = 64): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return [...d].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, length);
}

export async function loadSoundFont(): Promise<SoundFont | null> {
  try {
    const v = await run('readonly', s => s.get(KEY) as IDBRequest<SoundFont | undefined>);
    return v && v.bytes instanceof Uint8Array ? v : null;
  } catch {
    return null; // no IndexedDB (some private modes): the font is just not remembered
  }
}

/** Remembers `bytes` as the sound font. `stored` is false if the browser wouldn't keep it (private
 *  mode, storage full): it's still used for this visit. */
export async function saveSoundFont(bytes: Uint8Array, name: string, ifNone = false): Promise<{ font: SoundFont; stored: boolean }> {
  const font: SoundFont = { bytes, name, id: await sha256Hex(bytes, 16) };
  try {
    return { font: await keep(font, ifNone), stored: true };
  } catch {
    return { font, stored: false };
  }
}

/** Stores `font`, or with `ifNone`, keeps the one already stored (another tab may have stored one
 *  the visitor chose) and returns that. One transaction, so nothing can come in between. */
async function keep(font: SoundFont, ifNone: boolean): Promise<SoundFont> {
  const db = await open();
  try {
    return await new Promise<SoundFont>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const s = tx.objectStore(STORE);
      let kept = font;
      if (ifNone) {
        const get = s.get(KEY) as IDBRequest<SoundFont | undefined>;
        get.onsuccess = () => {
          const v = get.result;
          if (v && v.bytes instanceof Uint8Array) kept = v;
          else s.put(font, KEY);
        };
      } else {
        s.put(font, KEY);
      }
      tx.oncomplete = () => resolve(kept);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Asks the browser not to clear this site's storage (the sound font) when space runs low. Best
 *  effort, and Firefox asks the visitor, so call it only right after they did something. */
export function keepStorage() {
  const s = navigator.storage;
  if (!s?.persist || !s.persisted) return;
  s.persisted().then(yes => yes || s.persist()).catch(() => {});
}

/** Fetches GM.SF2 from the first source that has the right file, trying each in turn. If none does,
 *  the error is the last one's problem. */
export async function downloadSoundFont(progress: (received: number, total: number | null) => void): Promise<Uint8Array> {
  let problem = 'there is nowhere to get it from';
  for (const url of SOUND_FONT_SOURCES) {
    try {
      const bytes = await download(url, progress);
      if (await sha256Hex(bytes) !== SOUND_FONT_SHA256) throw new Error("the file wasn't the right GM.SF2"); // never unchecked
      return bytes;
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
  }
  throw new Error(problem);
}

/** Fetches `url` whole, reporting bytes as they arrive (`total` is null when the size isn't known).
 *  Gives up if nothing arrives for `stallMs`. Errors are phrased to follow "Couldn't load GM.SF2: ". */
export async function download(url: string, progress: (received: number, total: number | null) => void,
  stallMs = 20_000): Promise<Uint8Array> {
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), stallMs);
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), stallMs); };
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-cache' }); // a retry mustn't get a bad copy again
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    // A compressed response's Content-Length counts compressed bytes, not the ones read below.
    const length = Number(res.headers.get('content-length'));
    const total = !res.headers.get('content-encoding') && length > 0 ? length : null;
    progress(0, total);
    if (!res.body) {
      const all = new Uint8Array(await res.arrayBuffer());
      progress(all.length, total);
      return all;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      chunks.push(value);
      received += value.length;
      progress(received, total);
    }
    const all = new Uint8Array(received);
    let at = 0;
    for (const c of chunks) { all.set(c, at); at += c.length; }
    return all;
  } catch (e) {
    if (ctrl.signal.aborted) throw new Error('the download stalled');
    if (e instanceof TypeError) throw new Error('the connection failed'); // fetch's network errors
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
