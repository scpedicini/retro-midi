import create from '../../engines/dist/sc55.mjs';
import wasm from '../../engines/dist/sc55.wasm?url';
import type { ROMs } from '../store/roms';
import type { SynthEngine } from './engines';
import { type MapperMode, type MIDIFile, route } from './midi';

const RATE = 44100;
const BLOCK = 441;
const reset = [240, 65, 16, 66, 18, 64, 0, 127, 0, 65, 247];
type Event = { frame: number; bytes: number[] };

function resets(bytes: number[]) {
  const b = bytes[0] === 247 ? bytes.slice(1) : bytes;
  return (b.length === reset.length && reset.every((v, i) => b[i] === v)) ||
    (b.length === 6 && b[0] === 240 && b[1] === 126 && b[3] === 9 && b[4] === 1 && b[5] === 247);
}

// Keep the same ordering, tempo walk and wire format as CanvasScore.swift.
export function score(midi: MIDIFile, mapper: MapperMode) {
  if (midi.format === 2) throw Error("Sound Canvas can't play format-2 MIDI files");
  const merged: { tick: number; bytes: number[] }[] = [];
  for (const track of midi.tracks) {
    let packet: number[] = [];
    for (const { tick, bytes } of track) {
      const status = bytes[0];
      if (status === 255) continue;
      if (status === 240 || status === 247) {
        let i = 1;
        while (bytes[i++] & 128) { /* skip SMF length */ }
        if (status === 240) packet = [240];
        if (!packet.length) merged.push({ tick, bytes: [247, ...bytes.subarray(i)] });
        else {
          for (; i < bytes.length; i++) packet.push(bytes[i]);
          if (packet.at(-1) === 247) {
            merged.push({ tick, bytes: packet });
            packet = [];
          }
        }
      } else {
        const channel = route(mapper, status & 15);
        if (channel !== null) merged.push({ tick, bytes: [(status & 240) | channel, ...bytes.subarray(1)] });
      }
    }
  }
  let seconds = 0, tick = 0, us = 500000, index = 0;
  function frame(target: number) {
    const step = midi.smpteSecondsPerTick;
    if (step !== null) return Math.round(target * step * RATE);
    while (index < midi.tempos.length && midi.tempos[index].tick < target) {
      const change = midi.tempos[index++];
      seconds += (change.tick - tick) * us / 1e6 / midi.ticksPerQuarter;
      tick = change.tick;
      us = change.usPerQuarter;
    }
    return Math.round((seconds + (target - tick) * us / 1e6 / midi.ticksPerQuarter) * RATE);
  }
  // The emulated MIDI port serializes even simultaneous messages. Repeated
  // mixer snapshots can otherwise hold up a downbeat by tens of milliseconds.
  // Compare only absolute controls, in wire order after channel mapping.
  const controls = Array.from({ length: 16 }, () => new Map<number, number>());
  const events: Event[] = [];
  merged.sort((a, b) => a.tick - b.tick);
  for (const { tick, bytes } of merged) {
    const [status, cc, value] = bytes;
    const channel = controls[status & 15];
    const kind = status & 240;
    if (kind === 240) {
      // SysEx and escaped streams can change any part.
      for (const state of controls) state.clear();
    } else if (kind === 192) {
      channel.clear();
    } else if (kind === 176) {
      if ([1, 7, 10, 11, 74, 91, 93].includes(cc) && !(cc === 10 && value === 0)) {
        if (channel.get(cc) === value) continue;
        channel.set(cc, value);
      } else {
        // Keep bank, parameter, fine-control and reset transactions intact.
        channel.clear();
      }
    }
    events.push({ frame: frame(tick), bytes });
  }
  return { events, end: frame(midi.lastTick) };
}

function chase(events: Event[], index: number) {
  const seen = new Set<number>(), kept: number[][] = [];
  for (let i = index - 1; i >= 0; i--) {
    const b = events[i].bytes, kind = b[0] & 240;
    if (kind < 176 || (b[0] === 247 && b.length === 4 && b[1] >= 128 && b[1] <= 159)) continue;
    if (kind === 208 || kind === 224 || (kind === 176 && [1,7,10,11,64,91,93].includes(b[1]))) {
      const key = kind === 176 ? b[0] * 256 + b[1] : b[0];
      if (seen.has(key)) continue;
      seen.add(key);
    } else seen.clear();
    kept.push(b);
    if (resets(b)) break;
  }
  return kept.reverse();
}

type Module = Awaited<ReturnType<typeof create>>;
export class Device {
  private readonly context: number;
  private readonly buffer: number;
  private readonly filter: number;
  backlog = 0;
  used = false;

  static async boot(roms: ROMs, binary?: ArrayBuffer) {
    if (!binary) {
      const response = await fetch(wasm);
      if (!response.ok) throw Error('Cannot load the Sound Canvas engine');
      binary = await response.arrayBuffer();
    }
    const E = await create({ wasmBinary: binary, printErr() {} });
    E.FS.mkdir('/rom');
    for (const [name, data] of Object.entries(roms)) E.FS.writeFile('/rom/' + name, data);
    const path = E.stringToNewUTF8('/rom');
    const error = E._emu88_set_rom_path(path);
    E._free(path);
    if (error) throw Error('Invalid Sound Canvas ROM path');
    return new Device(E);
  }

