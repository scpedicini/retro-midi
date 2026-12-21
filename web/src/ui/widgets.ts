// Windows 3.1-style widgets shared by the main window, its menus and dialogs: port of Widgets.swift.
import { type Color, graphemes, IRect, Pal, type PixelCanvas } from './canvas';

// Text with an "&" mnemonic, like Windows resource strings ("E&xit").

export const stripMnemonic = (s: string) => s.replaceAll('&', '');

export function mnemonic(s: string): string | null {
  const i = s.indexOf('&');
  return i >= 0 && i + 1 < s.length ? s[i + 1].toLowerCase() : null;
}

/** Draws a label and underlines the character after "&". */
export function mnemonicText(c: PixelCanvas, s: string, x: number, y: number, ink: Color): number {
  const w = c.text(stripMnemonic(s), x, y, ink);
  const i = s.indexOf('&');
  if (i >= 0 && i + 1 < s.length) {
    const prefix = s.slice(0, i);
    const ux = x + (prefix ? c.textWidth(prefix) + 1 : 0);
    c.hline(ux, ux + c.charWidth(s[i + 1]) - 1, y + 11, ink);
  }
  return w;
}

/** Splits text into lines no wider than `width`. */
export function wrap(c: PixelCanvas, s: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of s.split(' ')) {
    const candidate = line === '' ? word : line + ' ' + word;
    if (c.textWidth(candidate) <= width || line === '') {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  lines.push(line);
  return lines;
}

/** Shortens text with "..." to fit `maxWidth`. */
export function fit(c: PixelCanvas, s: string, maxWidth: number, bold = false): string {
  if (c.textWidth(s, bold) <= maxWidth) return s;
  const chars = graphemes(s);
  let width = c.textWidth('...', bold), n = 0;
  for (const ch of chars) {
    width += c.charWidth(ch) + (bold ? 2 : 1);
    if (width > maxWidth) break;
    n++;
  }
  return chars.slice(0, n).join('') + '...';
}

/** A two-line label, broken at the last space that fits. With no space, before the extension
 *  ("Crysanthem" / ".MID"), and only between letters when even the part before it is too long. */
export function twoLines(c: PixelCanvas, text: string, width: number): string[] {
  if (c.textWidth(text) <= width) return [text];
  const chars = graphemes(text);
  let used = -1, end = 0, space = 0, dot = 0;
  for (const ch of chars) {
    if (ch === ' ') space = end;
    else if (ch === '.' && end > 0) dot = end;
    used += c.charWidth(ch) + 1;
    if (used > width) break;
    end++;
  }
  const at = space || dot || end;
  const rest = fit(c, chars.slice(at).join('').trimStart(), width);
  return [chars.slice(0, at).join(''), rest.replace(/[\s.]+\.\.\.$/, '...')]; // not "Well...."
}

// 3D pieces

/** A push button: rounded black outline, 2px white highlight, 2px gray shadow. */
export function bevel(c: PixelCanvas, r: IRect, pressed: boolean) {
  c.fill(r.x + 1, r.y + 1, r.w - 2, r.h - 2, Pal.gray);
  c.hline(r.x + 1, r.x + r.w - 2, r.y, Pal.black);
  c.hline(r.x + 1, r.x + r.w - 2, r.y + r.h - 1, Pal.black);
  c.vline(r.x, r.y + 1, r.y + r.h - 2, Pal.black);
  c.vline(r.x + r.w - 1, r.y + 1, r.y + r.h - 2, Pal.black);
  const x0 = r.x + 1, y0 = r.y + 1, x1 = r.x + r.w - 2, y1 = r.y + r.h - 2;
  if (pressed) {
    c.hline(x0, x1, y0, Pal.dark);
    c.vline(x0, y0, y1, Pal.dark);
  } else {
    c.hline(x0, x1 - 1, y0, Pal.white); c.hline(x0, x1 - 2, y0 + 1, Pal.white);
    c.vline(x0, y0, y1 - 1, Pal.white); c.vline(x0 + 1, y0, y1 - 2, Pal.white);
    c.hline(x0, x1, y1, Pal.dark); c.hline(x0 + 1, x1, y1 - 1, Pal.dark);
    c.vline(x1, y0, y1, Pal.dark); c.vline(x1 - 1, y0 + 1, y1, Pal.dark);
  }
}

/** A labelled push button. The default button gets the extra black ring Windows 3.1 used. */
export function button(c: PixelCanvas, r: IRect, label: string, pressed: boolean, isDefault: boolean) {
  let inner = r;
  if (isDefault) {
    c.hline(r.x + 1, r.x + r.w - 2, r.y, Pal.black);
    c.hline(r.x + 1, r.x + r.w - 2, r.y + r.h - 1, Pal.black);
    c.vline(r.x, r.y + 1, r.y + r.h - 2, Pal.black);
    c.vline(r.x + r.w - 1, r.y + 1, r.y + r.h - 2, Pal.black);
    inner = new IRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2);
  }
  bevel(c, inner, pressed);
  const o = pressed ? 1 : 0;
  const tw = c.textWidth(stripMnemonic(label));
  mnemonicText(c, label, inner.x + Math.trunc((inner.w - tw) / 2) + o, inner.y + Math.trunc((inner.h - 12) / 2) + o, Pal.black);
}

