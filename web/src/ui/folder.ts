// A Windows 3.1 Program Manager group. Coordinates are in the window's bitmap.
import type { SampleFolder } from '../samples';
import { IRect, Pal, PixelCanvas } from './canvas';
import { caption, controlBox, titleButton, twoLines } from './widgets';

const CELL_W = 80, CELL_H = 66, TOP = 27, PAD = 7;
export const ICON_W = 88, ICON_H = 62;

export type FolderAction = 'drag' | 'close' | 'maximize' | { open: number } | null;
type Button = 'minimize' | 'maximize' | 'up' | 'down';

export class FolderWindow {
  canvas = new PixelCanvas(1, 1);
  cols = 1;
  private rows = 1;
  private firstRow = 0;
  private thumbOffset: number | null = null;
  private labels: string[][];
  selected = 0;
  private pressed: Button | number | null = null;
  private pressedInside = false;
  menu = false;
  readonly title: string;
  readonly names: string[];
  readonly normalWidth: number;
  readonly normalHeight: number;
  maximized = false;

  /** A null album is the File menu's group of all albums. */
  constructor(readonly album: SampleFolder | null, albums: SampleFolder[]) {
    this.title = album?.title ?? 'Albums';
    this.names = album ? [...album.songs, ...album.docs ?? []].map(s => s.name) : albums.map(a => a.title);
    const n = this.names.length, cols = Math.min(n, n <= 6 ? 3 : 4);
    this.normalWidth = Math.max(168, Math.min(306, this.canvas.textWidth(this.title, true) + 71), 2 * PAD + cols * CELL_W);
    this.normalHeight = TOP + PAD + Math.min(5, Math.ceil(n / cols)) * CELL_H;
    this.labels = this.names.map(name => twoLines(this.canvas, name, CELL_W - 6));
  }

  resize(width: number, height: number) {
    if (this.canvas.width === width && this.canvas.height === height) return;
    this.canvas = new PixelCanvas(width, height);
    this.rows = Math.max(1, Math.floor((height - TOP - PAD) / CELL_H));
    this.cols = Math.max(1, Math.floor((width - 2 * PAD) / CELL_W));
    if (this.maxRow) this.cols = Math.max(1, Math.floor((width - 2 * PAD - 16) / CELL_W));
    this.reveal();
  }

  get text() {
    const what = this.album ? 'song' : 'album';
    const docs = this.album?.docs?.length ?? 0, n = this.names.length - docs;
    const texts = docs ? ` and ${docs} text file${docs === 1 ? '' : 's'}` : '';
    return `${this.title}: ${n} ${what}${n === 1 ? '' : 's'}${texts}. ${this.names[this.selected]} is selected. `
      + `The arrow keys choose a ${what}, Enter opens it, Escape closes the folder.`;
  }

  private get maxRow() { return Math.max(0, Math.ceil(this.names.length / this.cols) - this.rows); }

  private get thumb() {
    const track = Math.max(12, this.canvas.height - 55);
    const height = Math.max(12, Math.floor(track * this.rows / (this.rows + this.maxRow)));
    const travel = track - height;
    return { y: 37 + Math.round(travel * this.firstRow / this.maxRow), height, travel };
  }

  scroll(by: number) {
    this.firstRow = Math.max(0, Math.min(this.maxRow, this.firstRow + by));
  }

  private reveal() {
    const row = Math.floor(this.selected / this.cols);
    this.firstRow = Math.min(this.maxRow, row, Math.max(this.firstRow, row - this.rows + 1));
  }

  private get left() { return (this.canvas.width - (this.maxRow ? 16 : 0) - this.cols * CELL_W) >> 1; }

