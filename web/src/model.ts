// App state: the loaded file, the chosen hardware, and transport. Port of PlayerModel in
// Player.swift; the comments there explain the level-measuring choreography.
import { CanvasService } from './audio/canvas-service';
import { loadROMs, saveROMs, verifyROMs, type ROMs } from './store/roms';
import { AudioOut } from './audio/out';
import { type LevelJob, WorkerPool } from './audio/pool';
import { songGain } from './core/level';
import { MapperMode, MIDIFile } from './core/midi';
import { maxGain, Profile, PROFILES, shortName } from './core/profile';
import { levelStore, settings } from './store/settings';
import { FontDownload, saveSoundFont, SOUND_FONT_SOURCES, type SoundFont, sha256Hex } from './store/soundfont';
import type { Preset } from './samples';

export type State = 'empty' | 'stopped' | 'playing' | 'paused';

type LevelKey = string; // `${profile}|${mapper}`
const levelKey = (p: Profile, m: MapperMode): LevelKey => `${p}|${m}`;
const keyProfile = (k: LevelKey) => Number(k.split('|')[0]) as Profile;

const SCANNING_TEXT = "Checking the song's level...";
const LOWERED_TEXT = 'Volume lowered';
const LOADING_FONT_TEXT = 'Loading GM.SF2...';
const NEEDS_FONT_TEXT = 'Windows 98 mode needs GM.SF2: use File > Locate GM.SF2...';

export class PlayerModel {
  state: State = 'empty';
  midi: MIDIFile | null = null;
  fileName: string | null = null; // as shown: upper case, like Windows 3.1
  private baseName = 'song';
  profile: Profile;
  mapper: MapperMode;
  cheapSpeakers: boolean;
  soundFont: SoundFont | null = null;
  private flashText: string | null = null;
  private flashUntil = 0;
  private fileDigest: string | null = null;
  private pausedAt = 0;
  private loadSeq = 0; // the latest rebuild; an older load's failure is ignored
  private openSeq = 0; // the latest file opened; an older one still being read is dropped
  private fontChain: Promise<unknown> = Promise.resolve();
  /** The download of GM.SF2 while it runs (how far it has got). */
  fontDownload: FontDownload | null = null;
  private fontFetch: Promise<string | null> | null = null;
  /** FM seek limits for the loaded file, by mapper (worked out in a worker; see adlSeekLimit). */
  private seekLimits = new Map<MapperMode, Promise<number | null>>();
  private knownSeekLimits = new Map<MapperMode, number | null>();
  private probes = new AbortController(); // aborted when another file is opened

  private peaks = new Map<LevelKey, number>(); // measured for the loaded file
  private scans = new Map<LevelKey, LevelJob>(); // measurements still running
  private unmeasurable = new Set<LevelKey>(); // failed in the background; retried when wanted
  private announced: LevelKey | null = null; // the turned-down notice was shown for this
  /** Levels are remembered between visits; tests turn this off to exercise measuring. */
  remembersLevels = true;

  constructor(readonly out: AudioOut, readonly pool: WorkerPool) {
    this.profile = clampEnum(settings.int('profile', Profile.Win31), 3) as Profile;
    this.mapper = clampEnum(settings.int('mapper', MapperMode.Auto), 3) as MapperMode;
    this.cheapSpeakers = settings.bool('cheapSpeakers');
    out.setCheapSpeakers(this.cheapSpeakers);
    out.onStreamError = message => this.failed(this.position, message);
  }

  private preparing?: Promise<void>;
  private previous = Profile.Win31;
  onROMError?: (message: string) => void;

  private booting?: Promise<void>;
  private hardwareChange = 0;

  private async startCanvas(roms: ROMs) {
    if (this.out.canvas) return;
    if (this.booting) return this.booting;
    const service = new CanvasService(roms);
    this.booting = service.warm().then(() => { this.out.canvas = service; })
      .finally(() => { this.booting = undefined; });
    return this.booting;
  }

  async adoptROMs(files: Uint8Array[]) {
    const selection = this.hardwareChange;
    const roms = await verifyROMs(files);
    await this.startCanvas(roms);
    const stored = await saveROMs(roms);
    if (selection !== this.hardwareChange) return;
    if (this.profile !== Profile.SoundCanvas) this.setProfile(Profile.SoundCanvas);
    else this.reloadKeepingPosition();
    this.flash(stored ? 'Sound Canvas ROMs verified' : 'Using Sound Canvas ROMs for this visit');
  }

