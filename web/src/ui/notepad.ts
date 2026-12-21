// Windows 3.1 Notepad, showing a text file from an album (it can't edit, so most of its menus are
// grayed). Text is drawn in a fixed-width DOS font, so an .NFO file's block art lines up. Without
// word wrap, like Notepad, it scrolls both ways. A file that comes in narrower layouts too is
// shown in the widest one the window has room for. Coordinates are in the window's bitmap.
import type { Doc } from '../samples';
import { IRect, Pal, PixelCanvas } from './canvas';
import { BAR_H, BAR_Y, type MenuID, Menus } from './menus';
import { CELL_H, CELL_W, drawCells } from './oem';
import type { Key } from './view';
import { caption, controlBox, type MenuEntry, sideButton, titleButton } from './widgets';

export type NotepadAction = 'drag' | 'close' | 'minimize' | 'maximize' | 'about' | null;
type Arrow = 'up' | 'down' | 'left' | 'right';
type Button = 'minimize' | 'maximize' | Arrow;

const TOP = BAR_Y + BAR_H + 1; // the text's first row of pixels, below the menu bar's line
const PAD_X = 3, PAD_Y = 1;
const COLUMNS = 80, ROWS = 25; // what the window shows at its normal size, like a DOS screen
const STEP_COLS = 4, WHEEL_ROWS = 3;
const SEPARATOR: MenuEntry = { title: '', separator: true };
const ARROWS: Record<Arrow, [number, number]> = { up: [-1, 0], down: [1, 0], left: [0, -STEP_COLS], right: [0, STEP_COLS] };

/** The file's lines, one character per cell: line endings of any kind, tabs to every 8th column. */
export function cells(text: string): string[][] {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines.map(line => {
    const out: string[] = [];
    for (const ch of line) {
      if (ch === '\t') do out.push(' '); while (out.length % 8);
      else out.push(ch);
    }
    return out;
  });
}

/** Where a scroll bar's thumb is along its track, if there's anywhere to scroll. */
function thumbOf(track: number, page: number, max: number, pos: number) {
  if (max <= 0 || track < 12) return null;
  const size = Math.max(8, Math.floor(track * page / (page + max)));
  return { at: Math.round((track - size) * pos / max), size, travel: track - size };
}

export class NotepadWindow {
  canvas = new PixelCanvas(1, 1);
  readonly title: string;
  /** The file's layouts, widest first, and the one shown. */
  private layouts: { lines: string[][]; width: number }[];
  private layout: { lines: string[][]; width: number };
  readonly normalWidth = 1 + PAD_X + COLUMNS * CELL_W + 2 + 17;
  readonly normalHeight = TOP + PAD_Y + ROWS * CELL_H + 17;
  maximized = false;
  /** The first line and column shown. */
  row = 0;
  col = 0;
  private readable: string;
  private pressed: Button | null = null;
  private pressedInside = false;
  private repeatAt = 0;
  private thumbDrag: { vertical: boolean; offset: number } | null = null;
  private pan: { x: number; y: number; row: number; col: number } | null = null;
  private result: NotepadAction = null;
  private menus = new Menus(['&File', '&Edit', '&Search', '&Help'], id => this.entries(id));