  private constructor(private E: Module) {
    const context = this.context = E._emu88_create_context();
    if (!context) throw Error('Cannot allocate Sound Canvas');
    E._emu88_set_stereo_output_samplerate(context, RATE);
    if (E._emu88_select_device(context, 5) || E._emu88_open_synth(context)) {
      E._emu88_free_context(context);
      throw Error('Sound Canvas failed to boot');
    }
    this.buffer = E._malloc(BLOCK * 8);
    this.filter = E._malloc(16);
    E.HEAPU8.fill(0, this.filter, this.filter + 16);
    E._emu88_render_float(context, this.buffer, BLOCK);
  }

  send(b: number[]) {
    const E = this.E;
    if (b[0] === 240 || b[0] === 247) {
      const p = E._malloc(b.length);
      E.HEAPU8.set(b, p);
      if (b[0] === 240) E._emu88_play_sysex(this.context, p, b.length);
      else E._emu88_parse_stream(this.context, p + 1, b.length - 1);
      E._free(p);
    } else E._emu88_play_msg(this.context, b[0] | b[1] << 8 | b[2] << 16);
    this.backlog += Math.ceil(b.length * RATE / 3125) + (resets(b) ? 2205 : 0);
  }

  generate(n: number) {
    this.E._emu88_render_float(this.context, this.buffer, n);
    this.E._rm_dc_filter(this.filter, this.buffer, n);
    this.backlog = Math.max(0, this.backlog - n);
    return this.E.HEAPF32.subarray(this.buffer / 4, this.buffer / 4 + 2 * n);
  }

  close() {
    this.E._emu88_free_context(this.context);
    this.E._free(this.filter);
    this.E._free(this.buffer);
  }
}

/** One session. Device ownership stays with the worker across restarts. */
export class CanvasEngine implements SynthEngine {
  private frame = 0;
  private next = 0;
  private quiet = 0;
  private tail = 0;
  private cursor = 0;
  private chunk: Float32Array = new Float32Array();
  private l = new Float32Array(4096);
  private r = new Float32Array(4096);
  private readonly song: ReturnType<typeof score>;
  private preroll = 0;

  constructor(private device: Device, midi: MIDIFile, mapper: MapperMode, start = 0) {
    this.song = score(midi, mapper);
    this.seek(start);
  }

  get duration() { return this.song.end / RATE; }
  get position() { return Math.min(this.duration, this.frame / RATE); }
  left() { return this.l; }
  right() { return this.r; }
  free() { this.device.close(); }

  seek(seconds: number) {
    this.frame = Math.round(Math.max(0, Math.min(seconds, this.duration)) * RATE);
    this.next = 0;
    this.tail = this.quiet = this.cursor = 0;
    this.chunk = new Float32Array();
    const d = this.device;
    if (d.used) {
      for (let ch = 0; ch < 16; ch++) d.send([176 | ch, 120, 0]);
      d.send(reset);
    }
    const events = this.song.events;
    while (this.next < events.length && events[this.next].frame < this.frame) this.next++;
    const state = chase(events, this.next);
    for (const message of state) d.send(message);
    this.preroll = d.used || state.length ? d.backlog + (d.used ? RATE : 2205) : 0;
    d.used = true;
  }

  prepare(limit = Infinity) {
    while (this.preroll && limit-- > 0) {
      const n = Math.min(BLOCK, this.preroll);
      this.device.generate(n);
      this.preroll -= n;
    }
    return this.preroll === 0;
  }

  private fill() {
    if (this.tail >= 400 || this.quiet >= 50) return false;
    const { events, end } = this.song, d = this.device;
    while (events[this.next]?.frame === this.frame) d.send(events[this.next++].bytes);
    if (this.frame < end) {
      this.chunk = d.generate(Math.min(BLOCK, (events[this.next]?.frame ?? end) - this.frame));
    } else {
      if (!this.tail) for (let ch = 0; ch < 16; ch++) {
        d.send([176 | ch, 64, 0]);
        d.send([176 | ch, 123, 0]);
      }
      this.chunk = d.generate(BLOCK);
      let energy = 0;
      for (const v of this.chunk) energy = Math.fround(energy + Math.fround(v * v));
      this.quiet = !d.backlog && energy < BLOCK * 2e-8 ? this.quiet + 1 : 0;
      this.tail++;
    }
    this.cursor = 0;
    return true;
  }

  render(frames: number) {
    this.prepare();
    let i = 0;
    while (i < frames) {
      if (this.cursor === this.chunk.length && !this.fill()) break;
      this.l[i] = this.chunk[this.cursor++];
      this.r[i++] = this.chunk[this.cursor++];
      this.frame++;
    }
    return i;
  }
}
