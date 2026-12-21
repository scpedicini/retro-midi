// Notepad (src/ui/notepad.ts) and the DOS font it draws album text files in (src/ui/oem.ts).
import { describe, expect, test } from 'vitest';
import { SAMPLES } from '../../src/samples';
import { Pal } from '../../src/ui/canvas';
import { cells, NotepadWindow } from '../../src/ui/notepad';
import { CELL_H, CELL_W, hasGlyph } from '../../src/ui/oem';
import type { Key } from '../../src/ui/view';

const key = (k: string, alt = false): Key => ({ key: k, alt, repeat: false });
const long = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n');

function notepad(text: string, width?: number, height?: number) {
  const n = new NotepadWindow({ name: 'README.TXT', text });
  n.resize(width ?? n.normalWidth, height ?? n.normalHeight);
  return n;
}

describe('the font', () => {
  test('has the characters of code page 437: letters, shades, blocks, lines and symbols', () => {
    for (const ch of ' Az~░▒▓█▀▄▌▐─│┌┐└┘═║╔╗╚╝·∙√■éñαΩ☺♪⌂⌐☼') expect(hasGlyph(ch), ch).toBe(true);
    expect(hasGlyph('…')).toBe(false);
  });

  test('every album text file can be drawn, and fits 80 columns; a narrower layout fits a phone', () => {
    for (const album of SAMPLES) {
      for (const doc of album.docs ?? []) {
        const widths = [doc.text, ...doc.narrower ?? []].map(text => {
          const lines = cells(text);
          const missing = new Set(lines.flat().filter(ch => !hasGlyph(ch)));
          expect([...missing], `${album.title}/${doc.name}`).toEqual([]);
          return Math.max(...lines.map(l => l.length));
        });
        expect(Math.max(...widths), doc.name).toBeLessThanOrEqual(80);
        // A 320px-wide phone shows 37 columns (app.ts gives Notepad the screen's whole width).
        if (doc.narrower) expect(Math.min(...widths), doc.name).toBeLessThanOrEqual(37);
      }
    }
  });
});

