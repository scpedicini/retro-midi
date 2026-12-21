// Background work on a pool of workers: song level measurements (LevelScanner in SongLevel.swift),
// FM seek limits and exports. The measurement the listener is waiting for goes first.
import { slices } from '../core/level';
import type { MapperMode, MIDIFile } from '../core/midi';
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
  urgent: () => boolean;
  /** The sound font the task needs installed (Windows 98 work only; undefined: doesn't matter). */
  font: SoundFont | null | undefined;
  progress?: (done: number) => void;
  done: (m: Result) => void;
  /** True once nobody wants the result: the task is dropped, or its worker stopped. */
  cancelled: () => boolean;
}

interface Slot {
  w: Worker;
  task: Task | null;
  fontId: string | null; // the sound font installed in this worker
}

export class LevelJob {
  urgent: boolean;
  cancelled = false;
  private peak = 0;
  private failure: string | null = null;
  private pending: number;

  constructor(urgent: boolean, slices: number, private pool: WorkerPool) {
    this.urgent = urgent;
    this.pending = slices;
  }

  cancel() {
    this.cancelled = true;
    this.pool.dropCancelled();
  }

  /** Returns the song's result once every slice has reported. */
  report(m: Result): { peak: number } | { error: string } | null {
    if (m.error !== undefined) this.failure ??= m.error;
    else this.peak = Math.max(this.peak, m.peak ?? 0);
    this.pending -= 1;
    if (this.pending > 0) return null;
    return this.failure !== null ? { error: this.failure } : { peak: this.peak };
  }
}

export class WorkerPool {
  private slots: Slot[] = [];
  private queue: Task[] = [];
  private nextId = 1;
  /** The sound font in use; idle workers holding any other one let it go. */
  private currentFont: string | null = null;

  constructor(private wasm: ArrayBuffer, size = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1))) {
    for (let i = 0; i < size; i++) this.slots.push(this.startWorker());
  }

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
    this.queue.push({ ...t, id: this.nextId++ });
    this.dispatch();
  }

  /** Forgets queued tasks nobody wants any more, and stops workers still running them (a slice of
   *  a long song can take seconds; the next song shouldn't wait for it). */
  dropCancelled() {
    this.queue = this.queue.filter(t => !t.cancelled());
    for (const slot of this.slots) if (slot.task?.cancelled()) this.retire(slot, null);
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
      const i = Math.max(0, this.queue.findIndex(t => t.urgent()));
      const [task] = this.queue.splice(i, 1);
      if (task.font !== undefined && slot.fontId !== (task.font?.id ?? null)) {
        slot.w.postMessage({ type: 'sf2', bytes: task.font?.bytes ?? null, fontId: task.font?.id ?? null } satisfies ToWorker);
        slot.fontId = task.font?.id ?? null;
      }
      slot.task = task;
      slot.w.postMessage({ ...task.body, id: task.id } as ToWorker);
    }
  }

  /** Measures a song's peak on one hardware/mapper combination. `completion` isn't called if the
   *  job is cancelled. */
  measure(file: Uint8Array, midi: MIDIFile, profile: Profile, mapper: MapperMode, font: SoundFont | null,
    urgent: boolean, completion: (job: LevelJob, result: { peak: number } | { error: string }) => void): LevelJob {
    const parts = slices(midi.duration);
    const job = new LevelJob(urgent, parts.length, this);
    for (const slice of parts) {
      this.enqueue({
        body: { type: 'slice', file, profile, mapper, slice },
        urgent: () => job.urgent,
        font: profile === Profile.Win98 ? font : undefined,
        cancelled: () => job.cancelled,
        done: m => {
          if (job.cancelled) return;
          const total = job.report(m);
          if (total) completion(job, total);
        },
      });
    }
    return job;
  }

  /** The furthest point an FM engine can seek to in `file` under `mapper` (see adlSeekLimit).
   *  Never settles if `signal` aborts first. */
  seekLimit(file: Uint8Array, mapper: MapperMode, signal: AbortSignal): Promise<number | null> {
    signal.addEventListener('abort', () => this.dropCancelled(), { once: true });
    return new Promise(resolve => this.enqueue({
      body: { type: 'probe', file, mapper }, urgent: () => true, font: undefined,
      cancelled: () => signal.aborted,
      done: m => resolve(m.seekLimit ?? null),
    }));
  }

  /** Checks that FluidSynth can load a sound font. Resolves with why not, or null. */
  checkFont(bytes: Uint8Array): Promise<string | null> {
    return new Promise(resolve => this.enqueue({
      body: { type: 'checkFont', bytes }, urgent: () => true, font: undefined, cancelled: () => false,
      done: m => resolve(m.error ?? null),
    }));
  }

  /** Renders a song to WAV bytes. */
  export(file: Uint8Array, profile: Profile, mapper: MapperMode, cheapSpeakers: boolean, peak: number | null,
    font: SoundFont | null, progress: (done: number) => void, roms?: ROMs): Promise<Uint8Array> {
    return new Promise((resolve, reject) => this.enqueue({
      body: { type: 'export', file, profile, mapper, cheapSpeakers, peak, roms },
      urgent: () => true,
      font: profile === Profile.Win98 ? font : undefined,
      progress,
      cancelled: () => false,
      done: m => (m.wav ? resolve(m.wav) : reject(new Error(m.error ?? 'Export failed'))),
    }));
  }
}
