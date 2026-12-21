// The fixed-width DOS font Notepad draws text files in, so the block and line-drawing art of an
// .NFO file lines up: unscii-16.hex, which holds the characters of IBM code page 437.
import hexText from './unscii-16.hex?raw';
import type { Color, IRect, PixelCanvas } from './canvas';

export const CELL_W = 8, CELL_H = 16;

/** A character's rows from the top, the leftmost pixel in the high bit. */
export function parseHex(text: string): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const line of text.split('\n')) {
    const m = /^([0-9A-F]{4,6}):([0-9A-F]{32})$/.exec(line);
    if (m) out.set(String.fromCodePoint(parseInt(m[1], 16)), Uint8Array.from({ length: CELL_H }, (_, i) => parseInt(m[2].substr(i * 2, 2), 16)));
  }
  return out;
}

const glyphs = parseHex(hexText);
const UNKNOWN = glyphs.get('?')!;

export const hasGlyph = (ch: string) => glyphs.has(ch);

/** Draws one character per cell from (x, y), leaving out whatever falls outside `clip`. A character
 *  the font lacks is drawn as "?". */
export function drawCells(c: PixelCanvas, chars: string[], x: number, y: number, ink: Color, clip: IRect) {
  const x0 = Math.max(clip.x, 0), x1 = Math.min(clip.x + clip.w, c.width);
  const y0 = Math.max(clip.y, 0), y1 = Math.min(clip.y + clip.h, c.height);
  const top = Math.max(y, y0), bottom = Math.min(y + CELL_H, y1);
  for (let i = 0; i < chars.length; i++) {
    const cx = x + i * CELL_W;
    if (cx >= x1) break;
    if (cx + CELL_W <= x0 || chars[i] === ' ') continue;
    const rows = glyphs.get(chars[i]) ?? UNKNOWN;
    for (let py = top; py < bottom; py++) {
      const bits = rows[py - y];
      if (!bits) continue;
      for (let b = 0; b < CELL_W; b++) {
        const px = cx + b;
        if (bits & (0x80 >> b) && px >= x0 && px < x1) c.pixels[py * c.width + px] = ink;
      }
    }
  }
}