  itemAt(x: number, y: number): number | null {
    const col = Math.floor((x - this.left) / CELL_W), row = Math.floor((y - TOP) / CELL_H);
    if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) return null;
    const i = (row + this.firstRow) * this.cols + col;
    return i < this.names.length ? i : null;
  }

  private buttons(): [Button, IRect][] {
    const { width: w, height: h } = this.canvas;
    const buttons: [Button, IRect][] = [
      ['minimize', new IRect(w - 38, 1, 18, 18)], ['maximize', new IRect(w - 19, 1, 18, 18)],
    ];
    if (this.maxRow) buttons.push(['up', new IRect(w - 16, 20, 15, 16)], ['down', new IRect(w - 16, h - 17, 15, 16)]);
    return buttons;
  }

  render(active: boolean) {
    const c = this.canvas, w = c.width, h = c.height;
    c.fill(0, 0, w, h, Pal.white);
    c.frame(new IRect(0, 0, w, h), Pal.black);
    controlBox(c, 1, 1, this.menu);
    c.vline(19, 1, 18, Pal.black);
    caption(c, new IRect(20, 1, w - 59, 18), this.title, active);
    c.vline(w - 39, 1, 18, Pal.black);
    c.vline(w - 20, 1, 18, Pal.black);
    c.hline(1, w - 2, 19, Pal.black);
    if (this.maxRow) {
      c.vline(w - 17, 20, h - 2, Pal.black);
      c.fill(w - 16, 36, 15, h - 53, Pal.gray);
      const { y, height } = this.thumb;
      c.fill(w - 16, y, 15, height, Pal.white);
      c.frame(new IRect(w - 16, y, 15, height), Pal.black);
    }
    for (const [key, r] of this.buttons()) {
      const down = this.pressed === key && this.pressedInside;
      titleButton(c, r, key === 'maximize' || key === 'up', down, key === 'maximize' && this.maximized);
    }
    for (let j = 0; j < this.rows * this.cols; j++) {
      const i = this.firstRow * this.cols + j;
      if (i >= this.names.length) break;
      const x = this.left + (j % this.cols) * CELL_W + CELL_W / 2;
      const y = TOP + Math.floor(j / this.cols) * CELL_H;
      const icon = !this.album ? FOLDER_ROWS : i < this.album.songs.length ? DOC_ROWS : TEXT_ROWS;
      drawItem(c, x, y, this.labels[i], icon, active && i === this.selected, Pal.black);
    }
    if (this.menu) {
      c.fill(3, 21, 91, 34, Pal.dark);
      c.fill(1, 19, 91, 34, Pal.white);
      c.frame(new IRect(1, 19, 91, 34), Pal.black);
      c.text('Minimize', 14, 22, Pal.black);
      c.text(this.maximized ? 'Restore' : 'Maximize', 14, 37, Pal.black);
    }
  }

  pointerDown(x: number, y: number, clicks: number, touch: boolean): FolderAction {
    const control = new IRect(1, 1, 18, 18).contains(x, y);
    if (this.menu) {
      this.menu = false;
      if (new IRect(1, 19, 91, 34).contains(x, y)) return y < 36 ? 'close' : 'maximize';
      if (!control) return null;
    }
    if (control) {
      if (clicks >= 2) return 'close';
      this.menu = true;
      return null;
    }
    for (const [key, r] of this.buttons()) {
      if (r.contains(x, y)) { this.pressed = key; this.pressedInside = true; return null; }
    }
    if (new IRect(20, 1, this.canvas.width - 59, 18).contains(x, y)) {
      if (clicks >= 2) return 'maximize';
      return this.maximized ? null : 'drag';
    }
    if (this.maxRow && x >= this.canvas.width - 16 && y >= 36) {
      const thumb = this.thumb;
      if (y < thumb.y) this.scroll(-this.rows);
      else if (y >= thumb.y + thumb.height) this.scroll(this.rows);
      else this.thumbOffset = y - thumb.y;
      return null;
    }
    const i = this.itemAt(x, y);
    if (i === null) return null;
    this.selected = i;
    // Wait for release so even a second press can turn into a drag.
    if ((touch && !this.album) || clicks >= 2) this.pressed = i;
    return null;
  }

  pointerMove(x: number, y: number) {
    if (this.thumbOffset !== null && this.maxRow && this.thumb.travel) {
      const row = Math.round((y - this.thumbOffset - 37) * this.maxRow / this.thumb.travel);
      this.scroll(row - this.firstRow);
    }
    this.pressedInside = this.buttons().some(([k, r]) => this.pressed === k && r.contains(x, y));
  }

  pointerUp(x: number, y: number): FolderAction {
    this.thumbOffset = null;
    const p = this.pressed;
    this.pressed = null;
    if (typeof p === 'number') return this.itemAt(x, y) === p ? { open: p } : null;
    if (p === null || !this.buttons().some(([k, r]) => k === p && r.contains(x, y))) return null;
    if (p === 'minimize') return 'close';
    if (p === 'maximize') return p;
    this.scroll(p === 'up' ? -1 : 1);
    return null;
  }

  pointerCancel() { this.pressed = null; this.thumbOffset = null; this.menu = false; }

  keyDown(key: string): FolderAction | false {
    if (this.menu) { this.menu = false; return null; }
    const n = this.names.length, s = this.selected;
    switch (key) {
      case 'left': this.selected = Math.max(0, s - 1); break;
      case 'right': this.selected = Math.min(n - 1, s + 1); break;
      case 'up': if (s - this.cols >= 0) this.selected = s - this.cols; break;
      case 'down': if (s + this.cols < n) this.selected = s + this.cols; break;
      case 'enter': return { open: s };
      case 'escape': return 'close';
      default: return false;
    }
    this.reveal();
    return null;
  }
}

