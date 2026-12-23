// Windows 3.1-style modal dialogs drawn in the same pixels as the main window: the About box
// (port of AboutDialog.swift), a message box with up to three buttons, and a progress box.
import type { MIDIFile } from '../core/midi';
import { IRect, Pal, PixelCanvas } from './canvas';
import { appIcon, button, caption, controlBox, mnemonic, twoLines, wrap } from './widgets';

/** A dialog the page shows over the window. Coordinates are in the dialog's bitmap. */
export interface Dialog {
  /** Which dialog this is, by a name that survives minification (the tests read it). */
  readonly kind: 'AboutDialog' | 'FileInfoDialog' | 'MessageBox' | 'ProgressDialog';
  readonly canvas: PixelCanvas;
  /** What it says, for screen readers. */
  readonly text: string;
  render(active: boolean): void;
  /** Returns 'drag' when the title bar was pressed (the page moves the dialog). */
  pointerDown(x: number, y: number): 'drag' | null;
  pointerMove(x: number, y: number): void;
  pointerUp(x: number, y: number): void;
  pointerCancel(): void;
  keyDown(key: string): boolean;
  /** Changes whenever it would draw differently on its own (the page redraws then). */
  signature?(): string;
  /** Called with the chosen button's index (or null for Esc / the control box). */
  onClose: (choice: number | null) => void;
}

const ABOUT_W = 304;
const TEXT_X = 52;

export function aboutContent(version: string): [string, boolean][] {
  return [
    ['RetroMIDI', true],
    [version, false],
    ['', false],
    ['Plays MIDI files the way old Windows PCs did.', false],
    ['', false],
    ['Windows 3.1: Yamaha OPL2 FM with the MSADLIB.DRV instrument patches.', false],
    ['Windows 95: Yamaha OPL3 FM with the Win9x FM driver patches.', false],
    ['Windows 98/XP: Microsoft GS Wavetable samples (GM.DLS).', false],
    ['Roland Sound Canvas: original SC-55 ROMs.', false],
    ['IBM PC speaker: one timer square wave through a 2.25-inch cone.', false],
    ['-', false],
    ['FM synthesis: libADLMIDI by Wohlstand', false],
    ['Sample playback: FluidSynth', false],
    ['88emu (gearmulator) by The Usual Suspects, with Nuked-SC55 by nukeykt', false],
    ['', false],
    ['Free software under the GNU GPL version 3. Source code and licenses: github.com/scpedicini/retro-midi', false],
  ];
}

/** Shared behaviour: a title bar with a control box, and push buttons. */
abstract class PixelDialog implements Dialog {
  abstract readonly kind: Dialog['kind'];
  abstract readonly canvas: PixelCanvas;
  onClose: (choice: number | null) => void = () => {};
  protected buttons: { label: string; rect: IRect }[] = [];
  protected words: string[] = [];
  /** The button Enter picks; Tab moves it, as in a Windows dialog. */
  protected focus = 0;

  get text() {
    const names = this.buttons.map(b => {
      const key = mnemonic(b.label);
      return b.label.replaceAll('&', '') + (key ? ` (${key.toUpperCase()})` : '');
    });
    return [...this.words, `Buttons: ${names.join(', ')}. Tab moves between them; Enter picks `
      + `${names[this.focus]}, Escape cancels.`].join(' ');
  }
  protected pressed: number | null = null;
  protected pressedInside = false;

  abstract render(active: boolean): void;

  protected drawFrame(title: string, active: boolean) {
    const c = this.canvas, w = c.width, h = c.height;
    c.fill(0, 0, w, h, Pal.white);
    c.frame(new IRect(0, 0, w, h), Pal.black);
    // Title bar: control box and caption (dialogs have no minimize/maximize).
    controlBox(c, 1, 1, false);
    c.vline(19, 1, 18, Pal.black);
    caption(c, new IRect(20, 1, w - 21, 18), title, active);
    c.hline(1, w - 2, 19, Pal.black);
  }

  protected drawButtons() {
    this.buttons.forEach((b, i) => button(this.canvas, b.rect, b.label, this.pressed === i && this.pressedInside, i === this.focus));
  }

  private buttonAt(x: number, y: number) {
    const i = this.buttons.findIndex(b => b.rect.contains(x, y));
    return i >= 0 ? i : null;
  }

