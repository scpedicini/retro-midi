import { CanvasEngine, Device } from '../core/canvas';
import { MIDIFile, type MapperMode } from '../core/midi';
import { Profile } from '../core/profile';
import { PlaybackBlocks } from './playback-blocks';
import type { ROMs } from '../store/roms';

type Command = { type: 'boot'; roms: ROMs } |
  { type: 'start'; file: Uint8Array; mapper: MapperMode; position: number; gain: number | null; credits: number; port: MessagePort };

const yieldChannel = new MessageChannel();
let device: Device;
let current: MessagePort | null = null;
self.onmessage = async ({ data }: MessageEvent<Command>) => {
  if (data.type === 'boot') {
    try {
      device = await Device.boot(data.roms);
      self.postMessage({ type: 'ready' });
    } catch (error) {
      self.postMessage({ type: 'error', message: String(error) });
    }
    return;
  }
  const { file, mapper, position, gain } = data;
  current?.close();
  const port = current = data.port;
  let engine: CanvasEngine | undefined;
  let blocks: PlaybackBlocks | undefined;
  let credits = data.credits;
  let pumping = true;
  let ended = false;
  yieldChannel.port1.onmessage = pump;

  function pump() {
    if (port !== current || ended || credits <= 0) {
      return;
    }
    try {
      engine ??= new CanvasEngine(device, new MIDIFile(file), mapper, position);
      // Yield between blocks so a new seek can supersede a long chase.
      if (engine.prepare(8)) {
        blocks ??= new PlaybackBlocks(engine, Profile.SoundCanvas, gain);
        const block = blocks.next();
        ended = block.ended;
        port.postMessage({ pcm: block.pcm, ended }, [block.pcm.buffer]);
        credits--;
      }
      pumping = credits > 0 && !ended;
      if (pumping) yieldChannel.port2.postMessage(0);
    } catch (error) {
      ended = true;
      port.postMessage({ error: String(error) });
    }
  }
  pump();
  port.onmessage = e => {
    credits += e.data;
    if (!pumping && !ended) {
      pumping = true;
      pump();
    }
  };
};
