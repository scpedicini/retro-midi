// The page: a Windows 3.1 desktop holding the RetroMIDI window. Everything is drawn into one
// canvas the size of the viewport in device pixels, with each bitmap scaled by a whole number of
// device pixels at a whole-pixel position, so nothing is ever blurred, at any devicePixelRatio.
// This file turns browser events into the view's pixel events and does what a web page does
// instead of the Mac's panels (file pickers, downloads).
import { Profile } from '../core/profile';
import type { PlayerModel } from '../model';
import { DEFAULT_TITLE, type Doc, type Sample, type SampleFolder, SAMPLES } from '../samples';
import { settings } from '../store/settings';
import { DOWNLOAD_PAGE, keepStorage } from '../store/soundfont';
import { Pal, PixelCanvas } from './canvas';
import { AboutDialog, type Dialog, FileInfoDialog, MessageBox, ProgressDialog } from './dialogs';
import { dragIcon, drawFolderIcon, type FolderAction, FolderWindow, ICON_H, ICON_W } from './folder';
import { type NotepadAction, notepadIcon, NotepadWindow } from './notepad';
import { H, type Host, type Key, type MenuEntry, MIDI_EXTENSIONS, PixelView, W } from './view';
import { appIcon, fit } from './widgets';

const SOUND_FONT_EXTENSIONS = ['sf2', 'dls']; // FluidSynth is built without SF3's decoder
const CLICK_HINT = 'Click anywhere to start the sound.';
const TEAL = '#008080';

const extension = (name: string) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? '';

/** A bitmap on the desktop. Positions are in device pixels. */
class Layer {
  readonly src = document.createElement('canvas');
  x = 0;
  y = 0;
  k = 1; // device pixels per bitmap pixel
  hidden = false;

  constructor(public bitmap: PixelCanvas) {}

  get w() { return this.bitmap.width * this.k; }
  get h() { return this.bitmap.height * this.k; }

  /** Copies the bitmap into `src` (done whenever it was redrawn). */
  update() {
    const b = this.bitmap;
    if (this.src.width !== b.width || this.src.height !== b.height) { this.src.width = b.width; this.src.height = b.height; }
    this.src.getContext('2d')!.putImageData(new ImageData(b.rgba(), b.width, b.height), 0, 0);
  }

  contains(dx: number, dy: number) {
    return !this.hidden && dx >= this.x && dy >= this.y && dx < this.x + this.w && dy < this.y + this.h;
  }

  /** Device pixels to bitmap pixels. */
  local(dx: number, dy: number): [number, number] {
    return [Math.floor((dx - this.x) / this.k), Math.floor((dy - this.y) / this.k)];
  }
}

class FolderLayer extends Layer {
  normalX = 0;
  normalY = 0;
  constructor(readonly folder: FolderWindow) { super(folder.canvas); }
}

class NotepadLayer extends Layer {
  normalX = 0;
  normalY = 0;
  /** Its icon on the desktop while it's minimized, wide enough for its title on one line. */
  readonly label: string;
  readonly icon: Layer;
  constructor(readonly notepad: NotepadWindow) {
    super(notepad.canvas);
    const probe = new PixelCanvas(1, 1);
    this.label = fit(probe, notepad.title, 150);
    this.icon = new Layer(new PixelCanvas(Math.max(72, probe.textWidth(this.label) + 8), 52));
  }
}

interface AlbumIcon { album: SampleFolder; layer: Layer }

/** Who gets a pointer's events from its press to its release. */
type Grab =
  | { kind: 'window' | 'dialog'; id: number }
  | { kind: 'folder'; id: number; layer: FolderLayer; song?: Sample; x: number; y: number }
  | { kind: 'notepad'; id: number; layer: NotepadLayer }
  | { kind: 'song'; id: number; song: Sample; ghost: Layer }
  | { kind: 'icon'; id: number; touch: boolean; icon?: AlbumIcon; note?: NotepadLayer }
  | { kind: 'drag'; id: number; layer: Layer; dx: number; dy: number };

export class App implements Host {
  readonly view: PixelView;
  readonly screen = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private status = document.createElement('div'); // the status bar, for screen readers
  private win: Layer;
  private icon: Layer;
  private iconSelected = false;
  private albums: SampleFolder[] = [];
  private icons: AlbumIcon[] = [];
  private selectedIcon?: AlbumIcon;
  /** Minimized Notepads, in the order their icons sit along the bottom, and the one selected. */
  private shelved: NotepadLayer[] = [];
  private selectedNote?: NotepadLayer;
  private minimizedFolders = new Map<SampleFolder | null, FolderLayer>();
  /** Back to front, shared by painting and hit testing. */
  private windows: Layer[] = [];
  private get top() { return this.windows.at(-1); }
  private windowAt(x: number, y: number) {
    for (let i = this.windows.length - 1; i >= 0; i--) {
      if (this.windows[i].contains(x, y)) return this.windows[i];
    }
    return undefined;
  }
  private dialog: { d: Dialog; layer: Layer } | null = null;
  private minimized = false;
  scale: number;
  private k = 2; // device pixels per bitmap pixel
  private devW = 1;
  private devH = 1;
  private placed = false;
  private grab: Grab | null = null;
  private lastDown = { t: 0, x: -99, y: -99, target: '' };
  private lastSignature = '';
  private openInput = fileInput(MIDI_EXTENSIONS);
  private romInput = fileInput([]);
  private fontInput = fileInput(SOUND_FONT_EXTENSIONS);
  private dragDepth = 0;
  private openSeq = 0;
  private fontSeq = 0;
  private exporting = false;
  private fontPrompt: Dialog | null = null;
  /** The About box's version line (set at build time). */
  version = __APP_VERSION__;