  warmCanvas() {
    if (this.out.canvas || this.preparing) return;
    this.flash('Starting the Sound Canvas...', 600);
    this.preparing = loadROMs((received, total) => {
      if (this.profile === Profile.SoundCanvas && !this.out.canvas) {
        this.flash('Loading Sound Canvas ROMs... ' + (total ? percent(received, total) + '%' : ''), 600);
      }
    }).then(roms => {
      if (this.out.canvas) return;
      return this.startCanvas(roms).then(() => {
        if (this.profile !== Profile.SoundCanvas) return;
        this.clearFlash();
        this.reloadKeepingPosition();
      });
    }).catch(error => {
      if (this.profile !== Profile.SoundCanvas || this.out.canvas) return;
      this.profile = this.previous;
      settings.set('profile', this.profile);
      if (!this.out.hasRenderer) this.reloadKeepingPosition();
      const message = error instanceof Error ? error.message : String(error);
      this.flash(message, 8);
      this.onROMError?.(message);
    }).finally(() => { this.preparing = undefined; });
  }

  get duration(): number {
    if (!this.midi) return 0;
    return this.out.duration ?? this.midi.duration;
  }

  get position(): number {
    if (!this.midi) return 0;
    return this.out.position ?? this.pausedAt;
  }

  get resolvedMapper(): MapperMode | null { return this.midi?.resolve(this.mapper, this.profile) ?? null; }

  get statusText(): string | null {
    if (Date.now() >= this.flashUntil) return null;
    const d = this.fontDownload;
    if (this.flashText === LOADING_FONT_TEXT && d?.total) return `${LOADING_FONT_TEXT} ${percent(d.received, d.total)}%`;
    return this.flashText;
  }

  /** Whether this build knows where to fetch GM.SF2 (else Windows 98 mode asks for it). */
  get canFetchFont(): boolean { return SOUND_FONT_SOURCES.length > 0; }

  flash(text: string, seconds = 4) {
    this.flashText = text;
    this.flashUntil = Date.now() + seconds * 1000;
  }

  private clearFlash() { this.flashUntil = 0; }

  // Loading

  /** A newer file is on its way: drop any open still in progress. */
  supersedeOpen() { this.openSeq++; }

  /** Opens a song and plays it. `preset`: settings it's meant to be heard with (a sample's), taken
   *  on as it replaces the current song, so that one isn't reloaded with them first. */
  async open(name: string, bytes: Uint8Array, preset: Preset = {}) {
    const seq = ++this.openSeq;
    let m: MIDIFile;
    try {
      m = new MIDIFile(bytes);
    } catch (e) {
      this.flash(`Can't open ${name}: ${e instanceof Error ? e.message : e}`);
      return;
    }
    const digest = await sha256Hex(bytes, 24);
    if (seq !== this.openSeq) return; // another file was opened meanwhile
    if (preset.profile !== undefined) { this.hardwareChange++; this.profile = preset.profile; settings.set('profile', preset.profile); }
    if (preset.mapper !== undefined) { this.mapper = preset.mapper; settings.set('mapper', preset.mapper); }
    if (preset.speakers !== undefined) this.setCheapSpeakers(preset.speakers);
    this.midi = m;
    this.fileName = name.toUpperCase();
    this.baseName = name.replace(/\.[^.]*$/, '') || 'song';
    this.fileDigest = digest;
    this.announced = null;
    this.forgetLevels(() => true);
    this.seekLimits.clear();
    this.knownSeekLimits.clear();
    this.probes.abort();
    this.probes = new AbortController();
    if (this.profile !== Profile.SoundCanvas) {
      const modes = [m.resolve(this.mapper, Profile.Win31), m.resolve(this.mapper, Profile.Win95)];
      for (const mapper of new Set(modes)) this.findSeekLimit(m, mapper);
    }
    this.rebuild(0, 'playing');
  }

  private findSeekLimit(m: MIDIFile, mapper: MapperMode): Promise<number | null> {
    let probe = this.seekLimits.get(mapper);
    if (!probe) {
      probe = this.pool.seekLimit(m.smf, mapper, this.probes.signal);
      this.seekLimits.set(mapper, probe);
      probe.then(limit => {
        if (this.midi !== m) return;
        this.knownSeekLimits.set(mapper, limit);
        if (limit !== null) this.out.provideSeekLimit(m.smf, mapper, limit);
      });
    }
    return probe;
  }

  /** Sets what the window shows without saving it as the visitor's settings (for UI snapshots). */
  previewSettings(profile: Profile, mapper: MapperMode, cheapSpeakers: boolean) {
    this.profile = profile;
    this.mapper = mapper;
    this.cheapSpeakers = cheapSpeakers;
  }