/** The gray face of a title-bar or scroll-bar button, raised or pressed in. */
function face(c: PixelCanvas, r: IRect, pressed: boolean) {
  c.fillRect(r, Pal.gray);
  if (pressed) {
    c.hline(r.x, r.x + r.w - 1, r.y, Pal.dark);
    c.vline(r.x, r.y, r.y + r.h - 1, Pal.dark);
  } else {
    c.hline(r.x, r.x + r.w - 2, r.y, Pal.white);
    c.vline(r.x, r.y, r.y + r.h - 2, Pal.white);
    c.hline(r.x, r.x + r.w - 1, r.y + r.h - 1, Pal.dark);
    c.hline(r.x + 1, r.x + r.w - 1, r.y + r.h - 2, Pal.dark);
    c.vline(r.x + r.w - 1, r.y, r.y + r.h - 1, Pal.dark);
    c.vline(r.x + r.w - 2, r.y + 1, r.y + r.h - 1, Pal.dark);
  }
}

/** Minimize / maximize arrow button from the title bar. */
export function titleButton(c: PixelCanvas, r: IRect, up: boolean, pressed: boolean, restore = false) {
  face(c, r, pressed);
  const o = pressed ? 1 : 0;
  const cx = r.x + Math.trunc(r.w / 2) - 1 + o, cy = r.y + Math.trunc(r.h / 2) - 2 + o;
  for (let i = 0; i < 4; i++) {
    if (restore) {
      c.hline(cx - i, cx + i, cy - 3 + i, Pal.black);
      c.hline(cx - i, cx + i, cy + 6 - i, Pal.black);
    } else c.hline(cx - i, cx + i, up ? cy + i : cy + 3 - i, Pal.black);
  }
}

/** The left or right arrow button of a horizontal scroll bar. */
export function sideButton(c: PixelCanvas, r: IRect, left: boolean, pressed: boolean) {
  face(c, r, pressed);
  const o = pressed ? 1 : 0;
  const cx = r.x + Math.trunc(r.w / 2) - 2 + o, cy = r.y + Math.trunc(r.h / 2) - 1 + o;
  for (let i = 0; i < 4; i++) c.vline(left ? cx + i : cx + 3 - i, cy - i, cy + i, Pal.black);
}

/** The control-menu box at the left of a title bar (the "spacebar" icon). */
export function controlBox(c: PixelCanvas, x: number, y: number, open: boolean) {
  c.fill(x, y, 18, 18, open ? Pal.navy : Pal.gray);
  c.fill(x + 3, y + 7, 13, 4, open ? Pal.black : Pal.dark);
  c.fill(x + 2, y + 6, 12, 3, Pal.white);
  c.frame(new IRect(x + 2, y + 6, 12, 3), Pal.black);
}

/** A caption bar: navy with white bold text when active, white with black text when not. A title
 *  too long for the bar ends in "..." instead of running past it (over the buttons and the window's
 *  border). Capitals sit 5px from the top and 5px from the bottom. */
