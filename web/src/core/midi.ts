// Standard MIDI File parsing, timing and the Windows MIDI Mapper. Port of MIDIFile.swift.
import { Profile } from './profile';

export class MIDIError extends Error {}

/** Which channels to send to the synth, like Windows' MIDI Mapper did.
 *
 * Microsoft's MPC authoring guidelines had composers write each song twice in one file: a full
 * "extended" arrangement on channels 1-10 (drums on 10) and a cut-down "base-level" one on
 * channels 13-16 (drums on 16) for cheap FM cards. */
export enum MapperMode { Auto = 0, Base, Extended, All }

export const MAPPER_MODES = [MapperMode.Auto, MapperMode.Base, MapperMode.Extended, MapperMode.All];

export function mapperMenuTitle(m: MapperMode): string {
  return ['Auto (like Windows did)', 'Base-level only (ch 13-16)', 'Extended only (ch 1-10)', 'All 16 channels'][m];
}

export function mapperShortTitle(m: MapperMode): string {
  return ['Auto', 'Base-level ch 13-16', 'Extended ch 1-10', 'All channels'][m];
}

/** Maps a 0-based input channel to its output channel, or null to drop it. */
export function route(m: MapperMode, ch: number): number | null {
  switch (m) {
    case MapperMode.Auto:
    case MapperMode.All:
      return ch;
    case MapperMode.Extended:
      return ch <= 9 ? ch : null;
    case MapperMode.Base:
      if (ch === 15) return 9; // base-level drums (16) -> GM drums (10)
      if (ch >= 12 && ch <= 14) return ch;
      return null;
  }
}

export interface MIDIEvent {
  tick: number;
  bytes: Uint8Array; // complete event including its status byte
}

export interface MIDIMetadata {
  title?: string;
  composer?: string;
  author?: string;
  artist?: string;
  copyright?: string;
}

/** Only the first track's name identifies a whole format 0 or 1 song. A copyright notice
 *  isn't a composer credit. For credits accept explicitly labelled text events. */
function readMetadata(events: MIDIEvent[]): MIDIMetadata {
  const info: MIDIMetadata = {};
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  for (const { tick, bytes } of events) {
    if (tick > 0) break;
    const type = bytes[1];
    if (bytes[0] !== 0xff || type < 1 || type > 3) continue;
    let start = 2;
    while (bytes[start++] & 0x80) { /* variable-length size, already parsed */ }
    const data = bytes.subarray(start);
    if (!data.length || data.length > 1024) continue;
    let text: string;
    try { text = utf8.decode(data); }
    catch { text = new TextDecoder('windows-1252').decode(data); }
    text = text.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
    if (!text) continue;
    if (type === 3) info.title ??= text;
    if (type === 2) info.copyright ??= text;
    if (type === 1) {
      const credit = /^(composer|author|artist)\s*:\s*(.+)$/i.exec(text);
      if (credit) info[credit[1].toLowerCase() as 'composer' | 'author' | 'artist'] ??= credit[2];
    }
  }
  return info;
}

const ascii = (d: Uint8Array, p: number, s: string) =>
  p + s.length <= d.length && [...s].every((c, i) => d[p + i] === c.charCodeAt(0));

export class MIDIFile {
  readonly format: number;
  readonly division: number;
  readonly tracks: MIDIEvent[][];
  /** The plain SMF bytes (unwrapped from RIFF RMID if needed). */
  readonly smf: Uint8Array;
  readonly noteCounts: number[];
  readonly lastTick: number;
  private info?: MIDIMetadata;

  /** Decode only on demand. The renderers also parse the file, including in the audio worklet. */
  get metadata(): MIDIMetadata {
    return this.info ??= this.format <= 1 ? readMetadata(this.tracks[0]) : {};
  }
  readonly tempos: { tick: number; usPerQuarter: number }[];