  /** Parses a file without touching audio (for UI snapshots). */
  loadForPreview(name: string, bytes: Uint8Array) {
    this.midi = new MIDIFile(bytes);
    this.fileName = name.toUpperCase();
    this.state = 'stopped';
  }

  private currentKey(m: MIDIFile): LevelKey { return levelKey(this.profile, m.resolve(this.mapper, this.profile)); }

  /** Where this song's level is kept between visits. Windows 98 levels also depend on the sound font. */
  private storeID(key: LevelKey): string | null {
    if (!this.remembersLevels || !this.fileDigest) return null;
    const id = `${this.fileDigest}|${key}`;
    if (keyProfile(key) === Profile.Win31) return id + '|opl2-v3';
    if (keyProfile(key) !== Profile.Win98) return id;
    return this.soundFont ? `${id}|${this.soundFont.id}` : null;
  }

  private knownPeak(key: LevelKey): number | null {
    const known = this.peaks.get(key);
    if (known !== undefined) return known;
    const id = this.storeID(key);
    const stored = id ? levelStore.peak(id) : null;
    if (stored === null) return null;
    this.peaks.set(key, stored);
    return stored;
  }

  /** Builds the renderer for the current settings (see PlayerModel.rebuild in Player.swift). */
  private rebuild(pos: number, next: State, keepingAudio = false) {
    const m = this.midi;
    if (!m) return;
    const seq = ++this.loadSeq;
    if (this.profile === Profile.SoundCanvas) {
      if (m.format === 2) return this.failed(pos, "Sound Canvas can't play format-2 MIDI files");
      if (!this.out.canvas) {
        if (!keepingAudio || !this.out.hasRenderer) {
          this.out.clear();
          this.pausedAt = pos;
          this.state = next;
        }
        this.warmCanvas();
        return;
      }
    }
    if (this.profile === Profile.Win98 && !this.soundFont) {
      if (this.fontDownload) {
        // It's on its way: wait for it as for a level (useSoundFont reloads when it's here).
        if (!(keepingAudio && this.out.hasRenderer)) {
          this.out.clear();
          this.pausedAt = pos;
          this.state = next;
        }
        this.flash(LOADING_FONT_TEXT, 600);
      } else {
        // Nothing to measure or play without the sound font.
        this.failed(pos, NEEDS_FONT_TEXT);
      }
      this.measureOtherHardware(m);
      return;
    }
    const key = this.currentKey(m);
    const peak = this.profile === Profile.SoundCanvas ? 0 : this.knownPeak(key);
    if (peak === null) {
      if (!(keepingAudio && this.out.hasRenderer)) {
        this.out.clear();
        this.pausedAt = pos;
        this.state = next;
      }
      this.measureLevel(m, key, true);
      this.flash(SCANNING_TEXT, 600); // (replacing LOADING_FONT_TEXT, if the font just came)
      this.measureOtherHardware(m);
      return;
    }
    const gain = this.profile === Profile.SoundCanvas ? maxGain(this.profile) : songGain(this.profile, peak);
    const mapper = m.resolve(this.mapper, this.profile);
    if (this.profile < Profile.Win98 && !this.knownSeekLimits.has(mapper)) {
      const probe = this.findSeekLimit(m, mapper);
      if (pos > 0.05) {
        // Starting mid-song seeks at once, and without the limit the audio thread would work it
        // out itself. Wait for the worker instead; whatever is playing carries on meanwhile.
        probe.then(() => {
          if (seq !== this.loadSeq || this.midi !== m) return;
          if (keepingAudio) this.reloadKeepingPosition();
          else this.rebuild(pos, next);
        });
        return;
      }
    }
    this.out.start();
    this.out.setCheapSpeakers(this.cheapSpeakers);
    this.out.load(m.smf, this.profile, mapper, gain, pos, next === 'playing', m.duration,
      this.knownSeekLimits.get(mapper) ?? null)
      .then(error => {
        if (error !== null && seq === this.loadSeq && this.midi === m) this.failed(this.position, error);
      });
    this.pausedAt = pos;
    this.state = next;
    if (this.flashText === SCANNING_TEXT || this.flashText === LOADING_FONT_TEXT) this.clearFlash();
    if (this.announced !== key) {
      this.announced = key;
      const mg = maxGain(this.profile);
      if (gain < Math.fround(mg)) {
        this.flash(`${LOWERED_TEXT} ${(20 * Math.log10(mg / gain)).toFixed(0)} dB: this song would clip`);
      } else if (this.flashText?.startsWith(LOWERED_TEXT)) {
        this.clearFlash(); // that notice was about the previous hardware
      }
    }
    this.measureOtherHardware(m);
  }

