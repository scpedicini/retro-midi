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

export async function filesTransaction<T>(mode: IDBTransactionMode, body: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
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
    const v = await filesTransaction('readonly', s => s.get(KEY) as IDBRequest<SoundFont | undefined>);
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

/** A GM.SF2 download under way: `bytes` settles when it's done, and `received`/`total` say how far it
 *  has got (`total` is null when the size isn't known). */
export class FontDownload {
  received = 0;
  total: number | null = null;
  readonly bytes: Promise<Uint8Array>;

  constructor(sources: readonly string[] = SOUND_FONT_SOURCES, hash: string | null = SOUND_FONT_SHA256, timing?: Partial<Timing>) {
    this.bytes = downloadSoundFont((received, total) => { this.received = received; this.total = total; }, sources, hash, timing);
    this.bytes.catch(() => {}); // whoever waits for it hears of a failure; it's not unhandled meanwhile
  }
}

/** How downloadSoundFont paces itself, in milliseconds. */
export interface Timing {
  /** A source that sends nothing for this long has failed. */
  stallMs: number;
  /** A source still not close to done after this long gets company: the next source starts too. */
  backupMs: number;
  /** Two sources run side by side this long, then the one that will finish first at the pace each
   *  kept meanwhile carries on. */
  trialMs: number;
  /** How often that's looked at. */
  tickMs: number;
}

const TIMING: Timing = { stallMs: 10_000, backupMs: 6_000, trialMs: 4_000, tickMs: 250 };
const GUESSED_SIZE = 3_300_000; // for a source that doesn't say its size (gm.sf2 is about 3.2 MB)

/** Fetches GM.SF2 from its sources, best first, accepting only the file with `hash`. A source that
 *  fails, or sends the wrong file, gives way to the next at once. One that's slow gets the next as a
 *  backup alongside it; after a trial, the one that will finish sooner carries on and the other
 *  stops. (If the visitor's own connection is what's slow, that's the one that was ahead.) If every
 *  source fails, the error is the last one's problem. */
export function downloadSoundFont(progress: (received: number, total: number | null) => void,
  sources: readonly string[] = SOUND_FONT_SOURCES, hash: string | null = SOUND_FONT_SHA256,
  timing: Partial<Timing> = {}, signal?: AbortSignal): Promise<Uint8Array> {
  return downloadVerified(progress, sources, async bytes => {
    if (await sha256Hex(bytes) !== hash) throw new Error("the file wasn't the right GM.SF2");
    return bytes;
  }, timing, signal);
}

/** Race slow mirrors, but only accept a response after verifying its contents. */
export function downloadVerified<T>(progress: (received: number, total: number | null) => void,
  sources: readonly string[], verify: (bytes: Uint8Array) => Promise<T>,
  timing: Partial<Timing> = {}, signal?: AbortSignal): Promise<T> {
  const t = { ...TIMING, ...timing };
  return new Promise((resolve, reject) => {
    /** `mark`: bytes it had when the current trial began (and when). */
    interface Attempt {
      url: string; ctrl: AbortController; started: number; received: number; total: number | null; dropped: boolean;
      mark: { at: number; received: number };
    }
    const queue = [...sources];
    const running: Attempt[] = [];
    const retired: string[] = []; // lost a trial: tried again only once everything else has failed
    let problem = 'there is nowhere to get it from';
    let settled = false;
    const ticker = setInterval(tick, t.tickMs);

    const settle = () => {
      settled = true;
      clearInterval(ticker);
      for (const a of running) { a.dropped = true; a.ctrl.abort(); }
    };
    const fail = (why: string) => { settle(); reject(new Error(why)); };
    const knownTotal = () => running.find(a => a.total)?.total ?? GUESSED_SIZE;
    /** Milliseconds `a` still needs at the pace it kept since `mark` (one that went quiet: never). */
    const eta = (a: Attempt, now: number) => {
      const rate = (a.received - a.mark.received) / Math.max(1, now - a.mark.at);
      const left = (a.total ?? knownTotal()) - a.received;
      if (left < 0) return Infinity; // more than the file's size: it isn't the file
      return rate > 0 ? left / rate : Infinity;
    };
    const report = () => {
      const best = running.reduce((x, y) => (y.received > x.received ? y : x));
      progress(best.received, best.total);
    };

    /** Starts the next source; false if none are left. */
    function launch(url = queue.shift()): boolean {
      if (url === undefined) return false;
      const now = performance.now();
      const a: Attempt = { url, ctrl: new AbortController(), started: now, received: 0, total: null, dropped: false,
        mark: { at: now, received: 0 } };
      for (const r of running) r.mark = { at: now, received: r.received }; // a trial starts: all paced from here
      running.push(a);
      download(url, (received, total) => {
        a.received = received;
        a.total = total;
        if (!settled && !a.dropped) report();
      }, t.stallMs, a.ctrl.signal)
        .then(async bytes => {
          if (settled || a.dropped) return;
          const verified = await verify(bytes);
          if (settled || a.dropped) return;
          settle();
          resolve(verified);
        })
        .catch(e => {
          if (settled || a.dropped) return;
          problem = e instanceof Error ? e.message : String(e);
          running.splice(running.indexOf(a), 1);
          // A failure: the next one at once; with none left, one that lost a trial.
          if (!launch() && running.length === 0 && !launch(retired.shift())) fail(problem);
          else if (running.length) report();
        });
      return true;
    }

    function tick() {
      if (settled) return;
      const now = performance.now();
      if (running.length === 1) {
        const a = running[0];
        if (queue.length && now - a.started >= t.backupMs && eta(a, now) > t.backupMs) launch();
        else if (now - a.mark.at > t.backupMs) a.mark = { at: now, received: a.received }; // judge its recent pace
      } else if (running.length > 1 && now - running[running.length - 1].started >= t.trialMs) {
        const keep = running.reduce((x, y) => (eta(y, now) < eta(x, now) ? y : x));
        for (const a of running) if (a !== keep) { a.dropped = true; a.ctrl.abort(); retired.push(a.url); }
        running.splice(0, running.length, keep);
        report();
      }
    }

    signal?.addEventListener('abort', () => { if (!settled) fail('the download was stopped'); });
    if (signal?.aborted) fail('the download was stopped');
    else if (!launch()) fail(problem);
  });
}

/** Fetches `url` whole, reporting bytes as they arrive (`total` is null when the size isn't known).
 *  Gives up if nothing arrives for `stallMs`, or when `signal` aborts. Errors are phrased to follow
 *  "Couldn't load GM.SF2: ". */
export async function download(url: string, progress: (received: number, total: number | null) => void,
  stallMs = TIMING.stallMs, signal?: AbortSignal): Promise<Uint8Array> {
  const ctrl = new AbortController();
  let timer = setTimeout(() => ctrl.abort(), stallMs);
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), stallMs); };
  const stop = () => ctrl.abort();
  signal?.addEventListener('abort', stop);
  try {
    if (signal?.aborted) throw new DOMException('aborted', 'AbortError');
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
    if (ctrl.signal.aborted) throw new Error(signal?.aborted ? 'the download was stopped' : 'the download stalled');
    if (e instanceof TypeError) throw new Error('the connection failed'); // fetch's network errors
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}