export function caption(c: PixelCanvas, r: IRect, title: string, active: boolean) {
  c.fillRect(r, active ? Pal.navy : Pal.white);
  const t = fit(c, title, r.w - 4, true);
  const tw = c.textWidth(t, true);
  c.text(t, r.x + Math.max(2, Math.trunc((r.w - tw) / 2)), r.y + 4, active ? Pal.white : Pal.black, true);
}

/** One line of a pixel drop-down menu. Titles mark their mnemonic with "&". */
export interface MenuEntry {
  title: string;
  enabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  action?: () => void;
}

const CHECK_ROWS = [
  '......#',
  '.....##',
  '#...###',
  '##.###.',
  '#####..',
  '.###...',
  '..#....',
];

export function checkmark(c: PixelCanvas, x: number, y: number, ink: Color) {
  c.sprite(CHECK_ROWS, x, y, { '#': ink });
}

/** Draws a drop-down menu with its top-left at (x, y), or further left so that it ends by `right`.
 *  Returns its rectangle and one for each entry. */
export function dropDown(c: PixelCanvas, x: number, y: number, right: number, entries: MenuEntry[], hover: number | null) {
  const itemH = 14, sepH = 5, gutter = 16;
  const widths = entries.filter(e => !e.separator).map(e => c.textWidth(stripMnemonic(e.title)));
  const textW = widths.length ? Math.max(...widths) : 40;
  const w = 1 + gutter + textW + 16 + 1;
  // Items run edge to edge inside the 1px frame, so a highlight meets the border with no white strip.
  const h = 1 + entries.reduce((s, e) => s + (e.separator ? sepH : itemH), 0) + 1;
  x = Math.min(x, right - w);
  const rect = new IRect(x, y, w, h);
  c.fill(x + 2, y + 2, w, h, Pal.dark); // drop shadow
  c.fillRect(rect, Pal.white);
  c.frame(rect, Pal.black);
  const items: IRect[] = [];
  let cy = y + 1;
  entries.forEach((e, i) => {
    if (e.separator) {
      c.hline(x + 1, x + w - 2, cy + 2, Pal.black);
      items.push(new IRect(x + 1, cy, w - 2, sepH));
      cy += sepH;
      return;
    }
    const ir = new IRect(x + 1, cy, w - 2, itemH);
    const lit = hover === i;
    if (lit) c.fillRect(ir, Pal.navy);
    const enabled = e.enabled !== false;
    const ink = enabled ? (lit ? Pal.white : Pal.black) : (lit ? Pal.gray : Pal.dark);
    if (e.checked) checkmark(c, x + 5, cy + 4, ink);
    mnemonicText(c, e.title, x + 1 + gutter, cy + 1, ink);
    items.push(ir);
    cy += itemH;
  });
  return { rect, items };
}

/** App icon (32x32): a tiny Windows 3.1 window holding an eighth note. */
export function appIcon(c: PixelCanvas, x: number, y: number) {
  c.fill(x + 2, y + 4, 28, 24, Pal.gray);
  c.frame(new IRect(x + 2, y + 4, 28, 24), Pal.black);
  c.fill(x + 3, y + 5, 26, 5, Pal.navy);
  c.fill(x + 3, y + 5, 5, 5, Pal.gray); c.fill(x + 4, y + 7, 3, 1, Pal.white);
  c.hline(x + 3, x + 28, y + 10, Pal.black);
  c.fill(x + 4, y + 12, 24, 14, Pal.white);
  c.frame(new IRect(x + 4, y + 12, 24, 14), Pal.black);
  c.fill(x + 17, y + 14, 2, 8, Pal.black);
  c.fill(x + 19, y + 14, 2, 1, Pal.black); c.fill(x + 20, y + 15, 2, 1, Pal.black);
  c.fill(x + 21, y + 16, 2, 2, Pal.black); c.fill(x + 21, y + 18, 1, 1, Pal.black);
  c.fill(x + 13, y + 21, 5, 3, Pal.black); c.fill(x + 14, y + 20, 4, 1, Pal.black);
}