  constructor(raw: Uint8Array) {
    let d = raw;
    // Windows .RMI files wrap a MIDI file in a RIFF container.
    if (d.length >= 12 && ascii(d, 0, 'RIFF') && ascii(d, 8, 'RMID')) {
      let p = 12;
      let found: Uint8Array | null = null;
      while (p + 8 <= d.length) {
        const len = (d[p + 4] | (d[p + 5] << 8) | (d[p + 6] << 16) | (d[p + 7] << 24)) >>> 0;
        if (ascii(d, p, 'data')) {
          found = d.slice(p + 8, Math.min(p + 8 + len, d.length));
          break;
        }
        p += 8 + len + (len & 1);
      }
      if (!found) throw new MIDIError('not a Standard MIDI File');
      d = found;
    }
    if (d.length < 14 || !ascii(d, 0, 'MThd')) throw new MIDIError('not a Standard MIDI File');
    this.smf = d.slice();
    const be32 = (p: number) => ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
    const hdrLen = be32(4);
    this.format = (d[8] << 8) | d[9];
    const ntrks = (d[10] << 8) | d[11];
    this.division = (d[12] << 8) | d[13];

    const counts = new Array<number>(16).fill(0);
    const tempoList: { tick: number; usPerQuarter: number }[] = [];
    let maxTick = 0;
    const parsed: MIDIEvent[][] = [];
    let p = 8 + hdrLen;
    while (p + 8 <= d.length && parsed.length < ntrks) {
      const len = be32(p + 4);
      const isTrack = ascii(d, p, 'MTrk');
      const start = p + 8;
      const end = Math.min(start + len, d.length);
      p = start + len;
      if (!isTrack) continue;

      const events: MIDIEvent[] = [];
      let q = start;
      let tick = 0;
      let running = 0;
      const vlq = (): number | null => {
        let v = 0;
        for (let i = 0; i < 4; i++) {
          if (q >= end) return null;
          const b = d[q++];
          v = v * 128 + (b & 0x7f);
          if (b < 0x80) return v;
        }
        return v;
      };
      trackLoop: while (q < end) {
        const delta = vlq();
        if (delta === null) break;
        tick += delta;
        if (q >= end) break;
        const s = d[q];
        const evStart = q;
        let bytes: Uint8Array;
        if (s === 0xff) {
          if (q + 1 >= end) break;
          const type = d[q + 1];
          q += 2;
          const l = vlq();
          if (l === null) break;
          const stop = Math.min(q + l, end);
          bytes = d.slice(evStart, stop);
          if (type === 0x51 && stop - q === 3) {
            const us = (d[q] << 16) | (d[q + 1] << 8) | d[q + 2];
            if (us > 0) tempoList.push({ tick, usPerQuarter: us });
          }
          q = stop;
          events.push({ tick, bytes });
          if (type === 0x2f) break trackLoop;
          continue;
        } else if (s === 0xf0 || s === 0xf7) {
          q += 1;
          const l = vlq();
          if (l === null) break;
          const stop = Math.min(q + l, end);
          bytes = d.slice(evStart, stop);
          q = stop;
          running = 0;
        } else {
          if (s & 0x80) {
            if (s >= 0xf0) throw new MIDIError(`unreadable MIDI data at byte ${q}`);
            running = s;
            q += 1;
          } else if (running === 0) {
            throw new MIDIError(`unreadable MIDI data at byte ${q}`);
          }
          const kind = running & 0xf0;
          const n = kind === 0xc0 || kind === 0xd0 ? 1 : 2;
          if (q + n > end) break;
          bytes = new Uint8Array(1 + n);
          bytes[0] = running;
          bytes.set(d.subarray(q, q + n), 1);
          q += n;
          if (kind === 0x90 && bytes[2] > 0) counts[running & 0x0f] += 1;
        }
        events.push({ tick, bytes });
      }
      maxTick = Math.max(maxTick, tick);
      parsed.push(events);
    }
    if (parsed.length === 0) throw new MIDIError('not a Standard MIDI File');
    this.tracks = parsed;
    this.noteCounts = counts;
    // A stable sort, like Swift's sorted(by:) on these (tick-ordered per track) lists.
    this.tempos = tempoList.map((t, i) => ({ t, i })).sort((a, b) => a.t.tick - b.t.tick || a.i - b.i).map(x => x.t);
    this.lastTick = maxTick;
  }

  // Timing