describe('Notepad', () => {
  test('reads any line endings and expands tabs', () => {
    expect(cells('\uFEFFa\tb\r\nc\rd\n').map(l => l.join(''))).toEqual(['a       b', 'c', 'd']);
    expect(cells('')).toEqual([[]]);
  });

  test('draws characters in 8x16 cells, so block art joins up', () => {
    const n = notepad('██\n██');
    n.render(true);
    const c = n.canvas, x = 1 + 3, y = 37 + 1;
    for (const [dx, dy] of [[0, 0], [2 * CELL_W - 1, 0], [0, 2 * CELL_H - 1], [2 * CELL_W - 1, 2 * CELL_H - 1], [CELL_W, CELL_H]]) {
      expect(c.pixels[(y + dy) * c.width + x + dx]).toBe(Pal.black);
    }
    expect(c.pixels[y * c.width + x + 2 * CELL_W]).toBe(Pal.white);
    expect(c.pixels[(y + 2 * CELL_H) * c.width + x]).toBe(Pal.white);
  });

  test('shows 80 columns and 25 lines at its normal size; keys scroll within the text', () => {
    const n = notepad(long);
    expect(n.keyDown(key('pagedown'))).toBeNull();
    expect(n.row).toBe(24);
    n.keyDown(key('end'));
    expect(n.row).toBe(60 - 25);
    n.keyDown(key('down'));
    expect(n.row).toBe(35);
    n.keyDown(key('home'));
    n.keyDown(key('up'));
    n.keyDown(key('right')); // nothing wider than the window
    expect([n.row, n.col]).toEqual([0, 0]);
    expect(n.keyDown(key(' '))).toBe(false); // the player's
  });

  test('a small window scrolls sideways; the wheel and the scroll bars move it', () => {
    const n = notepad('x'.repeat(80) + '\n' + long, 200, 160);
    n.keyDown(key('right'));
    expect(n.col).toBe(4);
    n.wheel(1, 1);
    expect([n.row, n.col]).toEqual([3, 8]);
    n.pointerDown(200 - 9, 160 - 25, 1, false); // the down arrow
    expect(n.row).toBe(4);
    expect(n.tick(performance.now())).toBe(false); // not held long enough yet
    expect(n.tick(performance.now() + 400)).toBe(true);
    expect(n.pointerUp(200 - 9, 160 - 25)).toBeNull();
    expect(n.row).toBe(5);
    expect(n.tick(performance.now() + 800)).toBe(false);
    n.pointerDown(200 - 9, 160 - 40, 1, false); // the track below the thumb: a page
    expect(n.row).toBeGreaterThan(8);
    n.resize(n.normalWidth, n.normalHeight);
    expect(n.col).toBe(0); // everything fits again
  });

  test('a file with narrower layouts shows the widest one that fits, centred, and swaps as the window changes', () => {
    const wide = Array.from({ length: 40 }, () => 'W'.repeat(70)).join('\n');
    const narrow = Array.from({ length: 80 }, () => '█'.repeat(30)).join('\n');
    const n = new NotepadWindow({ name: 'RELEASE.NFO', text: wide, narrower: [narrow] });
    n.resize(n.normalWidth, n.normalHeight);
    expect(n.columns).toBe(70);
    n.keyDown(key('pagedown'));
    expect(n.row).toBe(15); // as far as 40 lines go
    n.resize(320, 400); // 37 columns
    expect(n.columns).toBe(30);
    expect([n.row, n.col]).toEqual([30, 0]); // the same place, roughly
    n.keyDown(key('right'));
    expect(n.col).toBe(0); // nothing to scroll sideways to
    n.render(true);
    const c = n.canvas, y = 37 + 1 + 4, left = 1 + 3 + 3 * CELL_W; // 7 spare columns: 3 on the left
    expect(c.pixels[y * c.width + left - 1]).toBe(Pal.white);
    expect(c.pixels[y * c.width + left]).toBe(Pal.black);
    expect(c.pixels[y * c.width + left + 30 * CELL_W - 1]).toBe(Pal.black);
    expect(c.pixels[y * c.width + left + 30 * CELL_W]).toBe(Pal.white);
    n.resize(200, 300); // too narrow even for the narrow one: it scrolls
    expect(n.columns).toBe(30);
    n.keyDown(key('right'));
    expect(n.col).toBe(4);
    n.resize(n.normalWidth, n.normalHeight);
    expect([n.columns, n.col]).toEqual([70, 0]);
  });

  test('File > Exit, the control box and Escape close it; the caption drags and maximizes', () => {
    const n = notepad(long);
    n.render(true);
    expect(n.keyDown(key('f', true))).toBeNull();
    expect(n.menuIsOpen).toBe(true);
    expect(n.keyDown(key('s'))).toBeNull(); // Save is grayed
    expect(n.menuIsOpen).toBe(true);
    expect(n.keyDown(key('x'))).toBe('close');
    expect(n.menuIsOpen).toBe(false);
    expect(n.keyDown(key('escape'))).toBe('close');
    expect(n.pointerDown(10, 10, 1, false)).toBeNull();
    expect(n.menuIsOpen).toBe(true);
    expect(n.pointerDown(10, 10, 2, false)).toBe('close');
    expect(n.pointerDown(100, 10, 1, false)).toBe('drag');
    expect(n.pointerDown(100, 10, 2, false)).toBe('maximize');
    // Help > About Notepad: its only item is highlighted when the keyboard opens the menu.
    n.render(true);
    expect(n.keyDown(key('h', true))).toBeNull();
    n.render(true);
    expect(n.keyDown(key('enter'))).toBe('about');
  });

  test('says what it holds without the art', () => {
    expect(notepad('░▒▓ hello ▓▒░\ntitle .....: Aeroth\n─────').text)
      .toBe('Notepad - README.TXT. hello title : Aeroth The arrow keys, Page Up and Page Down scroll; Escape closes Notepad.');
  });
});
