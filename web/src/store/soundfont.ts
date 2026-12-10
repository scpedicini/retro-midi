// The visitor's gm.sf2, kept in IndexedDB so it's asked for only once (SoundFontLocator on the Mac).

export const DOWNLOAD_PAGE = 'https://musical-artifacts.com/artifacts/713';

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
export async function saveSoundFont(bytes: Uint8Array, name: string): Promise<{ font: SoundFont; stored: boolean }> {
  const font: SoundFont = { bytes, name, id: await sha256Hex(bytes, 16) };
  try {
    await run('readwrite', s => s.put(font, KEY));
    return { font, stored: true };
  } catch {
    return { font, stored: false };
  }
}