function drawItem(c: PixelCanvas, cx: number, y: number, lines: string[], icon: string[], selected: boolean, ink: number) {
  c.sprite(icon, cx - 16, y,
    { '#': Pal.black, w: Pal.white, g: Pal.gray, y: Pal.yellow, o: Pal.olive });
  lines.forEach((line, j) => {
    const tw = c.textWidth(line), lx = cx - Math.ceil(tw / 2), ly = y + 35 + j * 12;
    if (selected) c.fill(lx - 2, ly - 1, tw + 4, 13, Pal.navy);
    c.text(line, lx, ly, selected ? Pal.white : ink);
  });
}

export function drawFolderIcon(c: PixelCanvas, title: string, selected: boolean) {
  c.fill(0, 0, c.width, c.height, Pal.teal);
  drawItem(c, c.width >> 1, 0, twoLines(c, title, c.width - 6), FOLDER_ROWS, selected, Pal.white);
}

/** Dithered, transparent copy of the document that follows a drag. */
export function dragIcon() {
  const c = new PixelCanvas(32, 32);
  c.sprite(DOC_ROWS, 0, 0, { '#': Pal.black, w: Pal.white, g: Pal.gray });
  for (let y = 0; y < 32; y++) for (let x = y % 2; x < 32; x += 2) c.pixels[y * 32 + x] = 0;
  return c;
}

const FOLDER_ROWS = [
  '................................',
  '................................',
  '................................',
  '................................',
  '...#########....................',
  '..#wwwwwwwww#...................',
  '..#yyyyyyyyy#...................',
  '.##yyyyyyyyy###################.',
  '.#wyyyyyyyyyywwwwwwwwwwwwwwwww#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wooooooooooooooooooooooooooo#.',
  '.#wwwwwwwwwwwwwwwwwwwwwwwwwwwo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wyyyyyyyyyyyyyyyyyyyyyyyyyyo#.',
  '.#wooooooooooooooooooooooooooo#.',
  '.##############################.',
  '................................',
  '................................',
  '................................',
  '................................',
];
// A letter-size page (22x28) with a folded corner and a pair of eighth notes.
const DOC_ROWS = [
  '................................',
  '................................',
  '.....################...........',
  '.....#wwwwwwwwwwwwww##..........',
  '.....#wwwwwwwwwwwwww#g#.........',
  '.....#wwwwwwwwwwwwww#gg#........',
  '.....#wwwwwwwwwwwwww#ggg#.......',
  '.....#wwwwwwwwwwwwww#gggg#......',
  '.....#wwwwwwwwwwwwww#######.....',
  '.....#wwwwwwwwwwwwwwwwwwww#.....',
  '.....#wwwwwwww########wwww#.....',
  '.....#wwwwwwww########wwww#.....',
  '.....#wwwwwwww########wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwwwwww#wwwwww#wwww#.....',
  '.....#wwwww####www####wwww#.....',
  '.....#wwww#####ww#####wwww#.....',
  '.....#wwww#####ww#####wwww#.....',
  '.....#wwwww###wwww###wwwww#.....',
  '.....#wwwwwwwwwwwwwwwwwwww#.....',
  '.....#wwwwwwwwwwwwwwwwwwww#.....',
  '.....#wwwwwwwwwwwwwwwwwwww#.....',
  '.....#wwwwwwwwwwwwwwwwwwww#.....',
  '.....######################.....',
  '................................',
  '................................',
];
// The same page holding lines of text instead: a text file, which opens in Notepad.
const TEXT_LINES: Record<number, number> = { 11: 14, 13: 16, 15: 11, 17: 16, 19: 13, 21: 16, 23: 9, 25: 15 };
const TEXT_ROWS = DOC_ROWS.map((row, y) => y < 10 || y > 28 ? row
  : '.....#ww' + '#'.repeat(TEXT_LINES[y] ?? 0).padEnd(18, 'w') + '#.....');
