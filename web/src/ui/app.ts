// The page: a Windows 3.1 desktop holding the RetroMIDI window. Everything is drawn into one
// canvas the size of the viewport in device pixels, with each bitmap scaled by a whole number of
// device pixels at a whole-pixel position, so nothing is ever blurred, at any devicePixelRatio.
// This file turns browser events into the view's pixel events and does what a web page does
// instead of the Mac's panels (file pickers, downloads).
import { Profile } from '../core/profile';
import type { PlayerModel } from '../model';
import { settings } from '../store/settings';
import { DOWNLOAD_PAGE, keepStorage } from '../store/soundfont';
import { Pal, PixelCanvas } from './canvas';
import { AboutDialog, type Dialog, MessageBox, ProgressDialog } from './dialogs';
import { H, type Host, type Key, MIDI_EXTENSIONS, PixelView, W } from './view';
import { appIcon } from './widgets';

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

/** Who gets a pointer's events from its press to its release. */
type Grab =
  | { kind: 'window' | 'dialog'; id: number }
  | { kind: 'icon'; id: number; touch: boolean }
  | { kind: 'drag'; id: number; layer: Layer; dx: number; dy: number };

export class App implements Host {
  readonly view: PixelView;
  readonly screen = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private status = document.createElement('div'); // the status bar, for screen readers
  private win: Layer;
  private icon: Layer;
  private iconSelected = false;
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

    const s = this.screen;
    s.className = 'screen';
    s.tabIndex = 0;
    s.setAttribute('role', 'application');
    s.setAttribute('aria-label', 'RetroMIDI, a MIDI player. Space plays and pauses, Control+period stops, 1, 2 and 3 '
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

  get active() { return this.dialog === null; }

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
    this.redraw();
  }

  private restore() {
    this.minimized = false;
    this.win.hidden = false;
    this.icon.hidden = true;
    this.redraw();
  }

  beginDrag() { this.startDrag(this.win); }

  openFile() { this.openInput.click(); }

  locateSoundFont() { this.fontInput.click(); }

  showAbout() { this.showDialog(new AboutDialog(this.version), () => {}); }