  get smpteSecondsPerTick(): number | null {
    if (!(this.division & 0x8000)) return null;
    const hi = (this.division >> 8) & 0xff;
    const fps = -(hi >= 128 ? hi - 256 : hi);
    const tpf = this.division & 0xff;
    return fps > 0 && tpf > 0 ? 1 / (fps * tpf) : 1 / 1000;
  }

  get ticksPerQuarter(): number { return Math.max(1, this.division & 0x7fff); }

  secondsAtTick(t: number): number {
    const spt = this.smpteSecondsPerTick;
    if (spt !== null) return t * spt;
    let sec = 0, lastT = 0, us = 500_000;
    for (const tp of this.tempos) {
      if (tp.tick >= t) break;
      sec += ((tp.tick - lastT) * us) / 1e6 / this.ticksPerQuarter;
      lastT = tp.tick;
      us = tp.usPerQuarter;
    }
    return sec + ((t - lastT) * us) / 1e6 / this.ticksPerQuarter;
  }

  tickAtSeconds(s: number): number {
    const spt = this.smpteSecondsPerTick;
    if (spt !== null) return Math.trunc(s / spt);
    let sec = 0, lastT = 0, us = 500_000;
    for (const tp of this.tempos) {
      const segment = ((tp.tick - lastT) * us) / 1e6 / this.ticksPerQuarter;
      if (sec + segment > s) break;
      sec += segment;
      lastT = tp.tick;
      us = tp.usPerQuarter;
    }
    return lastT + Math.trunc(((s - sec) * 1e6) / us * this.ticksPerQuarter);
  }

  get duration(): number { return this.secondsAtTick(this.lastTick); }

  // MIDI Mapper

  /** True when the file follows Microsoft's dual-arrangement layout: notes on 1-10 and on 13-16,
   *  with 11-12 left empty. */
  get isDualAuthored(): boolean {
    const c = this.noteCounts;
    return c.slice(0, 10).some(n => n > 0) && c.slice(12, 16).some(n => n > 0) && c[10] === 0 && c[11] === 0;
  }

  /** Auto picks what the Windows MIDI Mapper would have played: the base-level arrangement on a
   *  Windows 3.1 FM card, the extended one on General MIDI setups. Ordinary files play untouched. */
  resolve(mode: MapperMode, profile: Profile): MapperMode {
    if (mode !== MapperMode.Auto) return mode;
    if (!this.isDualAuthored) return MapperMode.All;
    return profile === Profile.Win31 || profile === Profile.PCSpeaker ? MapperMode.Base : MapperMode.Extended;
  }

  /** The SMF bytes with channels dropped or moved for the given mapper mode. */
  smfData(mode: MapperMode): Uint8Array {
    if (mode === MapperMode.All || mode === MapperMode.Auto) return this.smf;
    const out: number[] = [0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6,
      this.format >> 8, this.format & 0xff, (this.tracks.length >> 8) & 0xff, this.tracks.length & 0xff,
      this.division >> 8, this.division & 0xff];
    for (const track of this.tracks) {
      const tb: number[] = [];
      let last = 0;
      let ended = false;
      for (const e of track) {
        const b = Array.from(e.bytes);
        if (b[0] < 0xf0) {
          const ch = route(mode, b[0] & 0x0f);
          if (ch === null) continue;
          b[0] = (b[0] & 0xf0) | ch;
        }
        for (const x of vlq(e.tick - last)) tb.push(x);
        last = e.tick;
        for (const x of b) tb.push(x); // not push(...b): a big SysEx would exceed the argument limit
        if (b.length >= 2 && b[0] === 0xff && b[1] === 0x2f) { ended = true; break; }
      }
      if (!ended) tb.push(0, 0xff, 0x2f, 0);
      const n = tb.length;
      out.push(0x4d, 0x54, 0x72, 0x6b, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
      for (const x of tb) out.push(x);
    }
    return Uint8Array.from(out);
  }
}

function vlq(value: number): number[] {
  let v = Math.max(0, value);
  const out = [v & 0x7f];
  v = Math.floor(v / 128);
  while (v > 0) {
    out.unshift((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  return out;
}