  constructor(readonly model: PlayerModel) {
    this.scale = settings.int('scale', 2) === 3 ? 3 : 2;
    this.view = new PixelView(model, this);
    this.win = new Layer(this.view.canvas);
    this.icon = new Layer(new PixelCanvas(72, 52));
    this.icon.hidden = true;
    this.setSamples(SAMPLES);

    const s = this.screen;
    s.className = 'screen';
    s.tabIndex = 0;
    s.setAttribute('role', 'application');
    s.setAttribute('aria-label', 'RetroMIDI, a MIDI player. Space plays and pauses, Control+period stops, 1, 2, 3 and 4 '
      + 'pick the hardware, S toggles the speakers, the arrow keys skip 5 seconds, Control+O opens a file, '
      + 'and F10 or Alt with a menu\'s first letter opens the menus.');
    this.status.className = 'status';
    this.status.setAttribute('aria-live', 'polite');
    document.body.append(s, this.status);
    this.ctx = s.getContext('2d', { alpha: false })!;
    this.observeSize();

    this.bindPointer();
    this.bindKeys();
    this.bindDrop();
    this.openInput.addEventListener('change', () => this.pickedFile(this.openInput));
    this.romInput.multiple = true;
    this.romInput.addEventListener('change', async () => {
      const files = Array.from(this.romInput.files ?? []);
      this.romInput.value = '';
      if (!files.length) return;
      model.flash('Checking Sound Canvas ROMs...', 120);
      try {
        await model.adoptROMs(await Promise.all(files.map(async f => new Uint8Array(await f.arrayBuffer()))));
      } catch (error) {
        model.flash('Sound Canvas ROM import failed');
        this.askForROMs(error instanceof Error ? error.message : String(error));
      }
    });
    model.onROMError = message => this.askForROMs(message);
    if (model.profile === Profile.SoundCanvas) model.warmCanvas();
    this.fontInput.addEventListener('change', () => this.pickedFile(this.fontInput));
    window.addEventListener('blur', () => { this.cancelPointer(); this.redraw(); });
    // Browsers keep audio suspended until the page gets a click, tap or key. Which event counts
    // differs (a tap counts on release), so try on each.
    for (const type of ['pointerdown', 'pointerup', 'touchend', 'keydown'] as const) {
      document.addEventListener(type, () => model.out.start(), { capture: true });
    }
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'playback'; // iPhone: play even with the silent switch on
    setInterval(() => this.tick(), 1000 / 30);
    s.focus();
  }

  // Host

  get active() { return this.dialog === null && this.top === this.win; }

  /** Browsers hold sound back until the page is clicked; say so while that's what's happening. */
  get notice() { return this.model.state === 'playing' && !this.model.out.running ? CLICK_HINT : null; }

  setScale(s: number) {
    this.scale = s;
    settings.set('scale', s);
    this.layout();
  }

  minimize() {
    this.view.closeMenu();
    this.cancelPointer();
    this.minimized = true;
    this.win.hidden = true;
    this.icon.hidden = false;
    this.iconSelected = true;
    this.selectedNote = undefined;
    this.removeWindow(this.win);
    this.placeIcons();
    this.redraw();
  }

  exit() {
    this.model.stop();
    this.minimize();
  }

  private restore() {
    this.minimized = false;
    this.win.hidden = false;
    this.icon.hidden = true;
    this.raise(this.win);
    this.placeIcons();
    this.redraw();
  }

  beginDrag() { this.startDrag(this.win); }

  openFile() { this.openInput.click(); }

  get webFileItems(): MenuEntry[] {
    const items: MenuEntry[] = [];
    if (this.albums.length) {
      const single = this.albums.length === 1;
      const title = single ? (this.albums[0].title === DEFAULT_TITLE ? '&Sample MIDIs' : 'Open &Album') : '&Albums...';
      items.push({ title, action: () => this.openFolder(single ? this.albums[0] : null) });
    }
    items.push({ title: 'File &Info...', enabled: !!this.model.midi, action: () => {
      const { fileName, midi } = this.model;
      if (fileName && midi) this.showDialog(new FileInfoDialog(fileName, midi), () => {});
    } });
    return items;
  }

  locateCanvas() {
    keepStorage();
    this.romInput.click();
  }

  private askForROMs(message: string) {
    const box = new MessageBox('RetroMIDI', 'Roland Sound Canvas', message +
      ' Choose your SC-55 v1.21 ZIP or select all five ROM files together.',
      ['&Locate Sound Canvas ROMs...', 'Cancel']);
    this.showDialog(box, choice => { if (choice === 0) this.locateCanvas(); });
  }

  locateSoundFont() { this.fontInput.click(); }

  showAbout() { this.showDialog(new AboutDialog(this.version), () => {}); }

  chooseProfile(p: Profile) {
    this.beforeProfile(p);
    this.model.setProfile(p);
    this.afterProfile(p);
  }

  /** Retries a failed GM.SF2 download before Windows 98 is chosen, so the song waits for it instead
   *  of stopping. */
  private beforeProfile(p: Profile) {
    const m = this.model;
    if (p === Profile.Win98 && !m.soundFont && m.canFetchFont) m.fetchSoundFont();
  }

  /** Once Windows 98 is chosen: shows GM.SF2 loading, or asks for it. */
  private afterProfile(p: Profile) {
    const m = this.model;
    if (p !== Profile.Win98) return;
    keepStorage(); // the visitor just chose the mode that needs the 3 MB file kept
    if (m.soundFont) return;
    queueMicrotask(() => {
      if (m.profile !== Profile.Win98 || m.soundFont) return;
      if (m.canFetchFont) this.waitForFont();
      else this.askForSoundFont();
    });
  }

  /** Shows GM.SF2 loading (starting it again if an earlier try failed). Closing the box
   *  doesn't stop it; if it fails, the prompt offers to try again or to pick a file instead. */
  private waitForFont() {
    const m = this.model;
    const loading = m.fetchSoundFont();
    if (m.soundFont) return;
    const box = new ProgressDialog('RetroMIDI', 'Loading GM.SF2',
      "Windows 98 mode plays Microsoft's GS Wavetable sound bank (3 MB). This browser keeps it, so it "
      + 'only loads once.', 'Cancel', () => m.fontDownload);
    this.showDialog(box, () => {});
    loading.then(problem => {
      if (this.dialog?.d !== box) return; // closed, or replaced (by a dropped file, say)
      box.onClose(null);
      if (problem && m.profile === Profile.Win98 && !m.soundFont) this.askForSoundFont(problem);
    });
  }

