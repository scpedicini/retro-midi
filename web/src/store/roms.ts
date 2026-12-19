import { downloadVerified, filesTransaction, sha256Hex } from './soundfont';

export type ROMs = Record<string, Uint8Array>;
const required: Record<string, string> = __SC55_HASHES__;
const sizes = new Set([32768, 262144, 1048576]);

// The central directory supplies sizes even for ZIPs that use data descriptors.
// Never extract by pathname. Bound decompression before accepting any data.
async function unpack(zip: Uint8Array, accept: (bytes: Uint8Array) => Promise<void>) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const word = (offset: number) => view.getUint16(offset, true);
  const long = (offset: number) => view.getUint32(offset, true);
  let end = zip.length - 22;
  while (end >= Math.max(0, zip.length - 65557) && long(end) !== 0x06054b50) end--;
  if (end < 0 || long(end) !== 0x06054b50) throw Error('Invalid ZIP directory');
  let entry = long(end + 16);
  for (let i = 0; i < word(end + 10); i++) {
    if (long(entry) !== 0x02014b50) throw Error('Invalid ZIP entry');
    const size = long(entry + 24);
    const packed = long(entry + 20);
    const method = word(entry + 10);
    const local = long(entry + 42);
    entry += 46 + word(entry + 28) + word(entry + 30) + word(entry + 32);
    if (!sizes.has(size) || long(local) !== 0x04034b50) continue;
    const start = local + 30 + word(local + 26) + word(local + 28);
    if (start + packed > zip.length) throw Error('Truncated ZIP');
    const bytes = zip.slice(start, start + packed);
    if (method === 0) await accept(bytes);
    else if (method === 8) {
      const data = new Uint8Array(size);
      const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      let offset = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > size) {
          await reader.cancel();
          throw Error('Invalid ROM size');
        }
        data.set(value, offset);
        offset += value.length;
      }
      if (offset === size) await accept(data);
    }
  }
}

export async function verifyROMs(files: Uint8Array[]): Promise<ROMs> {
  const result: ROMs = {};
  async function accept(bytes: Uint8Array) {
    if (!sizes.has(bytes.length)) return;
    const name = required[await sha256Hex(bytes)];
    if (name) result[name] = bytes;
  }
  for (const file of files) {
    if (file[0] === 80 && file[1] === 75 && file[2] === 3 && file[3] === 4) await unpack(file, accept);
    else await accept(file);
  }
  if (Object.keys(result).length !== 5) throw Error('The files do not match the SC-55 v1.21 ROM set.');
  return result;
}

export async function saveROMs(roms: ROMs) {
  return filesTransaction('readwrite', store => store.put(roms, 'sc55')).then(() => true, () => false);
}

export async function loadROMs(progress: (received: number, total: number | null) => void): Promise<ROMs> {
  try {
    const stored = await filesTransaction('readonly', store => store.get('sc55'));
    if (stored) return await verifyROMs(Object.values(stored));
  } catch { /* Private storage or an incomplete copy. */ }
  if (__ROLAND_SOURCES__.length) {
    const roms = await downloadVerified(progress, __ROLAND_SOURCES__, bytes => verifyROMs([bytes]));
    await saveROMs(roms);
    return roms;
  }
  throw Error('No SC-55 ROMs are installed.');
}
