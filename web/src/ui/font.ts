// The bitmap font shared with the Mac app (assets/glyphs.txt, drawn from Geneva 10 by
// `RetroMIDI --glyph-atlas`). Characters it doesn't have are drawn from a browser font instead,
// the way the Mac app falls back to Geneva.
import atlasText from '../../../assets/glyphs.txt?raw';

export const GLYPH_BOX = 16;

export interface Mask {
  width: number;
  rows: boolean[][]; // GLYPH_BOX rows; row 0 is drawn 1px above the text's y
}

export function parseAtlas(text: string): Map<string, Mask> {
  const out = new Map<string, Mask>();
  const lines = text.split('\n').filter(l => !l.startsWith('# '));
  for (let i = 0; i < lines.length;) {
    const head = /^U\+([0-9A-F]+) (\d+)$/.exec(lines[i++]);
    if (!head || i + GLYPH_BOX > lines.length) continue;
    const width = Number(head[2]);
    const rows = lines.slice(i, i + GLYPH_BOX).map(row => Array.from({ length: width }, (_, x) => row[x] === '#'));
    i += GLYPH_BOX;
    out.set(String.fromCodePoint(parseInt(head[1], 16)), { width, rows });
  }
  return out;
}

const atlas = parseAtlas(atlasText);
const fallback = new Map<string, Mask>();
const SPACE: Mask = { width: 3, rows: [] };

export function glyphMask(ch: string): Mask {
  return atlas.get(ch) ?? fallback.get(ch) ?? drawFallback(ch);
}

/** Renders a character the atlas lacks from a browser font, without smoothing (alpha above half
 *  counts as ink), and crops it to its inked columns, like PixelCanvas.genevaGlyph. */
function drawFallback(ch: string): Mask {
  let mask = SPACE;
  const w = 40;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, GLYPH_BOX) : null;
  const ctx = canvas?.getContext('2d');
  if (ctx) {
    ctx.font = '10px Geneva, Verdana, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#000';
    ctx.fillText(ch, 8, 10); // the atlas's baseline is row 10
    const data = ctx.getImageData(0, 0, w, GLYPH_BOX).data;
    let minX = w, maxX = -1;
    for (let y = 0; y < GLYPH_BOX; y++) {
      for (let x = 0; x < w; x++) if (data[(y * w + x) * 4 + 3] > 127) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); }
    }
    if (maxX >= 0) {
      const width = maxX - minX + 1;
      const rows = Array.from({ length: GLYPH_BOX }, (_, y) =>
        Array.from({ length: width }, (_, x) => data[(y * w + minX + x) * 4 + 3] > 127));
      mask = { width, rows };
    }
  }
  fallback.set(ch, mask);
  return mask;
}
