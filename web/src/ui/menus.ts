// A menu bar and control menu with pixel drop-downs, for the desktop's windows other than the
// player (whose menus are part of the Mac port in view.ts). They look and behave the same.
// Coordinates are in the window's bitmap, with the control box at (1, 1) and the bar below the caption.
import { IRect, Pal, type PixelCanvas } from './canvas';
import type { Key } from './view';
import { dropDown, type MenuEntry, mnemonic, mnemonicText, stripMnemonic } from './widgets';

/** The control menu or one of the bar's, by position. */
export type MenuID = 'control' | number;

const CONTROL = new IRect(1, 1, 18, 18);
export const BAR_Y = 20, BAR_H = 16;

export class Menus {
  private openID: MenuID | null = null;
  private entries: MenuEntry[] = [];
  private hover: number | null = null;
  private rect: IRect | null = null;
  private itemRects: IRect[] = [];
  private titleRects: IRect[] = [];

  /** `list` gives a menu's entries each time it's shown. */
  constructor(private titles: string[], private list: (id: MenuID) => MenuEntry[]) {}

  get isOpen() { return this.openID !== null; }
  get controlOpen() { return this.openID === 'control'; }

  private open(id: MenuID, highlightFirst = false) {
    this.openID = id;
    this.entries = this.list(id);
    const first = this.entries.findIndex(e => !e.separator);
    this.hover = highlightFirst && first >= 0 ? first : null;
    this.rect = null; // the old menu's hit areas; rebuilt on the next draw
    this.itemRects = [];
  }

  close() {
    this.openID = null;
    this.hover = null;
    this.rect = null;
    this.itemRects = [];
  }

  private choose(index: number) {
    const e = this.entries[index];
    if (!e || e.separator || e.enabled === false) return;
    this.close();
    e.action?.();
  }

  /** The bar's titles, over a background the window has already painted. */
  drawBar(c: PixelCanvas) {
    let x = 3;
    this.titleRects = this.titles.map((t, i) => {
      const r = new IRect(x, BAR_Y, c.textWidth(stripMnemonic(t)) + 12, BAR_H);
      const open = this.openID === i;
      if (open) c.fillRect(r, Pal.navy);
      mnemonicText(c, t, x + 6, BAR_Y + 2, open ? Pal.white : Pal.black);
      x += r.w;
      return r;
    });
  }

  /** The open menu, drawn last so that it covers the window. */
  drawOpen(c: PixelCanvas) {
    const id = this.openID;
    if (id === null) return;
    this.entries = this.list(id);
    const x = id === 'control' ? 0 : this.titleRects[id]?.x ?? 3;
    const { rect, items } = dropDown(c, x, id === 'control' ? 19 : BAR_Y + BAR_H, c.width - 2, this.entries, this.hover);
    this.rect = rect;
    this.itemRects = items;
  }

  private item(x: number, y: number): number | null {
    if (!this.rect?.contains(x, y)) return null;
    const i = this.itemRects.findIndex(r => r.contains(x, y));
    return i < 0 || i >= this.entries.length || this.entries[i].separator ? null : i;
  }

  private title(x: number, y: number): MenuID | null {
    const i = this.titleRects.findIndex(r => r.contains(x, y));
    return i >= 0 ? i : CONTROL.contains(x, y) ? 'control' : null;
  }

  /** While a menu is open, moving onto another title switches to it, as in Windows. */
  private track(x: number, y: number) {
    const t = this.rect?.contains(x, y) ? null : this.title(x, y);
    if (t !== null && t !== this.openID) this.open(t);
    else this.hover = this.item(x, y);
  }

  /** Whether the press was the menus': on a title or the control box, or anywhere while one is open. */
  pointerDown(x: number, y: number): boolean {
    const t = this.title(x, y);
    if (this.openID === null) {
      if (t === null) return false;
      this.open(t);
    } else if (this.rect?.contains(x, y)) this.track(x, y); // chosen on release
    else if (t === null || t === this.openID) this.close(); // a click outside only closes the menu
    else this.open(t);
    return true;
  }

  pointerMove(x: number, y: number) {
    if (this.openID !== null) this.track(x, y);
  }

  pointerUp(x: number, y: number) {
    if (this.openID === null) return;
    const i = this.item(x, y);
    if (i !== null) this.choose(i);
    else if (this.title(x, y) === null && !this.rect?.contains(x, y)) this.close(); // pressed on a title, released elsewhere
  }

  private moveHover(step: number) {
    const n = this.entries.length;
    let i = this.hover ?? (step > 0 ? -1 : n);
    for (let k = 0; k < n; k++) {
      i = (i + step + n) % n;
      if (!this.entries[i].separator) { this.hover = i; break; }
    }
  }

  private switchMenu(step: number) {
    const order: MenuID[] = ['control', ...this.titles.keys()];
    const i = order.indexOf(this.openID!);
    this.open(order[(i + step + order.length) % order.length], true);
  }

  /** Alt with a title's letter opens that menu, Alt+Space the control menu and F10 the first.
   *  While one is open, every key is the menu's. Returns whether the key was used. */
  keyDown(k: Key): boolean {
    if (this.openID !== null) {
      if (k.repeat && k.key !== 'up' && k.key !== 'down') return true;
      switch (k.key) {
        case 'escape': this.close(); break;
        case 'up': this.moveHover(-1); break;
        case 'down': this.moveHover(1); break;
        case 'left': this.switchMenu(-1); break;
        case 'right': this.switchMenu(1); break;
        case 'enter': if (this.hover !== null) this.choose(this.hover); break;
        default: {
          const i = this.entries.findIndex(e => mnemonic(e.title) === k.key && e.enabled !== false);
          if (i >= 0) this.choose(i);
        }
      }
      return true;
    }
    if (k.alt) {
      if (k.key === ' ') { this.open('control', true); return true; }
      const i = this.titles.findIndex(t => mnemonic(t) === k.key);
      if (i >= 0) this.open(i, true);
      return i >= 0;
    }
    if (k.key === 'f10') { this.open(0, true); return true; }
    return false;
  }
}