  pointerDown(x: number, y: number): 'drag' | null {
    const b = this.buttonAt(x, y);
    if (b !== null) { this.pressed = b; this.pressedInside = true; return null; }
    if (new IRect(1, 1, 18, 18).contains(x, y)) { this.onClose(null); return null; }
    if (new IRect(20, 1, this.canvas.width - 21, 18).contains(x, y)) return 'drag';
    return null;
  }

  pointerMove(x: number, y: number) {
    if (this.pressed !== null) this.pressedInside = this.buttonAt(x, y) === this.pressed;
  }

  pointerUp(x: number, y: number) {
    const p = this.pressed;
    this.pressed = null;
    this.pressedInside = false;
    if (p !== null && this.buttonAt(x, y) === p) this.onClose(p);
  }

  pointerCancel() {
    this.pressed = null;
    this.pressedInside = false;
  }

  keyDown(key: string): boolean {
    if (key === 'tab' || key === 'shift+tab') {
      const n = this.buttons.length;
      this.focus = (this.focus + (key === 'tab' ? 1 : n - 1)) % n;
    } else if (key === 'enter') this.onClose(this.focus);
    else if (key === 'escape') this.onClose(null);
    else {
      const i = this.buttons.findIndex(b => mnemonic(b.label) === key);
      if (i >= 0) this.onClose(i);
    }
    return true; // modal: every key belongs to the dialog
  }
}

export class AboutDialog extends PixelDialog {
  readonly kind = 'AboutDialog';
  readonly canvas: PixelCanvas;
  private lines: [string, boolean][] = [];

  constructor(version: string) {
    super();
    const probe = new PixelCanvas(1, 1);
    this.words = aboutContent(version).map(([t]) => t).filter(t => t && t !== '-');
    for (const [text, bold] of aboutContent(version)) {
      if (text === '' || text === '-') { this.lines.push([text, bold]); continue; }
      for (const line of wrap(probe, text, ABOUT_W - 52 - 14)) this.lines.push([line, bold]);
    }
    const textH = this.lines.reduce((s, [t]) => s + (t === '-' ? 9 : t === '' ? 6 : 12), 0);
    const h = 20 + 12 + textH + 14 + 24 + 10;
    this.canvas = new PixelCanvas(ABOUT_W, h);
    this.buttons = [{ label: 'OK', rect: new IRect((ABOUT_W - 64) >> 1, h - 10 - 24, 64, 24) }];
  }

  render(active: boolean) {
    const c = this.canvas, w = ABOUT_W;
    this.drawFrame('About RetroMIDI', active);
    appIcon(c, 12, 30);
    let y = 32;
    for (const [text, bold] of this.lines) {
      if (text === '-') {
        c.hline(TEXT_X, w - 14, y + 4, Pal.black);
        y += 9;
      } else if (text === '') {
        y += 6;
      } else {
        c.text(text, TEXT_X, y, Pal.black, bold);
        y += 12;
      }
    }
    this.drawButtons();
  }

  keyDown(key: string): boolean {
    if (key === ' ' || key === 'o') { this.onClose(0); return true; } // Space and O also close it, as on the Mac
    return super.keyDown(key);
  }
}

export class FileInfoDialog extends PixelDialog {
  readonly kind = 'FileInfoDialog';
  readonly canvas: PixelCanvas;
  private rows: { label: string; lines: string[] }[] = [];

  constructor(file: string, midi: MIDIFile) {
    super();
    const probe = new PixelCanvas(1, 1), w = 304;
    const add = (label: string, value?: string) => {
      if (!value) return;
      this.words.push(`${label}: ${value}`);
      this.rows.push({ label, lines: twoLines(probe, value, w - 86) });
    };
    const info = midi.metadata;
    add('File', file);
    add('Title', info.title);
    add('Composer', info.composer);
    add('Author', info.author);
    add('Artist', info.artist);
    add('Copyright', info.copyright);
    const n = midi.tracks.length;
    add('Format', `MIDI type ${midi.format}, ${n} ${n === 1 ? 'track' : 'tracks'}`);
    const h = 74 + this.rows.reduce((sum, row) => sum + row.lines.length * 12 + 4, 0);
    this.canvas = new PixelCanvas(w, h);
    this.buttons = [{ label: 'OK', rect: new IRect((w - 64) >> 1, h - 34, 64, 24) }];
  }

