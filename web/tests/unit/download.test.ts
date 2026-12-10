// downloadSoundFont against simulated sources: the first good one wins, a missing, wrong, stalled or
// slow one gives way to the next, and a visitor's own slow connection doesn't make it switch.
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { downloadSoundFont, type Timing } from '../../src/store/soundfont';

const FILE = new Uint8Array(64 * 1024).map((_, i) => (i * 7) & 0xff);
const HASH = createHash('sha256').update(FILE).digest('hex');
const OTHER = FILE.map(b => b ^ 1);
const FAST: Partial<Timing> = { stallMs: 400, backupMs: 150, trialMs: 120, tickMs: 10 };

interface Source {
  status?: number;
  body?: Uint8Array;
  /** Bytes per chunk and milliseconds between chunks. */
  chunk?: number;
  every?: number;
  /** Stops sending (without closing) after this many bytes. */
  stallAfter?: number;
  /** Sends no Content-Length. */
  noLength?: boolean;
}

/** Stubs fetch with the sources by URL; returns how often each was asked and whether it was stopped. */
function serve(sources: Record<string, Source>) {
  const asked: Record<string, number> = {}, stopped: Record<string, boolean> = {};
  vi.stubGlobal('fetch', async (url: string, init: { signal: AbortSignal }) => {
    asked[url] = (asked[url] ?? 0) + 1;
    const s = sources[url];
    if (!s) throw new TypeError('no such host');
    if (s.status && s.status !== 200) return new Response('nope', { status: s.status });
    const body = s.body ?? FILE, chunk = s.chunk ?? body.length, every = s.every ?? 0;
    let at = 0, timer: ReturnType<typeof setTimeout> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        init.signal.addEventListener('abort', () => { stopped[url] = true; clearTimeout(timer); c.error(new DOMException('aborted', 'AbortError')); });
        const push = () => {
          if (init.signal.aborted) return;
          if (s.stallAfter !== undefined && at >= s.stallAfter) return; // silence
          if (at >= body.length) { c.close(); return; }
          c.enqueue(body.slice(at, at + chunk));
          at += chunk;
          timer = setTimeout(push, every);
        };
        push();
      },
    });
    return new Response(stream, { headers: s.noLength ? {} : { 'content-length': String(body.length) } });
  });
  return { asked, stopped };
}

const get = (urls: string[], timing = FAST) => downloadSoundFont(() => {}, urls, HASH, timing);

afterEach(() => { vi.unstubAllGlobals(); });

describe('downloadSoundFont', () => {
  test('the first source is used when it works; the rest are never asked', async () => {
    const { asked } = serve({ a: {}, b: {} });
    expect(await get(['a', 'b'])).toEqual(FILE);
    expect(asked).toEqual({ a: 1 });
  });

  test('a missing source, an unreachable one or a wrong file gives way to the next at once', async () => {
    const { asked } = serve({ a: { status: 404 }, c: { body: OTHER }, d: {} });
    expect(await get(['a', 'b', 'c', 'd'])).toEqual(FILE);
    expect(asked).toEqual({ a: 1, b: 1, c: 1, d: 1 });
  });

  test('a source that stalls gives way to the next', async () => {
    const { stopped } = serve({ a: { chunk: 4096, every: 5, stallAfter: 8192 }, b: {} });
    expect(await get(['a', 'b'], { ...FAST, backupMs: 60_000 })).toEqual(FILE); // no backup: the stall decides
    expect(stopped.a).toBe(true);
  });

  test('a slow source gets the next as a backup, and the faster one carries on', async () => {
    const { asked, stopped } = serve({ a: { chunk: 256, every: 20 }, b: { chunk: 8192, every: 10 } });
    expect(await get(['a', 'b'])).toEqual(FILE);
    expect(asked).toEqual({ a: 1, b: 1 });
    expect(stopped.a).toBe(true);
  });

  test("when every source is as slow (the visitor's connection), the one that's ahead carries on", async () => {
    const { stopped } = serve({ a: { chunk: 1024, every: 10 }, b: { chunk: 1024, every: 10 } });
    expect(await get(['a', 'b'])).toEqual(FILE);
    expect(stopped.b).toBe(true);
    expect(stopped.a).toBeFalsy();
  });

  test('more than two sources: backups go down the list', async () => {
    const { asked } = serve({ a: { chunk: 128, every: 20 }, b: { chunk: 128, every: 20 }, c: { chunk: 16384, every: 5 } });
    expect(await get(['a', 'b', 'c'])).toEqual(FILE);
    expect(asked).toEqual({ a: 1, b: 1, c: 1 });
  });

  test('a backup that wins the trial but sends the wrong file: the one it replaced is tried again', async () => {
    const { asked } = serve({ a: { chunk: 512, every: 20 }, b: { body: OTHER, chunk: 2048, every: 20 } });
    expect(await get(['a', 'b'])).toEqual(FILE);
    expect(asked).toEqual({ a: 2, b: 1 });
  });

  test('a backup is kept when the first source goes quiet during the trial, however far it had got', async () => {
    const { stopped } = serve({ a: { chunk: 4096, every: 10, stallAfter: 40 * 1024 }, b: { chunk: 1024, every: 10 } });
    expect(await get(['a', 'b'], { ...FAST, stallMs: 5_000, backupMs: 120 })).toEqual(FILE);
    expect(stopped.a).toBe(true);
    expect(stopped.b).toBeFalsy();
  });

  test('a backup sending more than the file holds never wins the trial', async () => {
    const big = new Uint8Array(FILE.length * 4);
    const { asked, stopped } = serve({ a: { chunk: 1024, every: 10 }, b: { body: big, chunk: 16384, every: 10, noLength: true } });
    expect(await get(['a', 'b'])).toEqual(FILE);
    expect(asked.a).toBe(1); // never restarted
    expect(stopped.b).toBe(true);
  });

  test('cancelling stops every source and fails', async () => {
    const { stopped } = serve({ a: { chunk: 1024, every: 10 } });
    const stop = new AbortController();
    const got = downloadSoundFont(() => {}, ['a'], HASH, FAST, stop.signal);
    setTimeout(() => stop.abort(), 30);
    await expect(got).rejects.toThrow('the download was stopped');
    expect(stopped.a).toBe(true);
  });

  test("if every source fails, the error is the last one's", async () => {
    serve({ a: { status: 503 }, b: { body: OTHER } });
    await expect(get(['a', 'b'])).rejects.toThrow("the file wasn't the right GM.SF2");
    serve({ a: { body: OTHER }, b: { status: 404 } });
    await expect(get(['a', 'b'])).rejects.toThrow('the server answered 404');
    await expect(get([])).rejects.toThrow('there is nowhere to get it from');
  });

  test('progress follows the source that has got furthest', async () => {
    serve({ a: { chunk: 8192, every: 5 } });
    const seen: number[] = [];
    await downloadSoundFont(r => seen.push(r), ['a'], HASH, FAST);
    expect(seen.at(-1)).toBe(FILE.length);
    expect(seen).toEqual([...seen].sort((x, y) => x - y));
  });
});