  private failed(pos: number, message: string) {
    this.out.clear();
    this.pausedAt = pos;
    this.state = 'stopped';
    this.flash(message, 8);
  }

  // Song level

  private measureLevel(m: MIDIFile, key: LevelKey, urgent: boolean) {
    if (urgent) {
      for (const [other, job] of this.scans) if (other !== key && job.urgent) job.urgent = false;
    }
    const running = this.scans.get(key);
    if (running) {
      if (urgent && !running.urgent) running.urgent = true;
      return;
    }
    const [p, mapper] = key.split('|').map(Number) as [Profile, MapperMode];
    this.scans.set(key, this.pool.measure(m.smf, m, p, mapper, this.soundFont, urgent,
      (job, result) => this.levelMeasured(result, key, job)));
  }

  private measureOtherHardware(m: MIDIFile) {
    for (const p of PROFILES) {
      if (p === Profile.SoundCanvas || p === this.profile || (p === Profile.Win98 && !this.soundFont)) continue;
      const key = levelKey(p, m.resolve(this.mapper, p));
      if (this.knownPeak(key) === null && !this.unmeasurable.has(key)) this.measureLevel(m, key, false);
    }
  }

  private levelMeasured(result: { peak: number } | { error: string }, key: LevelKey, job: LevelJob) {
    const m = this.midi;
    if (this.scans.get(key) !== job || !m) return; // the file changed meanwhile
    this.scans.delete(key);
    const wanted = key === this.currentKey(m);
    if (wanted && this.flashText === SCANNING_TEXT) this.clearFlash();
    if ('peak' in result) {
      this.peaks.set(key, result.peak);
      this.unmeasurable.delete(key);
      const id = this.storeID(key);
      if (id) levelStore.save(result.peak, id);
      if (wanted) this.reloadKeepingPosition();
    } else {
      if (!wanted) { this.unmeasurable.add(key); return; }
      this.failed(this.position, result.error);
    }
  }

  /** Drops measured levels (and stops running measurements) for the matching hardware. */
  private forgetLevels(match: (p: Profile) => boolean) {
    for (const [key, job] of [...this.scans]) {
      if (match(keyProfile(key))) { job.cancel(); this.scans.delete(key); }
    }
    for (const key of [...this.peaks.keys()]) if (match(keyProfile(key))) this.peaks.delete(key);
    for (const key of [...this.unmeasurable]) if (match(keyProfile(key))) this.unmeasurable.delete(key);
    const waiting = this.midi ? this.scans.has(this.currentKey(this.midi)) : false;
    if (!waiting && this.flashText === SCANNING_TEXT) this.clearFlash();
  }

  // Transport

  play() {
    if (!this.midi) return;
    if (this.out.hasRenderer) {
      this.out.start();
      this.out.setPlaying(true);
      this.state = 'playing';
    } else {
      this.rebuild(this.pausedAt, 'playing');
    }
  }

  pause() {
    if (this.state !== 'playing') return;
    this.pausedAt = this.position;
    this.out.setPlaying(false);
    this.state = 'paused';
  }

  togglePlay() { this.state === 'playing' ? this.pause() : this.play(); }

  stop() {
    if (!this.midi) return;
    this.rebuild(0, 'stopped');
  }

  seek(seconds: number) {
    if (!this.midi) return;
    const s = Math.min(Math.max(0, seconds), this.duration);
    this.pausedAt = s;
    this.out.seek(s, this.state === 'playing');
    if (this.state === 'stopped') this.state = 'paused';
  }

  setProfile(p: Profile) {
    if (p === this.profile) return;
    this.hardwareChange++;
    if (p === Profile.SoundCanvas) {
      this.previous = this.profile;
      this.warmCanvas();
    } else if (this.preparing) this.clearFlash();
    this.profile = p;
    settings.set('profile', p);
    this.reloadKeepingPosition();
  }

  setMapper(m: MapperMode) {
    if (m === this.mapper) return;
    this.mapper = m;
    settings.set('mapper', m);
    this.reloadKeepingPosition();
  }

  setCheapSpeakers(on: boolean) {
    this.cheapSpeakers = on;
    settings.set('cheapSpeakers', on);
    this.out.setCheapSpeakers(on);
  }

  /** Uses `font` for Windows 98 from now on (null: none yet). */
  useSoundFont(font: SoundFont | null) {
    this.soundFont = font;
    this.out.setSoundFont(font?.bytes ?? null);
    this.pool.setCurrentFont(font?.id ?? null);
    this.forgetLevels(p => p === Profile.Win98);
    if (this.profile === Profile.Win98) this.reloadKeepingPosition();
  }