  chooseProfile(p: Profile) {
    const m = this.model;
    // Retry a failed download before switching, so the song waits for it instead of stopping.
    if (p === Profile.Win98 && !m.soundFont && m.canFetchFont) m.fetchSoundFont();
    m.setProfile(p);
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

  // Dialogs

  private showDialog(d: Dialog, done: (choice: number | null) => void) {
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
    const ref = this.minimized ? null : this.win;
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
    this.icon.x = Math.round(8 * devicePixelRatio);
    this.icon.y = this.devH - this.icon.h - Math.round(8 * devicePixelRatio);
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
    if (this.signature() !== this.lastSignature) this.redraw();
  }

  private signature() { return `${this.view.signature()}|${this.dialog?.d.signature?.() ?? ''}`; }

  redraw() {
    this.lastSignature = this.signature();
    const c = this.ctx;
    c.imageSmoothingEnabled = false;
    c.fillStyle = TEAL;
    c.fillRect(0, 0, this.devW, this.devH);
    const layers: Layer[] = [];
    if (this.minimized) { this.drawIcon(); layers.push(this.icon); }
    else { this.view.render(); layers.push(this.win); }
    if (this.dialog) { this.dialog.d.render(true); layers.push(this.dialog.layer); }
    for (const l of layers) {
      l.update();
      c.drawImage(l.src, l.x, l.y, l.w, l.h);
    }
    const line = this.dialog?.d.text ?? this.notice ?? this.view.statusLine;
    if (this.status.textContent !== line) this.status.textContent = line;
  }

  private drawIcon() {
    const c = this.icon.bitmap, label = 'RetroMIDI';
    c.fill(0, 0, c.width, c.height, Pal.teal);
    appIcon(c, (c.width - 32) >> 1, 0);
    const tw = c.textWidth(label), lx = (c.width - tw) >> 1;
    if (this.iconSelected) c.fill(lx - 2, 35, tw + 4, 13, Pal.navy);
    c.text(label, lx, 36, Pal.white);
  }

  // Pointer

  private device(e: { clientX: number; clientY: number }): [number, number] {
    const r = this.screen.getBoundingClientRect();
    return [((e.clientX - r.left) * this.devW) / r.width, ((e.clientY - r.top) * this.devH) / r.height];
  }

  private startDrag(layer: Layer) {
    // Completed with the pointer's position by the pointerdown handler that led here.
    this.grab = { kind: 'drag', id: -1, layer, dx: NaN, dy: NaN };
  }

  /** Ends whatever a pointer was doing, without acting on it. */
  private cancelPointer() {
    if (this.grab?.kind === 'window') this.view.pointerCancel();
    if (this.grab?.kind === 'dialog') this.dialog?.d.pointerCancel();
    this.grab = null;
  }

  /** A second press in the same place soon after is a double-click. */
  private clicks(target: string, x: number, y: number): number {
    const now = performance.now(), last = this.lastDown;
    const double = target === last.target && now - last.t < 500 && Math.abs(x - last.x) < 4 && Math.abs(y - last.y) < 4;
    this.lastDown = { t: double ? 0 : now, x, y, target };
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
      if (this.dialog) {
        const { d, layer } = this.dialog;
        if (!layer.contains(dx, dy)) return; // modal
        s.setPointerCapture(id);
        const [x, y] = layer.local(dx, dy);
        this.grab = { kind: 'dialog', id };
        if (d.pointerDown(x, y) === 'drag') this.startDrag(layer);
      } else if (this.win.contains(dx, dy)) {
        s.setPointerCapture(id);
        const [x, y] = this.win.local(dx, dy);
        this.grab = { kind: 'window', id };
        this.view.pointerDown(x, y, this.clicks(`window:${this.view.hitAt(x, y)}`, x, y));
      } else if (this.icon.contains(dx, dy)) {
        s.setPointerCapture(id);
        const touch = e.pointerType !== 'mouse';
        this.grab = { kind: 'icon', id, touch };
        // A double-click restores, as in Windows; on a touch screen, a tap does (on release).
        const [x, y] = this.icon.local(dx, dy);
        if (!touch && this.clicks('icon', x, y) >= 2) this.restore();
        else this.iconSelected = true;
      } else {
        this.view.closeMenu(); // a click on the desktop closes a menu and deselects the icon
        this.iconSelected = false;
        this.lastDown.target = 'desktop';
      }
      const pending = this.grab as Grab | null; // startDrag may have set it meanwhile
      if (pending?.kind === 'drag' && pending.id === -1) {
        this.grab = { ...pending, id, dx: dx - pending.layer.x, dy: dy - pending.layer.y };
      }
      this.redraw();
    });
    s.addEventListener('pointermove', e => {
      const [dx, dy] = this.device(e), g = this.grab;
      if (g && g.id !== e.pointerId) return;
      if (g?.kind === 'drag') {
        g.layer.x = dx - g.dx;
        g.layer.y = dy - g.dy;
        this.clamp(g.layer);
        this.redraw();
        return;
      }
      if (g?.kind === 'dialog' && this.dialog) {
        this.dialog.d.pointerMove(...this.dialog.layer.local(dx, dy));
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
      else if (g.kind === 'icon' && g.touch && this.icon.contains(dx, dy)) this.restore();
      this.redraw();
    };
    s.addEventListener('pointerup', release);
    s.addEventListener('pointercancel', e => {
      if (this.grab?.id === e.pointerId) { this.cancelPointer(); this.redraw(); }
    });
    s.addEventListener('lostpointercapture', e => {
      if (this.grab?.id === e.pointerId) { this.cancelPointer(); this.redraw(); }
    });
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
        } else if (this.minimized) {
          used = k.key === 'enter' || k.key === ' ';
          if (used) this.restore();
        } else {
          used = this.view.keyDown(k);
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
      // Opening the song replaced the font's message; it matters more than the level check.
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
  F10: 'f10', Tab: 'tab', ' ': ' ',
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