  render(active: boolean) {
    this.drawFrame('File Info', active);
    let y = 31;
    for (const { label, lines } of this.rows) {
      this.canvas.text(label + ':', 12, y, Pal.black, true);
      for (const line of lines) {
        this.canvas.text(line, 74, y, Pal.black);
        y += 12;
      }
      y += 4;
    }
    this.drawButtons();
  }
}

/** A message with a bold first line and up to three buttons; the first is the default. */
export class MessageBox extends PixelDialog {
  readonly kind: Dialog['kind'] = 'MessageBox';
  readonly canvas: PixelCanvas;
  private lines: [string, boolean][] = [];
  private static readonly W = 304;
  /** Where the text ends, and where anything a subclass adds (`extra` pixels high) goes. */
  protected textBottom: number;

  constructor(private title: string, heading: string, body: string, labels: string[], extra = 0) {
    super();
    const w = MessageBox.W, probe = new PixelCanvas(1, 1);
    this.words = [heading + '.', body];
    this.lines.push(...wrap(probe, heading, w - TEXT_X - 14).map((l): [string, boolean] => [l, true]));
    this.lines.push(['', false]);
    this.lines.push(...wrap(probe, body, w - TEXT_X - 14).map((l): [string, boolean] => [l, false]));
    const textH = this.lines.reduce((s, [t]) => s + (t === '' ? 6 : 12), 0);
    this.textBottom = 32 + Math.max(textH, 32);
    const h = this.textBottom + extra + 14 + 24 + 10;
    this.canvas = new PixelCanvas(w, h);
    const widths = labels.map(l => Math.max(64, probe.textWidth(l.replaceAll('&', '')) + 16));
    const gap = 8, total = widths.reduce((a, b) => a + b, 0) + gap * (labels.length - 1);
    let x = (w - total) >> 1;
    this.buttons = labels.map((label, i) => {
      const rect = new IRect(x, h - 10 - 24, widths[i], 24);
      x += widths[i] + gap;
      return { label, rect };
    });
  }

  render(active: boolean) {
    const c = this.canvas;
    this.drawFrame(this.title, active);
    appIcon(c, 12, 30);
    let y = 32;
    for (const [text, bold] of this.lines) {
      if (text === '') { y += 6; continue; }
      c.text(text, TEXT_X, y, Pal.black, bold);
      y += 12;
    }
    this.drawButtons();
  }
}

/** A message box with a progress gauge, like Windows 3.1 Setup's: a navy bar filling a white one,
 *  with the percentage in the middle drawn white where the bar has reached it. Its one button
 *  closes it; whatever it shows carries on. */
export class ProgressDialog extends MessageBox {
  readonly kind = 'ProgressDialog';
  private static readonly BAR_H = 18;

  /** `read` gives the progress now: bytes so far and the size if known (null: finished). */
  constructor(title: string, heading: string, body: string, label: string,
    private read: () => { received: number; total: number | null } | null) {
    super(title, heading, body, [label], 8 + ProgressDialog.BAR_H);
  }

  /** "45%", or the amount so far when the size isn't known. */
  private progressText(): string {
    const p = this.read();
    if (!p) return '100%';
    if (p.total) return `${Math.min(100, Math.floor((p.received * 100) / p.total))}%`;
    return `${(p.received / 1048576).toFixed(1)} MB`;
  }

  private fraction(): number {
    const p = this.read();
    if (!p) return 1;
    return p.total ? Math.min(1, p.received / p.total) : 0;
  }

  get text() { return `${super.text} ${this.progressText()} loaded.`; }

  signature() { return `${this.progressText()}|${Math.round(this.fraction() * 1000)}`; }

  render(active: boolean) {
    super.render(active);
    const c = this.canvas, x = 52, y = this.textBottom + 8, w = c.width - x - 14, h = ProgressDialog.BAR_H;
    c.frame(new IRect(x, y, w, h), Pal.black);
    c.fill(x + 1, y + 1, w - 2, h - 2, Pal.white);
    const label = this.progressText();
    c.text(label, x + ((w - c.textWidth(label)) >> 1), y + ((h - 12) >> 1) + 1, Pal.black);
    // The filled part: navy, with the text in it turned white.
    const filled = Math.round((w - 2) * this.fraction());
    for (let yy = y + 1; yy < y + h - 1; yy++) {
      for (let xx = x + 1; xx < x + 1 + filled; xx++) {
        const i = yy * c.width + xx;
        c.pixels[i] = c.pixels[i] === Pal.black ? Pal.white : Pal.navy;
      }
    }
  }
}