  /** Remembers a sound font the visitor picked or dropped and switches to it. One at a time, so
   *  the last one chosen wins, in storage too. `fetched`: the one fetched by itself, which never
   *  replaces one already in use, and is announced only in Windows 98 mode. */
  adoptSoundFont(name: string, bytes: Uint8Array, fetched = false): Promise<{ stored: boolean }> {
    const run = this.fontChain.then(async () => {
      if (fetched && this.soundFont) return { stored: true };
      if (!isSoundFont(bytes)) throw new Error("it isn't a SoundFont (.SF2) or DLS file");
      const problem = await this.pool.checkFont(bytes); // before it can replace a working one
      if (problem) throw new Error(problem);
      if (fetched && this.soundFont) return { stored: true }; // one was dropped meanwhile
      const { font, stored } = await saveSoundFont(bytes, name, fetched);
      this.useSoundFont(font);
      if (!fetched || this.profile === Profile.Win98) {
        this.flash(stored ? `Using ${font.name}` : `Using ${font.name} for this visit: the browser wouldn't store it`, stored ? 4 : 8);
      }
      return { stored };
    });
    this.fontChain = run.catch(() => {});
    return run;
  }

  /** Downloads GM.SF2 from its sources and uses it, unless a sound font is already in use.
   *  Resolves to null once one is in use, or to why it couldn't be had. One download at a time
   *  (later calls share it); after a failure, the next call tries again. */
  fetchSoundFont(): Promise<string | null> {
    if (this.soundFont) return Promise.resolve(null);
    if (!this.canFetchFont) return Promise.resolve('there is nowhere to get it from');
    if (this.fontFetch) return this.fontFetch;
    const download = new FontDownload();
    this.fontDownload = download;
    const run = (async (): Promise<string | null> => {
      let problem: string | null = null;
      try {
        const bytes = await download.bytes;
        await this.adoptSoundFont('gm.sf2', bytes, true);
      } catch (e) {
        problem = e instanceof Error ? e.message : String(e);
      }
      await this.fontChain; // a dropped font still being checked may yet arrive
      this.fontDownload = null;
      this.fontFetch = null;
      if (problem && !this.soundFont && this.profile === Profile.Win98 && this.midi) {
        this.failed(this.position, `Couldn't load GM.SF2: ${problem}. Use File > Locate GM.SF2...`);
      }
      return this.soundFont ? null : problem ?? 'it was refused';
    })();
    this.fontFetch = run;
    return run;
  }

  private reloadKeepingPosition() {
    if (!this.midi) return;
    const pos = this.position;
    const next: State = this.state === 'playing' ? 'playing' : pos > 0.05 ? 'paused' : 'stopped';
    this.rebuild(pos, next, true);
  }

  /** Called ~30 times a second from the UI timer. */
  tick() {
    if (this.out.takeFinished()) this.stop();
  }

  // Export

  /** The file name Export WAV suggests. */
  get exportName(): string {
    return `${this.baseName} (${shortName(this.profile)}${this.cheapSpeakers ? ' speakers' : ''}).wav`;
  }

  async export(progress: (done: number) => void): Promise<Uint8Array> {
    const m = this.midi;
    if (!m) throw new Error('No file loaded');
    if (this.profile === Profile.Win98 && !this.soundFont) {
      throw new Error(this.fontDownload ? 'GM.SF2 is still loading' : NEEDS_FONT_TEXT);
    }
    if (this.profile === Profile.SoundCanvas && !this.out.canvas) throw Error('Sound Canvas is starting');
    return this.pool.export(m.smf, this.profile, m.resolve(this.mapper, this.profile), this.cheapSpeakers,
      this.knownPeak(this.currentKey(m)), this.soundFont, progress,
      this.profile === Profile.SoundCanvas ? this.out.canvas?.roms : undefined);
  }
}

/** A whole RIFF file of type sfbk (SoundFont 2 or 3) or DLS: the RIFF size must cover the file,
 *  so a truncated download is refused before it replaces a working sound font. */
function isSoundFont(b: Uint8Array): boolean {
  const tag = (at: number) => String.fromCharCode(...b.subarray(at, at + 4));
  if (b.length < 12 || tag(0) !== 'RIFF' || !['sfbk', 'DLS '].includes(tag(8))) return false;
  const size = new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(4, true);
  return size + 8 <= b.length && size + 8 >= b.length - 1; // RIFF pads to an even length
}

function percent(received: number, total: number): number {
  return Math.min(100, Math.floor((received * 100) / total));
}

function clampEnum(v: number, max: number): number {
  return v >= 0 && v <= max ? v : 0;
}