  async exportWAV() {
    const m = this.model;
    if (!m.midi) return;
    if (this.exporting) { m.flash('Already exporting: one at a time'); return; }
    this.exporting = true;
    const name = m.exportName;
    m.flash(`Exporting ${name}...`, 120);
    try {
      const wav = await m.export(done => m.flash(`Exporting ${name}... ${Math.floor(done * 100)}%`, 120));
      const url = URL.createObjectURL(new Blob([wav as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000); // time for the browser to save it
      m.flash(`Exported ${name}`); // the browser saves it; pages aren't told whether that worked
    } catch (e) {
      m.flash(`Export failed: ${e instanceof Error ? e.message : e}`, 8);
    } finally {
      this.exporting = false;
      this.redraw();
    }
  }

  /** Explains what Windows 98 mode needs, with a way to pick it and, where there's nowhere to fetch it,
   *  a link to download it; where it can be fetched but that failed (`problem`), a way to try again. */
  askForSoundFont(problem?: string) {
    const m = this.model;
    const retry = m.canFetchFont;
    const box = retry
      ? new MessageBox('RetroMIDI', "Couldn't load GM.SF2",
        `Windows 98 mode needs Microsoft's GS Wavetable sound bank, and loading it failed: ${problem ?? 'unknown error'}. `
        + 'Try again, or choose Locate GM.SF2 to pick a copy you have. You can also drop it (or GM.DLS '
        + 'from a Windows PC) onto this page.',
        ['&Try Again', '&Locate GM.SF2...', 'Cancel'])
      : new MessageBox('RetroMIDI', 'Windows 98 mode needs GM.SF2',
        "It's Microsoft's GS Wavetable sound bank (3 MB), which can't be included with RetroMIDI. "
        + 'Download gm.sf2, then choose Locate GM.SF2 and pick the downloaded file. You can also drop '
        + 'it (or GM.DLS from a Windows PC) onto this page.',
        ['&Locate GM.SF2...', '&Download GM.SF2', 'Cancel']);
    this.fontPrompt = box;
    this.showDialog(box, choice => {
      if (retry && choice === 0) this.waitForFont();
      else if (choice === (retry ? 1 : 0)) this.locateSoundFont();
      else if (!retry && choice === 1) window.open(DOWNLOAD_PAGE, '_blank', 'noopener');
    });
  }

  // The desktop and album windows

  setSamples(albums: SampleFolder[]) {
    this.cancelPointer();
    this.windows = this.minimized ? [] : [this.win];
    this.minimizedFolders.clear();
    this.shelved = [];
    this.albums = albums.filter(a => a.songs.length);
    this.icons = this.albums.map(album => ({ album, layer: new Layer(new PixelCanvas(ICON_W, ICON_H)) }));
    this.selectedIcon = this.selectedNote = undefined;
    if (this.placed) this.layout();
  }

  private removeWindow(layer: Layer) {
    this.windows = this.windows.filter(l => l !== layer);
  }

  private raise(layer: Layer) {
    if (this.top === layer) return;
    if (this.top instanceof FolderLayer) this.top.folder.pointerCancel();
    if (this.top instanceof NotepadLayer) this.top.notepad.pointerCancel();
    this.removeWindow(layer);
    this.windows.push(layer);
  }

  // Start the small MIDI downloads when the album opens. A double-click can
  // reuse the bytes or join the same request. A failed prefetch can be retried.
  private downloads = new WeakMap<Sample, Promise<Uint8Array>>();

  private sampleBytes(song: Sample) {
    const pending = this.downloads.get(song);
    if (pending) return pending;
    const request = fetch(song.url).then(async res => {
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    });
    this.downloads.set(song, request);
    request.catch(() => this.downloads.delete(song));
    return request;
  }

  private openFolder(album: SampleFolder | null) {
    if (album && SAMPLES.includes(album)) {
      for (const song of album.songs) void this.sampleBytes(song);
    }
    this.view.closeMenu();
    const existing = this.windows.find(l => l instanceof FolderLayer && l.folder.album === album);
    const minimized = this.minimizedFolders.get(album);
    if (existing) this.raise(existing);
    else if (minimized) {
      this.minimizedFolders.delete(album);
      this.sizeFolder(minimized);
      this.raise(minimized);
    } else {
      const layer = new FolderLayer(new FolderWindow(album, this.albums));
      this.sizeFolder(layer);
      const gap = Math.round(8 * devicePixelRatio);
      const offset = this.windows.filter(l => l instanceof FolderLayer).length % 5 * 20 * layer.k;
      layer.x = this.devW - layer.w - gap - offset;
      layer.y = ICON_H * this.k + gap * 2 + offset;
      this.clamp(layer);
      this.raise(layer);
    }
    this.redraw();
  }

  private sizeFolder(layer: FolderLayer) {
    const w = layer.folder;
    const fit = Math.floor(Math.min(this.devW / w.normalWidth, this.devH / w.normalHeight));
    layer.k = Math.max(1, Math.min(this.k, fit));
    const width = Math.floor(this.devW / layer.k), height = Math.floor(this.devH / layer.k);
    if (w.maximized) {
      layer.x = layer.y = 0;
      w.resize(width, height);
    } else {
      w.resize(Math.min(w.normalWidth, width), Math.min(w.normalHeight, height));
    }
    layer.bitmap = w.canvas;
    this.clamp(layer);
  }

  private folderAction(layer: FolderLayer, a: FolderAction) {
    const w = layer.folder;
    if (a === null) return;
    if (a === 'drag') this.startDrag(layer);
    else if (a === 'close') {
      this.cancelPointer();
      this.minimizedFolders.set(w.album, layer);
      this.removeWindow(layer);
    } else if (a === 'maximize') {
      if (w.maximized) { layer.x = layer.normalX; layer.y = layer.normalY; }
      else { layer.normalX = layer.x; layer.normalY = layer.y; }
      w.maximized = !w.maximized;
      this.sizeFolder(layer);
    } else if (!w.album) this.openFolder(this.albums[a.open]);
    else if (a.open < w.album.songs.length) this.openSample(w.album.songs[a.open]);
    else this.openDoc(w.album.docs![a.open - w.album.songs.length]);
  }

  /** Opens an album's text file in Notepad, or brings the Notepad that has it to the front. */
  private openDoc(doc: Doc) {
    const existing = this.windows.find(l => l instanceof NotepadLayer && l.notepad.doc === doc);
    const shelved = this.shelved.find(l => l.notepad.doc === doc);
    if (existing) this.raise(existing);
    else if (shelved) this.restoreNotepad(shelved);
    else {
      const layer = new NotepadLayer(new NotepadWindow(doc));
      this.sizeNotepad(layer);
      const offset = this.windows.filter(l => l instanceof NotepadLayer).length % 5 * 20 * layer.k;
      layer.x = ((this.devW - layer.w) >> 1) + offset;
      layer.y = ((this.devH - layer.h) >> 1) + offset;
      this.clamp(layer);
      this.raise(layer);
    }
    this.redraw();
  }

  /** Brings a minimized Notepad back, where and as it was. */
  private restoreNotepad(layer: NotepadLayer) {
    this.shelved = this.shelved.filter(l => l !== layer);
    this.selectedNote = undefined;
    this.sizeNotepad(layer); // the screen may have changed meanwhile
    this.raise(layer);
    this.placeIcons();
    this.redraw();
  }

  /** The row of minimized windows along the bottom, from the left: the player's icon, then each Notepad's. */
  private placeIcons() {
    const gap = Math.round(8 * devicePixelRatio);
    this.icon.x = gap;
    this.icon.y = this.devH - this.icon.h - gap;
    let x = this.minimized ? this.icon.x + this.icon.w + gap : gap;
    for (const { icon } of this.shelved) {
      icon.k = this.k;
      icon.x = x;
      icon.y = this.devH - icon.h - gap;
      x += icon.w + gap;
    }
  }

  /** Notepad is drawn at the player's scale, like everything on the desktop, and is as wide as the
   *  text it shows needs: 80 columns, or less for a narrower layout of the file where the screen
   *  has no room for the wide one. It leaves a strip of desktop showing around it so that it still
   *  reads as a window; only a file too wide for the screen takes the whole width and scrolls. */
  private sizeNotepad(layer: NotepadLayer, aboutMiddle = false) {
    const w = layer.notepad, edge = 16, was = layer.w;
    layer.k = this.k;
    const width = Math.floor(this.devW / layer.k), height = Math.floor(this.devH / layer.k);
    if (w.maximized) {
      layer.x = layer.y = 0;
      w.resize(width, height);
    } else {
      const room = Math.max(height - edge, 120), wide = w.widthIn(Math.max(width, 160), edge);
      w.resize(wide, wide < w.normalWidth ? room : Math.min(w.normalHeight, room));
    }
    layer.bitmap = w.canvas;
    if (aboutMiddle && !w.maximized && layer.w !== was) {
      // The screen changed and with it the layout: wider or narrower about its middle, clear of the edges.
      const gap = edge / 2 * layer.k, spare = this.devW - layer.w - 2 * gap;
      layer.x -= (layer.w - was) >> 1;
      if (spare >= 0) layer.x = Math.min(Math.max(layer.x, gap), gap + spare);
    }
    this.clamp(layer);
  }

  private notepadAction(layer: NotepadLayer, a: NotepadAction) {
    const w = layer.notepad;
    if (a === 'drag') this.startDrag(layer);
    else if (a === 'close') {
      this.cancelPointer();
      this.removeWindow(layer);
    } else if (a === 'minimize') {
      this.cancelPointer();
      this.removeWindow(layer);
      this.shelved.push(layer);
      this.selectedNote = layer;
      this.iconSelected = false;
      this.selectedIcon = undefined;
      this.placeIcons();
    } else if (a === 'maximize') {
      if (w.maximized) { layer.x = layer.normalX; layer.y = layer.normalY; }
      else { layer.normalX = layer.x; layer.normalY = layer.y; }
      w.maximized = !w.maximized;
      this.sizeNotepad(layer);
    } else if (a === 'about') {
      this.showDialog(new MessageBox('About Notepad', 'Notepad', 'Shows the text files that come with an album. '
        + 'The text is drawn in Unscii, a public domain font by Viznut.', ['OK']), () => {}, layer);
    }
  }

  /** Opens a song from the sample folder and plays it, with the settings it's meant to be heard with
   *  (the player comes to the front, showing them). */
  async openSample(s: Sample) {
    const m = this.model;
    if (this.minimized) this.restore();
    this.raise(this.win);
    const seq = ++this.openSeq;
    m.supersedeOpen(); // a dropped file still being read mustn't win
    this.redraw();
    let bytes: Uint8Array;
    try {
      bytes = await this.sampleBytes(s);
    } catch (e) {
      if (seq !== this.openSeq) return;
      const why = e instanceof TypeError ? 'the connection failed' : e instanceof Error ? e.message : String(e);
      m.flash(`Can't open ${s.name}: ${why}`, 8);
      this.redraw();
      return;
    }
    if (seq !== this.openSeq) return;
    const p = s.preset.profile;
    if (p !== undefined) this.beforeProfile(p);
    await m.open(s.name, bytes, s.preset);
    if (seq === this.openSeq && p !== undefined) this.afterProfile(p);
    this.redraw();
  }

  // Dialogs

  /** Shows a dialog in the middle of `over` (the player unless given), or of the screen. */
  private showDialog(d: Dialog, done: (choice: number | null) => void, over?: Layer) {
    this.view.closeMenu();
    this.cancelPointer();
    this.closeDialog();
    const layer = new Layer(d.canvas);
    this.dialog = { d, layer };
    d.onClose = choice => {
      if (this.dialog?.d !== d) return;
      this.closeDialog();
      done(choice);
    };
    this.fitDialog(layer);
    const ref = over ?? (this.minimized ? null : this.win);
    layer.x = ref ? ref.x + ((ref.w - layer.w) >> 1) : (this.devW - layer.w) >> 1;
    layer.y = ref ? ref.y + ((ref.h - layer.h) >> 1) : (this.devH - layer.h) >> 1;
    this.clamp(layer);
    this.redraw();
  }

  /** A dialog uses the window's scale, or less if it wouldn't fit on the screen. */
  private fitDialog(l: Layer) {
    const fit = Math.floor(Math.min(this.devW / l.bitmap.width, this.devH / l.bitmap.height));
    l.k = Math.max(1, Math.min(this.k, fit));
  }

  private closeDialog() {
    if (!this.dialog) return;
    if (this.dialog.d === this.fontPrompt) this.fontPrompt = null;
    this.cancelPointer();
    this.dialog = null;
    this.redraw();
  }

  // Layout

  /** Follows the canvas's size in device pixels exactly, so one canvas pixel is one screen pixel. */
  private observeSize() {
    const apply = (w: number, h: number) => {
      if (w < 1 || h < 1) return;
      this.devW = this.screen.width = w;
      this.devH = this.screen.height = h;
      this.layout();
    };
    const ro = new ResizeObserver(([e]) => {
      const w = Math.round(e.contentRect.width * devicePixelRatio), h = Math.round(e.contentRect.height * devicePixelRatio);
      // The exact size in screen pixels where the browser reports it (it can differ from the
      // estimate by rounding); not where it disagrees, as under devicePixelRatio emulation.
      const d = e.devicePixelContentBoxSize?.[0];
      if (d && Math.abs(d.inlineSize - w) <= 1 && Math.abs(d.blockSize - h) <= 1) apply(d.inlineSize, d.blockSize);
      else apply(w, h);
    });
    try {
      ro.observe(this.screen, { box: 'device-pixel-content-box' });
    } catch {
      ro.observe(this.screen); // Safari: the ratio is a whole number there anyway
    }
    apply(Math.round(innerWidth * devicePixelRatio), Math.round(innerHeight * devicePixelRatio));
  }

  /** Picks the scale: the chosen 2x or 3x (in CSS pixels), or less if the screen is too small. */
  private layout() {
    const fit = Math.floor(Math.min(this.devW / W, this.devH / H));
    const k = Math.max(1, Math.min(Math.round(this.scale * devicePixelRatio), fit));
    if (!this.placed) {
      this.placed = true;
      this.win.x = (this.devW - W * k) >> 1;
      this.win.y = Math.max(0, (this.devH - H * k) >> 1);
    } else if (k !== this.k) {
      // Grow or shrink around the window's centre.
      this.win.x -= ((W * k - W * this.k) >> 1);
      this.win.y -= ((H * k - H * this.k) >> 1);
    }
    this.k = this.win.k = this.icon.k = k;
    this.clamp(this.win);
    if (this.dialog) { this.fitDialog(this.dialog.layer); this.clamp(this.dialog.layer); }
    this.placeIcons();
    const gap = Math.round(8 * devicePixelRatio);
    const cols = Math.max(1, Math.floor(this.devW / (ICON_W * k + gap)));
    this.icons.forEach(({ layer }, i) => {
      layer.k = k;
      layer.x = this.devW - gap - layer.w - (i % cols) * (layer.w + gap);
      layer.y = gap + Math.floor(i / cols) * (ICON_H + 6) * k;
    });
    for (const l of this.windows) {
      if (l instanceof FolderLayer) this.sizeFolder(l);
      if (l instanceof NotepadLayer) this.sizeNotepad(l, true);
    }
    this.redraw();
  }

  /** Keeps a layer on screen, or at least its top-left (the title bar) if it's bigger. */
  private clamp(l: Layer) {
    const w = l.w, h = l.h;
    l.x = Math.round(Math.min(Math.max(l.x, 0), Math.max(0, this.devW - w)));
    l.y = Math.round(Math.min(Math.max(l.y, 0), Math.max(0, this.devH - h)));
  }

  // Drawing

  private tick() {
    this.model.tick();
    // The progress box is pointless once a sound font is in use, whichever way it came.
    if (this.dialog?.d.kind === 'ProgressDialog' && this.model.soundFont) this.dialog.d.onClose(null);
    const held = !this.dialog && this.top instanceof NotepadLayer && this.top.notepad.tick(performance.now());
    if (held || this.signature() !== this.lastSignature) this.redraw();
  }

  private signature() {
    return `${this.view.signature()}|${this.dialog?.d.signature?.() ?? ''}`;
  }

  redraw() {
    this.lastSignature = this.signature();
    const c = this.ctx;
    c.imageSmoothingEnabled = false;
    c.fillStyle = TEAL;
    c.fillRect(0, 0, this.devW, this.devH);
    const layers: Layer[] = [];
    for (const icon of this.icons) {
      drawFolderIcon(icon.layer.bitmap, icon.album.title, icon === this.selectedIcon);
      layers.push(icon.layer);
    }
    if (this.minimized) {
      this.drawIcon(this.icon.bitmap, appIcon, 'RetroMIDI', this.iconSelected);
      layers.push(this.icon);
    }
    for (const n of this.shelved) {
      this.drawIcon(n.icon.bitmap, notepadIcon, n.label, n === this.selectedNote);
      layers.push(n.icon);
    }
    for (const l of this.windows) {
      if (l instanceof FolderLayer) l.folder.render(!this.dialog && this.top === l);
      else if (l instanceof NotepadLayer) l.notepad.render(!this.dialog && this.top === l);
      else this.view.render();
      layers.push(l);
    }
    if (this.grab?.kind === 'song') layers.push(this.grab.ghost);
    if (this.dialog) { this.dialog.d.render(true); layers.push(this.dialog.layer); }
    for (const l of layers) {
      l.update();
      c.drawImage(l.src, l.x, l.y, l.w, l.h);
    }
    const top = this.top;
    const folderLine = top instanceof FolderLayer ? top.folder.text : top instanceof NotepadLayer ? top.notepad.text : null;
    const line = this.dialog?.d.text ?? folderLine ?? this.notice ?? this.view.statusLine;
    if (this.status.textContent !== line) this.status.textContent = line;
  }

  /** A minimized window's icon: its picture over its name. */
  private drawIcon(c: PixelCanvas, art: (c: PixelCanvas, x: number, y: number) => void, label: string, selected: boolean) {
    c.fill(0, 0, c.width, c.height, Pal.teal);
    art(c, (c.width - 32) >> 1, 0);
    const tw = c.textWidth(label), lx = (c.width - tw) >> 1;
    if (selected) c.fill(lx - 2, 35, tw + 4, 13, Pal.navy);
    c.text(label, lx, 36, Pal.white);
  }

  // Pointer

  private device(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.screen.getBoundingClientRect();
    return [((e.clientX - r.left) * this.devW) / r.width, ((e.clientY - r.top) * this.devH) / r.height];
  }

  /** A desktop icon was double-clicked or tapped: a minimized Notepad's, an album's, or else the player's. */
  private openIcon(note?: NotepadLayer, album?: AlbumIcon) {
    if (note) this.restoreNotepad(note);
    else if (album) this.openFolder(album.album);
    else this.restore();
  }

  private startDrag(layer: Layer) {
    // Completed with the pointer's position by the pointerdown handler that led here.
    this.grab = { kind: 'drag', id: -1, layer, dx: NaN, dy: NaN };
  }

  /** Ends whatever a pointer was doing, without acting on it. */
  private cancelPointer() {
    if (this.grab?.kind === 'window') this.view.pointerCancel();
    if (this.grab?.kind === 'dialog') this.dialog?.d.pointerCancel();
    if (this.grab?.kind === 'folder') this.grab.layer.folder.pointerCancel();
    if (this.grab?.kind === 'notepad') this.grab.layer.notepad.pointerCancel();
    if (this.grab?.kind === 'song') this.view.dropHover = false;
    this.grab = null;
  }

  private canDrop(x: number, y: number) {
    const target = this.windowAt(x, y);
    return target === this.win || (!target && this.icon.contains(x, y));
  }

  /** A second press in the same place soon after is a double-click. */
  private clicks(target: string, x: number, y: number, tolerance = 4): number {
    const now = performance.now(), last = this.lastDown;
    const double = target === last.target && now - last.t < 500
      && Math.abs(x - last.x) < tolerance && Math.abs(y - last.y) < tolerance;
    this.lastDown = { t: now, x, y, target: double ? '' : target };
    return double ? 2 : 1;
  }

  private bindPointer() {
    const s = this.screen;
    s.addEventListener('pointerdown', e => {
      if (e.button !== 0 || this.grab) return; // the primary button, one pointer at a time
      e.preventDefault();
      s.focus();
      const [dx, dy] = this.device(e);
      const id = e.pointerId;
      const target = this.windowAt(dx, dy);
      const icon = this.icons.find(i => i.layer.contains(dx, dy));
      const note = this.shelved.find(n => n.icon.contains(dx, dy));
      if (!this.dialog && target !== this.top && this.top instanceof FolderLayer) this.top.folder.menu = false;
      if (!this.dialog && target !== this.top && this.top instanceof NotepadLayer) this.top.notepad.pointerCancel();
      if (this.dialog) {
        const { d, layer } = this.dialog;
        if (!layer.contains(dx, dy)) return; // modal
        s.setPointerCapture(id);
        const [x, y] = layer.local(dx, dy);
        this.grab = { kind: 'dialog', id };
        if (d.pointerDown(x, y) === 'drag') this.startDrag(layer);
      } else if (target instanceof FolderLayer) {
        const w = target.folder;
        s.setPointerCapture(id);
        this.view.closeMenu();
        this.selectedIcon = this.selectedNote = undefined;
        this.raise(target);
        const [x, y] = target.local(dx, dy);
        const i = w.menu ? null : w.itemAt(x, y);
        const touch = e.pointerType !== 'mouse';
        const key = `${e.pointerType}:${w.album ? this.albums.indexOf(w.album) : -1}:${i}`;
        // Allow a fingertip to land a little differently on the same file.
        const clicks = this.clicks(key, x, y, touch && i !== null ? 24 * devicePixelRatio / target.k : 4);
        const action = w.pointerDown(x, y, clicks, touch);
        this.grab = { kind: 'folder', id, layer: target, x: dx, y: dy,
          song: i !== null && !action ? w.album?.songs[i] : undefined };
        this.folderAction(target, action);
      } else if (target instanceof NotepadLayer) {
        s.setPointerCapture(id);
        this.view.closeMenu();
        this.selectedIcon = this.selectedNote = undefined;
        this.raise(target);
        const [x, y] = target.local(dx, dy);
        this.grab = { kind: 'notepad', id, layer: target };
        const clicks = this.clicks('notepad:' + (y < 20 ? 'title' : 'body'), x, y);
        this.notepadAction(target, target.notepad.pointerDown(x, y, clicks, e.pointerType !== 'mouse'));
      } else if (target === this.win) {
        s.setPointerCapture(id);
        this.selectedIcon = this.selectedNote = undefined;
        this.raise(this.win);
        const [x, y] = this.win.local(dx, dy);
        this.grab = { kind: 'window', id };
        this.view.pointerDown(x, y, this.clicks(`window:${this.view.hitAt(x, y)}`, x, y));
      } else if (this.icon.contains(dx, dy) || note || icon) {
        s.setPointerCapture(id);
        this.view.closeMenu();
        const touch = e.pointerType !== 'mouse';
        const own = this.icon.contains(dx, dy); // the player's icon, a minimized Notepad's or an album's
        const mini = own ? undefined : note, chosen = own || note ? undefined : icon;
        this.grab = { kind: 'icon', id, touch, icon: chosen, note: mini };
        const [x, y] = (mini?.icon ?? chosen?.layer ?? this.icon).local(dx, dy);
        this.iconSelected = own;
        this.selectedIcon = chosen;
        this.selectedNote = mini;
        const key = mini ? 'note:' + this.shelved.indexOf(mini) : chosen ? 'album:' + this.icons.indexOf(chosen) : 'icon';
        if (!touch && this.clicks(key, x, y) >= 2) this.openIcon(mini, chosen);
      } else {
        this.view.closeMenu();
        this.iconSelected = false;
        this.selectedIcon = this.selectedNote = undefined;
        this.lastDown.target = 'desktop';
      }
      const pending = this.grab as Grab | null; // startDrag may have set it meanwhile
      if (pending?.kind === 'drag' && pending.id === -1) {
        this.grab = { ...pending, id, dx: dx - pending.layer.x, dy: dy - pending.layer.y };
      }
      this.redraw();
    });
    s.addEventListener('pointermove', e => {
      const [dx, dy] = this.device(e);
      let g = this.grab;
      if (g && g.id !== e.pointerId) return;
      const threshold = (e.pointerType === 'mouse' ? 5 : 10) * devicePixelRatio;
      if (g?.kind === 'folder' && g.song && Math.hypot(dx - g.x, dy - g.y) >= threshold) {
        g.layer.folder.pointerCancel();
        const ghost = new Layer(dragIcon());
        ghost.k = g.layer.k;
        this.lastDown.target = '';
        this.grab = g = { kind: 'song', id: g.id, song: g.song, ghost };
      }
      if (g?.kind === 'song') {
        g.ghost.x = Math.round(dx - g.ghost.w / 2);
        g.ghost.y = Math.round(dy - g.ghost.h / 2);
        this.view.dropHover = this.canDrop(dx, dy);
        this.redraw();
        return;
      }
      if (g?.kind === 'drag') {
        if (Math.abs(dx - g.dx - g.layer.x) + Math.abs(dy - g.dy - g.layer.y) > 3) this.lastDown.target = '';
        g.layer.x = dx - g.dx;
        g.layer.y = dy - g.dy;
        this.clamp(g.layer);
        this.redraw();
        return;
      }
      if (g?.kind === 'dialog' && this.dialog) {
        this.dialog.d.pointerMove(...this.dialog.layer.local(dx, dy));
      } else if (g?.kind === 'folder') {
        g.layer.folder.pointerMove(...g.layer.local(dx, dy));
      } else if (g?.kind === 'notepad') {
        g.layer.notepad.pointerMove(...g.layer.local(dx, dy));
      } else if (!g && !this.dialog && this.top instanceof NotepadLayer && this.top.notepad.menuIsOpen) {
        this.top.notepad.pointerMove(...this.top.local(dx, dy)); // hover follows its menus too
        this.redraw();
        return;
      } else if (g?.kind === 'window' || (!g && !this.dialog && !this.win.hidden)) {
        this.view.pointerMove(...this.win.local(dx, dy), g !== null); // hover follows menus
      } else {
        return;
      }
      if (this.signature() !== this.lastSignature || g || this.view.menuIsOpen) this.redraw();
    });
    const release = (e: PointerEvent) => {
      const g = this.grab;
      if (!g || g.id !== e.pointerId) return;
      this.grab = null;
      const [dx, dy] = this.device(e);
      if (g.kind === 'window') this.view.pointerUp(...this.win.local(dx, dy));
      else if (g.kind === 'dialog') this.dialog?.d.pointerUp(...this.dialog.layer.local(dx, dy));
      else if (g.kind === 'folder') this.folderAction(g.layer, g.layer.folder.pointerUp(...g.layer.local(dx, dy)));
      else if (g.kind === 'notepad') this.notepadAction(g.layer, g.layer.notepad.pointerUp(...g.layer.local(dx, dy)));
      else if (g.kind === 'song') {
        this.view.dropHover = false;
        if (this.canDrop(dx, dy)) this.openSample(g.song);
      } else if (g.kind === 'icon' && g.touch && (g.note?.icon ?? g.icon?.layer ?? this.icon).contains(dx, dy)) {
        this.openIcon(g.note, g.icon);
      }
      this.redraw();
    };
    s.addEventListener('pointerup', release);
    s.addEventListener('pointercancel', e => {
      if (this.grab?.id === e.pointerId) { this.cancelPointer(); this.redraw(); }
    });
    s.addEventListener('lostpointercapture', e => {
      if (this.grab?.id === e.pointerId) { this.cancelPointer(); this.redraw(); }
    });
    s.addEventListener('wheel', e => {
      const l = this.windowAt(...this.device(e));
      if (this.dialog || !(l instanceof FolderLayer || l instanceof NotepadLayer)) return;
      e.preventDefault();
      if (l instanceof FolderLayer) l.folder.scroll(Math.sign(e.deltaY));
      else l.notepad.wheel(Math.sign(e.deltaX), Math.sign(e.deltaY));
      this.redraw();
    }, { passive: false });
    s.addEventListener('contextmenu', e => e.preventDefault());
  }

  // Keyboard

  private bindKeys() {
    document.addEventListener('keydown', e => {
      if (e.isComposing || e.keyCode === 229) return; // typing through an input method
      if (e.target instanceof HTMLInputElement) return;
      let used = false;
      if (e.ctrlKey || e.metaKey) {
        used = !this.dialog && !e.altKey && (e.repeat ? this.shortcut(e.key.toLowerCase(), true) : this.shortcut(e.key.toLowerCase()));
      } else {
        const k = translateKey(e);
        if (!k) return;
        if (this.dialog) {
          used = this.dialog.d.keyDown(k.key === 'tab' && e.shiftKey ? 'shift+tab' : k.key);
        } else if (this.grab?.kind === 'song') {
          if (k.key === 'escape') this.cancelPointer();
          used = true;
        } else if (this.top instanceof FolderLayer && !k.alt) {
          const action = this.top.folder.keyDown(k.key);
          if (action !== false) {
            used = true;
            this.folderAction(this.top, action);
          }
        } else if (this.top instanceof NotepadLayer) {
          const action = this.top.notepad.keyDown(k);
          if (action !== false) {
            used = true;
            this.notepadAction(this.top, action);
          }
        }
        if (!used && this.minimized) {
          used = k.key === 'enter' || k.key === ' ';
          if (used) this.restore();
        } else if (!used) {
          used = this.view.keyDown(k); // keys the folder or Notepad doesn't use still work the player
          if (this.view.menuIsOpen) this.raise(this.win);
        }
      }
      if (used) { e.preventDefault(); this.redraw(); }
    });
  }

  /** Control (Command on a Mac) shortcuts from the Mac app's menu bar that browsers let a page have. */
  private shortcut(key: string, dryRun = false): boolean {
    const m = this.model;
    if (dryRun) return ['o', 'e', 'p', '.', 'k'].includes(key); // a held key: claim it, don't repeat it
    switch (key) {
      case 'o': this.openFile(); return true;
      case 'e': this.exportWAV(); return true;
      case 'p': if (m.midi) m.togglePlay(); return true;
      case '.': m.stop(); return true;
      case 'k': m.setCheapSpeakers(!m.cheapSpeakers); return true;
    }
    return false;
  }

  // Files

  private bindDrop() {
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    document.addEventListener('dragenter', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dragDepth++;
      this.view.closeMenu();
      this.view.dropHover = true;
      this.redraw();
    });
    document.addEventListener('dragover', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'copy';
    });
    document.addEventListener('dragleave', e => {
      if (!hasFiles(e)) return;
      if (--this.dragDepth <= 0) { this.dragDepth = 0; this.view.dropHover = false; this.redraw(); }
    });
    document.addEventListener('drop', e => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      this.dragDepth = 0;
      this.view.dropHover = false;
      // E.g. the sound font prompt that asked for this drop. The progress box stays: it closes by
      // itself once a font is in use, and if loading fails it offers Try Again.
      if (this.dialog?.d.kind !== 'ProgressDialog') this.dialog?.d.onClose(null);
      this.openFiles([...(e.dataTransfer?.files ?? [])]);
    });
  }

  private pickedFile(input: HTMLInputElement) {
    const files = [...(input.files ?? [])];
    input.value = ''; // picking the same file again still fires 'change'
    this.openFiles(files);
  }

  /** Adopts the first sound font, then opens the first MIDI file (both can come in one drop). For
   *  each kind, the latest call wins. */
  async openFiles(files: File[]) {
    const m = this.model;
    const midi = files.find(f => MIDI_EXTENSIONS.includes(extension(f.name)));
    const font = files.find(f => SOUND_FONT_EXTENSIONS.includes(extension(f.name)));
    if (this.minimized) this.restore();
    if (midi) this.raise(this.win);
    if (!midi && !font) {
      if (files.length) m.flash(`${files[0].name} isn't a MIDI file (.MID, .MIDI, .RMI or .KAR)`, 8);
      this.redraw();
      return;
    }
    const seq = midi ? ++this.openSeq : this.openSeq;
    if (midi) m.supersedeOpen(); // a file still being read from an earlier drop mustn't win
    const fail = (f: File, e: unknown) => m.flash(`Can't open ${f.name}: ${e instanceof Error ? e.message : e}`, 8);
    let fontNews: (() => void) | null = null; // a font problem, shown again once the song is open
    const fseq = font ? ++this.fontSeq : this.fontSeq;
    if (font) {
      try {
        m.flash(`Reading ${font.name}...`, 60);
        const bytes = new Uint8Array(await font.arrayBuffer());
        if (fseq === this.fontSeq) {
          const { stored } = await m.adoptSoundFont(font.name, bytes);
          if (stored) keepStorage();
          if (!stored) fontNews = () => m.flash(`Using ${font.name} for this visit: the browser wouldn't store it`, 8);
          // The prompt that asked for it may still be up (it was picked while the file was read).
          if (this.fontPrompt) this.fontPrompt.onClose(null);
        }
      } catch (e) {
        if (fseq === this.fontSeq) { fail(font, e); fontNews = () => fail(font, e); }
      }
    }
    if (midi) {
      try {
        const bytes = new Uint8Array(await midi.arrayBuffer());
        if (seq === this.openSeq) await m.open(midi.name, bytes);
      } catch (e) {
        if (seq === this.openSeq) fail(midi, e);
      }
      // Restore the sound font notice after opening the song.
      if (fontNews && fseq === this.fontSeq) fontNews();
    }
    this.redraw();
  }
}

