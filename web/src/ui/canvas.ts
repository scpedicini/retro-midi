// A 1x bitmap drawn with top-left origin and no antialiasing: port of PixelCanvas.swift. Every
// colour is opaque, so drawing is plain pixel writes into an RGBA buffer.
import { type Mask, glyphMask } from './font';

const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;

/** The characters of a string as a person sees them (an E and a combining accent are one É),
 *  matching Swift's Character. */
export function graphemes(s: string): string[] {
  const n = s.normalize('NFC');
  return segmenter ? Array.from(segmenter.segment(n), x => x.segment) : [...n];
}

/** An opaque colour packed for a little-endian Uint32Array over RGBA bytes. */
export type Color = number;
const rgb = (r: number, g: number, b: number): Color => ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;

export const Pal = {
  black: rgb(0, 0, 0),
  white: rgb(255, 255, 255),
  gray: rgb(0xc0, 0xc0, 0xc0),
  dark: rgb(0x80, 0x80, 0x80),
  navy: rgb(0, 0, 0x80),
  teal: rgb(0, 0x80, 0x80),
  yellow: rgb(0xff, 0xff, 0),
  olive: rgb(0x80, 0x80, 0),
} as const;

export class IRect {
  constructor(public x: number, public y: number, public w: number, public h: number) {}
  contains(px: number, py: number) { return px >= this.x && px < this.x + this.w && py >= this.y && py < this.y + this.h; }
}

export class PixelCanvas {
  readonly pixels: Uint32Array;
  /** Added to every coordinate (the main window draws in layout coordinates offset by its inset). */
  ox = 0;
  oy = 0;

  constructor(readonly width: number, readonly height: number) {
    this.pixels = new Uint32Array(width * height);
  }

  /** The bitmap as RGBA bytes. */
  rgba(): Uint8ClampedArray<ArrayBuffer> {
    return new Uint8ClampedArray(this.pixels.buffer as ArrayBuffer, this.pixels.byteOffset, this.pixels.byteLength);
  }

  fill(x: number, y: number, w: number, h: number, c: Color) {
    if (w <= 0 || h <= 0) return;
    let x0 = x + this.ox, y0 = y + this.oy, x1 = x0 + w, y1 = y0 + h;
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    x1 = Math.min(this.width, x1); y1 = Math.min(this.height, y1);
    for (let yy = y0; yy < y1; yy++) this.pixels.fill(c, yy * this.width + x0, yy * this.width + x1);
  }

  fillRect(r: IRect, c: Color) { this.fill(r.x, r.y, r.w, r.h, c); }
  hline(x0: number, x1: number, y: number, c: Color) { this.fill(x0, y, x1 - x0 + 1, 1, c); }
  vline(x: number, y0: number, y1: number, c: Color) { this.fill(x, y0, 1, y1 - y0 + 1, c); }
  pixel(x: number, y: number, c: Color) { this.fill(x, y, 1, 1, c); }

  frame(r: IRect, c: Color) {
    this.hline(r.x, r.x + r.w - 1, r.y, c);
    this.hline(r.x, r.x + r.w - 1, r.y + r.h - 1, c);
    this.vline(r.x, r.y, r.y + r.h - 1, c);
    this.vline(r.x + r.w - 1, r.y, r.y + r.h - 1, c);
  }

  private mask(ch: string): Mask { return glyphMask(ch); }

  charWidth(ch: string): number { return this.mask(ch).width; }

  textWidth(s: string, bold = false): number {
    const chars = graphemes(s);
    if (chars.length === 0) return 0;
    // Bold draws each glyph twice, 1px apart, and advances one extra pixel per character.
    return chars.reduce((sum, ch) => sum + this.mask(ch).width + 1, 0) - 1 + (bold ? chars.length : 0);
  }

  /** Draws text with its top-left at (x, y). Bold is the old trick: draw it twice, 1px apart. */
  text(s: string, x: number, y: number, c: Color, bold = false): number {
    let cx = x;
    for (const ch of graphemes(s)) {
      const m = this.mask(ch);
      for (const dx of bold ? [0, 1] : [0]) {
        for (let r = 0; r < m.rows.length; r++) {
          const row = m.rows[r];
          for (let i = 0; i < m.width; i++) if (row[i]) this.pixel(cx + dx + i, y - 1 + r, c);
        }
      }
      cx += m.width + 1 + (bold ? 1 : 0);
    }
    return this.textWidth(s, bold);
  }

  /** Draws ASCII-art pixels; characters not in the palette are transparent. */
  sprite(rows: string[], x: number, y: number, palette: Record<string, Color>) {
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; i++) {
        const c = palette[row[i]];
        if (c !== undefined) this.pixel(x + i, y + j, c);
      }
    });
  }
}
