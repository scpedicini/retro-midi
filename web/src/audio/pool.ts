// Sound font validation and WAV export run independently of playback.
import type { MapperMode } from '../core/midi';
import type { ROMs } from '../store/roms';
import { Profile } from '../core/profile';
import type { SoundFont } from '../store/soundfont';
import type { FromWorker, ToWorker, WorkerTask } from './worker';
import WorkerCtor from './worker?worker';

type TaskBody = WorkerTask extends infer T ? T extends unknown ? Omit<T, 'id'> : never : never;
type Result = Extract<FromWorker, { type: 'result' }>;

interface Task {
  id: number;
  body: TaskBody;
  /** The sound font the task needs installed (Windows 98 work only; undefined: doesn't matter). */
  font: SoundFont | null | undefined;
  progress?: (done: number) => void;
  done: (m: Result) => void;
}

interface Slot {
  w: Worker;
  task: Task | null;
  fontId: string | null; // the sound font installed in this worker
}

export class WorkerPool {
  private slots: Slot[] = [];
  private queue: Task[] = [];
  private nextId = 1;
  /** The sound font in use; idle workers holding any other one let it go. */
  private currentFont: string | null = null;

  constructor(private wasm: ArrayBuffer, private size = 2) {}

  /** Starts a worker in `slot` (a new one by default). */
  private startWorker(slot: Slot = { w: null as unknown as Worker, task: null, fontId: null }): Slot {
    slot.w = new WorkerCtor();
    slot.task = null;
    slot.fontId = null;
    slot.w.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(slot, e.data);
    // A worker that fails to load or crashes: fail its task and start a fresh one in its place.
    slot.w.onerror = e => {
      e.preventDefault();
      this.retire(slot, e.message || 'A background worker failed');
    };
    slot.w.postMessage({ type: 'init', wasm: this.wasm.slice(0) } satisfies ToWorker);
    return slot;
  }

  private retire(slot: Slot, error: string | null) {
    const task = slot.task;
    slot.w.terminate();
    this.startWorker(slot);
    if (task && error !== null) task.done({ type: 'result', id: task.id, fontId: null, error });
    this.dispatch();
  }

  private onMessage(slot: Slot, m: FromWorker) {
    const task = slot.task;
    if (!task || m.id !== task.id) return;
    if (m.type === 'progress') { task.progress?.(m.done); return; }
    slot.fontId = m.fontId;
    slot.task = null;
    task.done(m);
    this.dispatch();
  }

  private enqueue(t: Omit<Task, 'id'>) {
    // Do not compete with the playback worker for network or CPU at startup.
    if (this.slots.length < this.size && this.slots.every(slot => slot.task)) {
      this.slots.push(this.startWorker());
    }
    this.queue.push({ ...t, id: this.nextId++ });
    this.dispatch();
  }

  /** Says which sound font is current, so workers holding an older one can free it. */
  setCurrentFont(id: string | null) {
    this.currentFont = id;
    this.dispatch();
  }

  private dispatch() {
    for (const slot of this.slots) {
      if (slot.task) continue;
      if (this.queue.length === 0) {
        if (slot.fontId !== null && slot.fontId !== this.currentFont) {
          slot.w.postMessage({ type: 'sf2', bytes: null, fontId: null } satisfies ToWorker);
          slot.fontId = null;
        }
        continue;
      }
      const task = this.queue.shift()!;
      if (task.font !== undefined && slot.fontId !== (task.font?.id ?? null)) {
        slot.w.postMessage({ type: 'sf2', bytes: task.font?.bytes ?? null, fontId: task.font?.id ?? null } satisfies ToWorker);
        slot.fontId = task.font?.id ?? null;
      }
      slot.task = task;
      slot.w.postMessage({ ...task.body, id: task.id } as ToWorker);
    }
  }

  /** Checks that FluidSynth can load a sound font. Resolves with why not, or null. */
  checkFont(bytes: Uint8Array): Promise<string | null> {
    return new Promise(resolve => this.enqueue({
      body: { type: 'checkFont', bytes }, font: undefined,
      done: m => resolve(m.error ?? null),
    }));
  }

  /** Renders a song to WAV bytes. */
  export(file: Uint8Array, profile: Profile, mapper: MapperMode, cheapSpeakers: boolean,
    font: SoundFont | null, progress: (done: number) => void, roms?: ROMs, albumGain?: number | null): Promise<Uint8Array> {
    return new Promise((resolve, reject) => this.enqueue({
      body: { type: 'export', file, profile, mapper, cheapSpeakers, roms, albumGain },
      font: profile === Profile.Win98 ? font : undefined,
      progress,
      done: m => (m.wav ? resolve(m.wav) : reject(new Error(m.error ?? 'Export failed'))),
    }));
  }
}