/** iPhones and iPads grey out files whose type they don't know (.sf2, .rmi), so there the picker
 *  shows everything and the file is checked after it's picked. */
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

function fileInput(extensions: string[]): HTMLInputElement {
  const input = Object.assign(document.createElement('input'), {
    type: 'file', accept: IOS ? '' : extensions.map(e => '.' + e).join(','), hidden: true,
  });
  document.body.append(input);
  return input;
}

const KEY_NAMES: Record<string, string> = {
  Escape: 'escape', ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'enter',
  F10: 'f10', Tab: 'tab', ' ': ' ', PageUp: 'pageup', PageDown: 'pagedown', Home: 'home', End: 'end',
};

/** The key the view understands: the character the keyboard layout types. With Alt, a Mac types
 *  other characters (Option+F is ƒ), so then the physical key stands in. */
export function translateKey(e: KeyboardEvent): Key | null {
  let key: string | null = KEY_NAMES[e.key] ?? null;
  if (key === null) {
    if (/^[\x21-\x7e]$/.test(e.key)) {
      key = e.key.toLowerCase();
    } else if (e.altKey) {
      if (e.code === 'Space') key = ' ';
      else key = (/^Key([A-Z])$/.exec(e.code)?.[1] ?? /^Digit(\d)$/.exec(e.code)?.[1])?.toLowerCase() ?? null;
    }
  }
  return key === null ? null : { key, alt: e.altKey, repeat: e.repeat };
}
