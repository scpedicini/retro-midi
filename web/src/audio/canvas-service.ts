import type { MapperMode } from '../core/midi';
import type { ROMs } from '../store/roms';

// Only one worker feeds the worklet. A replacement boots independently of it.
export class CanvasService {
  private live?: Worker;
  private spare?: Worker;
  private preparing?: Promise<void>;
  private pending?: MessagePort;
  constructor(readonly roms: ROMs) {}

  warm(): Promise<void> {
    if (this.spare) return Promise.resolve();
    return this.preparing ??= new Promise<void>((resolve, reject) => {
      const worker = new Worker(new URL('./canvas-worker.ts', import.meta.url), { type: 'module' });
      const fail = (reason: string) => {
        worker.terminate();
        reject(Error(reason));
      };
      worker.onerror = e => fail(e.message);
      worker.onmessage = ({ data }) => {
        if (data.type === 'error') return fail(data.message);
        this.spare = worker;
        resolve();
      };
      worker.postMessage({ type: 'boot', roms: this.roms });
    }).finally(() => { this.preparing = undefined; });
  }

  // Each generation has a private channel. Nothing is dispatched until Play.
  connect(file: Uint8Array, mapper: MapperMode, position: number, gain: number | null): MessagePort {
    this.pending?.close();
    const { port1, port2 } = new MessageChannel();
    this.pending = port1;
    port1.onmessage = ({ data: credits }) => {
      if (this.pending !== port1) return port1.close();
      this.pending = undefined;
      if (this.spare) {
        this.live?.terminate();
        this.live = this.spare;
        this.spare = undefined;
      }
      this.live!.postMessage({ type: 'start', file, mapper, position, gain, credits, port: port1 }, [port1]);
      void this.warm().catch(() => { /* Rapid restarts reuse the live device. */ });
    };
    return port2;
  }
}
