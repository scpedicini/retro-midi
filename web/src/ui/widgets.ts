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
  while (chars.length && c.textWidth(chars.join('') + '...', bold) > maxWidth) chars.pop();
  return chars.join('') + '...';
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

/** Minimize / maximize arrow button from the title bar. */
export function titleButton(c: PixelCanvas, r: IRect, up: boolean, pressed: boolean) {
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
  const o = pressed ? 1 : 0;
  const cx = r.x + Math.trunc(r.w / 2) - 1 + o, cy = r.y + Math.trunc(r.h / 2) - 2 + o;
  for (let i = 0; i < 4; i++) c.hline(cx - i, cx + i, up ? cy + i : cy + 3 - i, Pal.black);
}

/** The control-menu box at the left of a title bar (the "spacebar" icon). */
export function controlBox(c: PixelCanvas, x: number, y: number, open: boolean) {
  c.fill(x, y, 18, 18, open ? Pal.navy : Pal.gray);
  c.fill(x + 3, y + 7, 13, 4, open ? Pal.black : Pal.dark);
  c.fill(x + 2, y + 6, 12, 3, Pal.white);
  c.frame(new IRect(x + 2, y + 6, 12, 3), Pal.black);
}

/** A caption bar: navy with white bold text when active, white with black text when not. */
export function caption(c: PixelCanvas, r: IRect, title: string, active: boolean) {
  c.fillRect(r, active ? Pal.navy : Pal.white);
  const tw = c.textWidth(title, true);
  c.text(title, r.x + Math.max(2, Math.trunc((r.w - tw) / 2)), r.y + 3, active ? Pal.white : Pal.black, true);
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
  c.fill(x + 13, y + 21, 5, 3, Pal.black); c.fill(x + 14, y + 20, 4, 1, Pal.black); c.fill(x + 13, y + 24, 4, 1, Pal.black);
}