  constructor(readonly doc: Doc) {
    this.title = 'Notepad - ' + doc.name;
    this.layouts = [doc.text, ...doc.narrower ?? []].map(text => {
      const lines = cells(text);
      return { lines, width: Math.max(0, ...lines.map(l => l.length)) }; // the longest line, in characters
    }).sort((a, b) => b.width - a.width);
    this.layout = this.layouts[0];
    // For screen readers: the words, without the art, rules and dot leaders.
    this.readable = cells(doc.text)
      .map(l => l.join('').replace(/[^\x20-\x7e]+/g, ' ').replace(/[.\-_=*+#]{3,}/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(l => /[a-z0-9]/i.test(l)).join(' ');
  }

  resize(width: number, height: number) {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas = new PixelCanvas(width, height);
    // The widest layout that needs no sideways scrolling; failing that, the narrowest.
    const fits = this.layouts.find(l => l.width <= this.cols) ?? this.layouts.at(-1)!;
    if (fits !== this.layout) {
      const read = this.row / Math.max(1, this.layout.lines.length); // keep the reader's place, roughly
      this.layout = fits;
      this.row = Math.round(read * fits.lines.length);
      this.col = 0;
    }
    this.scrollBy(0, 0);
  }

  /** How wide the window should be on a desktop `room` pixels wide. It shows the widest layout
   *  the desktop has room for: the first at 80 columns, a narrower one with a couple of columns
   *  to spare each side. It leaves `margin` pixels of desktop showing unless the layout needs them. */
  widthIn(room: number, margin: number) {
    const need = (columns: number) => this.normalWidth + (columns - COLUMNS) * CELL_W;
    const i = this.layouts.findIndex(l => need(l.width) <= room);
    if (i < 0) return room; // nothing fits: all of it, and the text scrolls sideways
    const least = need(this.layouts[i].width), most = i ? need(this.layouts[i].width + 4) : this.normalWidth;
    return Math.min(most, Math.max(least, room - margin));
  }

  get lines() { return this.layout.lines; }
  /** How many columns the layout shown needs. */
  get columns() { return this.layout.width; }

  get menuIsOpen() { return this.menus.isOpen; }

  get text() {
    return `${this.title}. ${this.readable} The arrow keys, Page Up and Page Down scroll; Escape closes Notepad.`;
  }

  // Layout

  private get area() { return new IRect(1, TOP, this.canvas.width - 18, this.canvas.height - TOP - 17); }
  private get rows() { return Math.max(1, Math.floor((this.area.h - PAD_Y) / CELL_H)); }
  private get cols() { return Math.max(1, Math.floor((this.area.w - PAD_X) / CELL_W)); }
  private get maxRow() { return Math.max(0, this.lines.length - this.rows); }
  /** A file laid out for more than one width is centred where the window has columns to spare. */
  private get indent() { return this.layouts.length > 1 ? Math.max(0, (this.cols - this.layout.width) >> 1) : 0; }
  private get maxCol() { return Math.max(0, this.layout.width - this.cols); }

  /** The scroll bars' tracks (between their arrow buttons) and thumbs. */
  private get bars() {
    const { width: w, height: h } = this.canvas;
    return {
      v: { start: TOP + 16, length: h - TOP - 49, thumb: thumbOf(h - TOP - 49, this.rows, this.maxRow, this.row) },
      h: { start: 17, length: w - 50, thumb: thumbOf(w - 50, this.cols, this.maxCol, this.col) },
    };
  }

  private buttons(): [Button, IRect][] {
    const { width: w, height: h } = this.canvas;
    return [
      ['minimize', new IRect(w - 38, 1, 18, 18)], ['maximize', new IRect(w - 19, 1, 18, 18)],
      ['up', new IRect(w - 16, TOP, 15, 16)], ['down', new IRect(w - 16, h - 33, 15, 16)],
      ['left', new IRect(1, h - 16, 16, 15)], ['right', new IRect(w - 33, h - 16, 16, 15)],
    ];
  }

  scrollBy(rows: number, cols: number) {
    this.row = Math.max(0, Math.min(this.maxRow, this.row + rows));
    this.col = Math.max(0, Math.min(this.maxCol, this.col + cols));
  }

  /** One mouse-wheel notch each way (-1, 0 or 1). */
  wheel(dx: number, dy: number) { this.scrollBy(dy * WHEEL_ROWS, dx * STEP_COLS); }

  /** Called many times a second: a scroll arrow held down keeps scrolling. Returns whether it did. */
  tick(now: number): boolean {
    const p = this.pressed;
    if (!p || !this.pressedInside || !(p in ARROWS) || now < this.repeatAt) return false;
    this.repeatAt = now + 50;
    this.scrollBy(...ARROWS[p as Arrow]);
    return true;
  }

  // Drawing

  render(active: boolean) {
    const c = this.canvas, w = c.width, h = c.height;
    c.fill(0, 0, w, h, Pal.white);
    c.frame(new IRect(0, 0, w, h), Pal.black);
    controlBox(c, 1, 1, this.menus.controlOpen);
    c.vline(19, 1, 18, Pal.black);
    caption(c, new IRect(20, 1, w - 59, 18), this.title, active);
    c.vline(w - 39, 1, 18, Pal.black);
    c.vline(w - 20, 1, 18, Pal.black);
    c.hline(1, w - 2, 19, Pal.black);
    this.menus.drawBar(c);
    c.hline(1, w - 2, TOP - 1, Pal.black);

    const area = this.area, x = area.x + PAD_X + this.indent * CELL_W;
    for (let r = 0; r <= this.rows; r++) { // one more: a part of a line may show at the bottom
      const line = this.lines[this.row + r];
      if (line) drawCells(c, line.slice(this.col), x, area.y + PAD_Y + r * CELL_H, Pal.black, area);
    }

    // Scroll bars, always there as in Notepad, with a thumb when there's more to see.
    const { v, h: hz } = this.bars;
    c.vline(w - 17, TOP, h - 2, Pal.black);
    c.hline(1, w - 2, h - 17, Pal.black);
    c.fill(w - 16, TOP, 15, h - TOP - 17, Pal.gray);
    c.fill(1, h - 16, w - 2, 15, Pal.gray);
    if (v.thumb) {
      c.fill(w - 16, v.start + v.thumb.at, 15, v.thumb.size, Pal.white);
      c.frame(new IRect(w - 16, v.start + v.thumb.at, 15, v.thumb.size), Pal.black);
    }
    if (hz.thumb) {
      c.fill(hz.start + hz.thumb.at, h - 16, hz.thumb.size, 15, Pal.white);
      c.frame(new IRect(hz.start + hz.thumb.at, h - 16, hz.thumb.size, 15), Pal.black);
    }
    for (const [key, r] of this.buttons()) {
      const down = this.pressed === key && this.pressedInside;
      if (key === 'left' || key === 'right') sideButton(c, r, key === 'left', down);
      else titleButton(c, r, key === 'maximize' || key === 'up', down, key === 'maximize' && this.maximized);
    }
    this.menus.drawOpen(c);
  }

  // Menus. Notepad's own, with what a viewer can't do grayed.

  private entries(id: MenuID): MenuEntry[] {
    const off = (title: string): MenuEntry => ({ title, enabled: false });
    const act = (title: string, result: NotepadAction, enabled = true): MenuEntry =>
      ({ title, enabled, action: () => { this.result = result; } });
    switch (id) {
      case 'control':
        return [act('&Restore', 'maximize', this.maximized), act('Mi&nimize', 'minimize'),
          act('Ma&ximize', 'maximize', !this.maximized), SEPARATOR, act('&Close', 'close')];
      case 0:
        return [off('&New'), off('&Open...'), off('&Save'), off('Save &As...'), off('&Print'), SEPARATOR, act('E&xit', 'close')];
      case 1:
        return [off('&Undo'), SEPARATOR, off('Cu&t'), off('&Copy'), off('&Paste'), off('De&lete'), SEPARATOR,
          off('Select &All'), off('Time/&Date'), SEPARATOR, off('&Word Wrap')];
      case 2:
        return [off('&Find...'), off('Find &Next')];
      default:
        return [act('&About Notepad...', 'about')];
    }
  }

  /** What a menu choice asked for, once. */
  private take(): NotepadAction {
    const r = this.result;
    this.result = null;
    return r;
  }

  // Pointer

  pointerDown(x: number, y: number, clicks: number, touch: boolean): NotepadAction {
    const { width: w, height: h } = this.canvas;
    if (clicks >= 2 && new IRect(1, 1, 18, 18).contains(x, y)) { this.menus.close(); return 'close'; }
    if (this.menus.pointerDown(x, y)) return null;
    for (const [key, r] of this.buttons()) {
      if (!r.contains(x, y)) continue;
      this.pressed = key;
      this.pressedInside = true;
      if (key in ARROWS) {
        this.scrollBy(...ARROWS[key as Arrow]);
        this.repeatAt = performance.now() + 350;
      }
      return null;
    }
    if (new IRect(20, 1, w - 59, 18).contains(x, y)) {
      if (clicks >= 2) return 'maximize';
      return this.maximized ? null : 'drag';
    }
    const { v, h: hz } = this.bars;
    if (x >= w - 16 && x < w - 1 && y >= v.start && y < v.start + v.length) {
      this.pressTrack(true, y - v.start, v.thumb);
    } else if (y >= h - 16 && y < h - 1 && x >= hz.start && x < hz.start + hz.length) {
      this.pressTrack(false, x - hz.start, hz.thumb);
    } else if (touch && this.area.contains(x, y)) {
      this.pan = { x, y, row: this.row, col: this.col }; // a finger drags the page
    }
    return null;
  }

  /** A press on a scroll bar's track, `at` pixels along it: beside the thumb pages, on it drags. */
  private pressTrack(vertical: boolean, at: number, thumb: ReturnType<typeof thumbOf>) {
    if (!thumb) return;
    const page = vertical ? [this.rows - 1, 0] : [0, this.cols - 1];
    if (at < thumb.at) this.scrollBy(-page[0], -page[1]);
    else if (at >= thumb.at + thumb.size) this.scrollBy(page[0], page[1]);
    else this.thumbDrag = { vertical, offset: at - thumb.at };
  }

  pointerMove(x: number, y: number) {
    this.menus.pointerMove(x, y);
    const d = this.thumbDrag, { v, h } = this.bars;
    if (d?.vertical && v.thumb?.travel) {
      this.scrollBy(Math.round((y - v.start - d.offset) * this.maxRow / v.thumb.travel) - this.row, 0);
    } else if (d && !d.vertical && h.thumb?.travel) {
      this.scrollBy(0, Math.round((x - h.start - d.offset) * this.maxCol / h.thumb.travel) - this.col);
    }
    if (this.pan) {
      const p = this.pan;
      this.scrollBy(p.row - Math.round((y - p.y) / CELL_H) - this.row, p.col - Math.round((x - p.x) / CELL_W) - this.col);
    }
    this.pressedInside = this.buttons().some(([k, r]) => this.pressed === k && r.contains(x, y));
  }

  pointerUp(x: number, y: number): NotepadAction {
    this.menus.pointerUp(x, y);
    const p = this.pressed;
    this.pressed = this.thumbDrag = this.pan = null;
    if ((p === 'minimize' || p === 'maximize') && this.buttons().some(([k, r]) => k === p && r.contains(x, y))) {
      return p;
    }
    return this.take();
  }

  pointerCancel() {
    this.pressed = this.thumbDrag = this.pan = null;
    this.menus.close();
  }

  // Keyboard. Returns false for a key Notepad has no use for.

  keyDown(k: Key): NotepadAction | false {
    if (this.menus.keyDown(k)) return this.take();
    if (k.alt) return false;
    switch (k.key) {
      case 'up': this.scrollBy(-1, 0); break;
      case 'down': this.scrollBy(1, 0); break;
      case 'left': this.scrollBy(0, -STEP_COLS); break;
      case 'right': this.scrollBy(0, STEP_COLS); break;
      case 'pageup': this.scrollBy(1 - this.rows, 0); break;
      case 'pagedown': this.scrollBy(this.rows - 1, 0); break;
      case 'home': this.scrollBy(-this.row, -this.col); break;
      case 'end': this.scrollBy(this.maxRow, -this.col); break;
      case 'escape': return 'close';
      default: return false;
    }
    return null;
  }
}

/** Notepad's icon (32x32), shown on the desktop while it's minimized: a spiral-bound pad. */
export function notepadIcon(c: PixelCanvas, x: number, y: number) {
  c.sprite(ICON_ROWS, x, y, { '#': Pal.black, w: Pal.white, g: Pal.gray, d: Pal.dark, n: Pal.navy });
}

const ICON_ROWS = [
  '................................',
  '................................',
  '.......#..#..#..#..#..#..#......',
  '......#g##g##g##g##g##g##g#.....',
  '.....##g##g##g##g##g##g##g##....',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwnnnnnnnnnnnnnnnnwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwnnnnnnnnnnnnnnnnnnw#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwnnnnnnnnnnnnnwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwnnnnnnnnnnnnnnnnnnw#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwnnnnnnnnnnnnnnnwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwnnnnnnnnnwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#wwwwwwwwwwwwwwwwwwwww#d...',
  '.....#######################d...',
  '......dddddddddddddddddddddddd..',
  '................................',
  '................................',
  '................................',
  '................................',
];
