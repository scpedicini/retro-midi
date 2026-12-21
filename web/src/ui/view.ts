// The whole window, drawn as a Windows 3.1-style pixel bitmap: port of PixelView.swift. Menus are
// drawn into the same bitmap, so they look and behave like Windows 3.1 menus. This file knows
// nothing about the page; app.ts feeds it pointer and key events in bitmap coordinates.
import { MAPPER_MODES, MapperMode, mapperShortTitle } from '../core/midi';
import { hardwareLine, Profile, PROFILES, radioLabel, voiceLine } from '../core/profile';
import type { PlayerModel } from '../model';
import { IRect, Pal, PixelCanvas } from './canvas';
import {
  bevel, caption, checkmark, controlBox, fit, mnemonic, mnemonicText, stripMnemonic, titleButton,
} from './widgets';

export type Hit =
  | 'controlBox' | 'minimize' | 'maximize' | 'title' | 'play' | 'pause' | 'stop' | 'open' | 'track' | 'speakers'
  | `menu${number}` | `radio${number}`;

/** A menu: the control menu or one of the menu bar's (0 = File ... 3 = Help). */
export type MenuID = 'control' | number;

/** One line of a pixel drop-down menu. Titles mark their mnemonic with "&". */
export interface MenuEntry {
  title: string;
  enabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  action?: () => void;
}
const SEPARATOR: MenuEntry = { title: '', separator: true };

/** What the window asks of the page around it. */
export interface Host {
  readonly scale: number; // 2 (Restore) or 3 (Maximize)
  setScale(s: number): void;
  minimize(): void;
  beginDrag(): void; // the title bar was pressed: the page moves the window until release
  openFile(): void;
  readonly webFileItems: MenuEntry[];
  exportWAV(): void;
  locateSoundFont(): void;
  locateCanvas(): void;
  showAbout(): void;
  chooseProfile(p: Profile): void;
  readonly active: boolean; // false while a dialog is in front
  /** Shown in the status bar instead of anything else while set. */
  readonly notice: string | null;
}

/** A key press, already translated from the browser's event. */
export interface Key {
  key: string; // lower-case character, or a name: 'escape', 'up', 'down', 'left', 'right', 'enter', 'f10'
  alt: boolean;
  repeat: boolean;
}

const MENU_TITLES = ['&File', '&Synth', '&Mapper', '&Help'];

/** Layout coordinates are 320x273; the bitmap drops the outer 4px, leaving a 1px black edge. */
export const LAYOUT_W = 320, LAYOUT_H = 273, INSET = 4;
export const W = LAYOUT_W - 2 * INSET, H = LAYOUT_H - 2 * INSET;
export const MIDI_EXTENSIONS = ['mid', 'midi', 'rmi', 'kar', 'smf'];

export class PixelView {
  readonly canvas = new PixelCanvas(W, H);
  private hits: [Hit, IRect][] = [];
  private pressed: Hit | null = null;
  private pressedInside = false;
  private dragFraction: number | null = null;
  dropHover = false;

  // Menu state.
  private openMenu: MenuID | null = null;
  private menuEntries: MenuEntry[] = [];
  private menuHover: number | null = null;
  private menuItemRects: IRect[] = [];
  private menuRect: IRect | null = null;
  private menuTitleRects: IRect[] = [];

  // Track geometry, shared by drawing and hit-testing.
  private readonly trackX0 = 17;
  private readonly trackX1 = LAYOUT_W - 18;
  private readonly thumbW = 11;

  constructor(readonly model: PlayerModel, private host: Host) {}

  get menuIsOpen() { return this.openMenu !== null; }

  /** Changes whenever something visible changes (the clock, the thumb's pixel, state, text). */
  signature(): string {
    const m = this.model, pos = m.position, dur = m.duration;
    const thumbPx = dur > 0 ? Math.trunc((this.trackX1 - this.trackX0 + 1 - this.thumbW) * Math.min(1, pos / dur)) : 0;
    return [m.state, Math.trunc(pos), Math.trunc(dur), thumbPx, m.profile, m.mapper, m.cheapSpeakers, m.fileName ?? '',
      m.midi?.metadata.title, m.statusText ?? '', this.host.notice ?? '', this.host.active, this.host.scale].join('|');
  }

  // Drawing

  render() {
    const c = this.canvas;
    this.hits = [];
    c.ox = -INSET; c.oy = -INSET;
    c.fill(0, 0, LAYOUT_W, LAYOUT_H, Pal.white);
    c.frame(new IRect(4, 4, LAYOUT_W - 8, LAYOUT_H - 8), Pal.black);
    this.drawTitleBar();
    this.drawMenuBar();
    this.drawInfoBox();
    this.drawTrack();
    this.drawTransport();
    this.drawHardwareGroup();
    this.drawStatusBar();
    this.drawOpenMenu();
    c.ox = 0; c.oy = 0;
  }

  private add(h: Hit, r: IRect) { this.hits.push([h, r]); }

  private drawTitleBar() {
    const c = this.canvas, y = 5, h = 18;
    controlBox(c, 5, y, this.openMenu === 'control');
    this.add('controlBox', new IRect(5, y, 18, h));
    c.vline(23, y, y + h - 1, Pal.black);
    const capX = 24, capW = LAYOUT_W - 6 - 37 - capX; // keeps the maximize button inside the 1px border
    let title = 'RetroMIDI';
    if (this.model.fileName) title += ' - ' + (this.model.midi?.metadata.title ?? this.model.fileName);
    caption(c, new IRect(capX, y, capW, h), title, this.host.active);
    this.add('title', new IRect(capX, y, capW, h));
    c.vline(capX + capW, y, y + h - 1, Pal.black);
    const minX = capX + capW + 1;
    titleButton(c, new IRect(minX, y, 18, h), false, this.pressed === 'minimize' && this.pressedInside);
    this.add('minimize', new IRect(minX, y, 18, h));
    c.vline(minX + 18, y, y + h - 1, Pal.black);
    titleButton(c, new IRect(minX + 19, y, 18, h), true, this.pressed === 'maximize' && this.pressedInside);
    this.add('maximize', new IRect(minX + 19, y, 18, h));
    c.hline(5, LAYOUT_W - 6, 23, Pal.black);
  }

  private drawMenuBar() {
    const c = this.canvas, y = 24;
    c.fill(5, y, LAYOUT_W - 10, 16, Pal.white);
    let x = 7;
    this.menuTitleRects = [];
    MENU_TITLES.forEach((t, i) => {
      const w = c.textWidth(stripMnemonic(t)) + 12;
      const r = new IRect(x, y, w, 16); // the bar's full height: no white row above or below
      const open = this.openMenu === i;
      if (open) c.fillRect(r, Pal.navy);
      mnemonicText(c, t, x + 6, y + 2, open ? Pal.white : Pal.black);
      this.add(`menu${i}`, r);
      this.menuTitleRects.push(r);
      x += w;
    });
    c.hline(5, LAYOUT_W - 6, y + 16, Pal.black);
  }

  private drawInfoBox() {
    const c = this.canvas, m = this.model;
    const box = new IRect(13, 48, LAYOUT_W - 26, 54);
    c.fillRect(box, this.dropHover ? Pal.navy : Pal.white);
    c.frame(box, Pal.black);
    const ink = this.dropHover ? Pal.white : Pal.black;
    const x = box.x + 4;
    let y = box.y + 3;
    if (this.dropHover) {
      c.text('Drop to play this file', x, y + 18, ink, true);
      return;
    }
    if (m.fileName) {
      c.text(fit(c, m.fileName, box.w - 80, true), x, y, ink, true);
      const pos = this.dragFraction !== null ? this.dragFraction * m.duration : m.position;
      const time = `${clock(pos)} / ${clock(m.duration)}`;
      c.text(time, box.x + box.w - 5 - c.textWidth(time), y, ink);
    } else {
      c.text('Drop a .MID file here', x, y, ink, true);
    }
    y += 12;
    c.text(hardwareLine(m.profile), x, y, ink);
    y += 12;
    c.text(voiceLine(m.profile), x, y, ink);
    y += 12;
    let mapper = 'MIDI Mapper: ' + mapperShortTitle(m.mapper);
    const r = m.resolvedMapper;
    if (m.mapper === MapperMode.Auto && r !== null) {
      mapper = 'MIDI Mapper: Auto, ' + (r === MapperMode.All ? 'all channels' : mapperShortTitle(r));
    }
    c.text(mapper, x, y, ink);
  }

  private drawTrack() {
    const c = this.canvas, m = this.model, y = 108, { trackX0, trackX1, thumbW } = this;
    c.fill(trackX0, y + 6, trackX1 - trackX0 + 1, 6, Pal.white);
    c.frame(new IRect(trackX0, y + 6, trackX1 - trackX0 + 1, 6), Pal.black);
    for (let i = 0; i <= 10; i++) {
      const tx = trackX0 + Math.trunc(thumbW / 2) + Math.trunc((trackX1 - trackX0 - thumbW) * i / 10);
      c.vline(tx, y + 20, y + (i % 5 === 0 ? 24 : 22), Pal.black);
    }
    let frac = 0;
    if (this.dragFraction !== null) frac = this.dragFraction;
    else if (m.duration > 0) frac = Math.min(1, m.position / m.duration);
    const tx = trackX0 + Math.trunc((trackX1 - trackX0 + 1 - thumbW) * frac);
    bevel(c, new IRect(tx, y, thumbW, 18), false);
    this.add('track', new IRect(trackX0, y, trackX1 - trackX0 + 1, 26));
  }

  private drawTransport() {
    const c = this.canvas, m = this.model, y = 138;
    const buttons: [Hit, (x: number, yy: number) => void][] = [
      ['play', (x, yy) => { for (let i = 0; i < 9; i++) c.fill(x - 2, yy - 4 + i, 5 - Math.abs(i - 4), 1, Pal.black); }],
      ['pause', (x, yy) => { c.fill(x - 3, yy - 4, 2, 9, Pal.black); c.fill(x + 1, yy - 4, 2, 9, Pal.black); }],
      ['stop', (x, yy) => c.fill(x - 3, yy - 3, 7, 7, Pal.black)],
      ['open', (x, yy) => {
        for (let i = 0; i < 4; i++) c.hline(x - i, x + i, yy - 4 + i, Pal.black);
        c.fill(x - 4, yy + 2, 9, 2, Pal.black);
      }],
    ];
    let x = 13;
    for (const [hit, icon] of buttons) {
      const r = new IRect(x, y, 28, 22);
      const down = this.pressed === hit && this.pressedInside;
      const active = (hit === 'play' && m.state === 'playing') || (hit === 'pause' && m.state === 'paused');
      bevel(c, r, down || active);
      const o = down || active ? 1 : 0;
      icon(r.x + r.w / 2 + o, r.y + r.h / 2 + o);
      this.add(hit, r);
      x += 31;
    }
    const bx = x + 12, by = y + 5;
    this.checkbox(bx, by, m.cheapSpeakers);
    const label = 'Cheap speakers';
    c.text(label, bx + 17, by, Pal.black);
    this.add('speakers', new IRect(bx, by - 2, 17 + c.textWidth(label) + 2, 16));
  }

  private drawHardwareGroup() {
    const c = this.canvas, top = 171, bottom = 245, gx0 = 13, gx1 = LAYOUT_W - 14;
    c.hline(gx0, gx1, top, Pal.black);
    c.hline(gx0, gx1, bottom, Pal.black);
    c.vline(gx0, top, bottom, Pal.black);
    c.vline(gx1, top, bottom, Pal.black);
    const label = ' Sound Hardware ';
    c.fill(gx0 + 6, top - 1, c.textWidth(label), 3, Pal.white);
    c.text(label, gx0 + 6, top - 6, Pal.black);
    for (const p of PROFILES) {
      const ry = top + 9 + p * 16;
      this.radio(gx0 + 8, ry, this.model.profile === p);
      c.text(radioLabel(p), gx0 + 26, ry, Pal.black);
      this.add(`radio${p}`, new IRect(gx0 + 6, ry - 2, gx1 - gx0 - 12, 16));
    }
  }

  private drawStatusBar() {
    const c = this.canvas, y = 252;
    c.hline(5, LAYOUT_W - 6, y, Pal.black);
    c.text(fit(c, this.host.notice ?? this.statusLine, LAYOUT_W - 20), 10, y + 3, Pal.black);
  }

  /** What the status bar says (unless the page has a notice). */
  get statusLine(): string { return this.model.statusText ?? this.hint; }

  private get hint(): string {
    switch (this.model.state) {
      case 'empty': return 'Drag a MIDI file onto this window, or File > Open.';
      case 'playing': return 'Playing.  Space = pause, 1/2/3/4 = hardware, S = speakers';
      case 'paused': return 'Paused.  Space = play';
      case 'stopped': return 'Stopped.  Space = play';
    }
  }

  // Flat widgets

  private checkbox(x: number, y: number, checked: boolean) {
    const c = this.canvas;
    c.fill(x, y, 12, 12, Pal.white);
    c.frame(new IRect(x, y, 12, 12), Pal.black);
    if (checked) { // Windows 3.1 used an X, not a tick.
      for (let i = 0; i < 8; i++) {
        c.pixel(x + 2 + i, y + 2 + i, Pal.black);
        c.pixel(x + 9 - i, y + 2 + i, Pal.black);
      }
    }
  }

  private radio(x: number, y: number, selected: boolean) {
    this.canvas.sprite(RADIO_ROWS, x, y, { '#': Pal.black, w: Pal.white });
    if (selected) this.canvas.sprite(RADIO_DOT, x + 4, y + 4, { '#': Pal.black });
  }

  // Pixel drop-down menus

  private entries(id: MenuID): MenuEntry[] {
    const m = this.model, host = this.host;
    switch (id) {
      case 'control':
        return [
          { title: '&Restore', enabled: host.scale !== 2, action: () => host.setScale(2) },
          { title: 'Mi&nimize', action: () => host.minimize() },
          { title: 'Ma&ximize', enabled: host.scale === 2, action: () => host.setScale(3) },
          SEPARATOR,
          { title: '&Close', action: () => host.minimize() }, // a web page can't quit
        ];
      case 0:
        return [
          { title: '&Open...', action: () => host.openFile() },
          ...host.webFileItems,
          { title: '&Export WAV...', enabled: m.midi !== null, action: () => host.exportWAV() },
          SEPARATOR,
          { title: '&Locate GM.SF2...', action: () => host.locateSoundFont() },
          { title: 'Locate Sound Canvas &ROMs...', action: () => host.locateCanvas() },
          SEPARATOR,
          { title: 'E&xit', action: () => host.minimize() },
        ];
      case 1: {
        const titles = ['Windows &3.1 - Sound Blaster (OPL2 FM)', 'Windows &95 - Sound Blaster 16 (OPL3 FM)',
          'Windows 98/&XP - GS Wavetable SW Synth', 'Roland Sound Canvas'];
        return [
          ...PROFILES.map(p => ({ title: titles[p], checked: m.profile === p, action: () => host.chooseProfile(p) })),
          SEPARATOR,
          { title: 'Cheap &speakers', checked: m.cheapSpeakers, action: () => m.setCheapSpeakers(!m.cheapSpeakers) },
        ];
      }
      case 2: {
        const titles = ['&Auto (like Windows did)', '&Base-level only (ch 13-16)', '&Extended only (ch 1-10)',
          'All &16 channels'];
        return MAPPER_MODES.map(mode => ({ title: titles[mode], checked: m.mapper === mode, action: () => m.setMapper(mode) }));
      }
      default:
        return [{ title: '&About RetroMIDI...', action: () => host.showAbout() }];
    }
  }

  private open(id: MenuID, highlightFirst = false) {
    this.openMenu = id;
    this.menuEntries = this.entries(id);
    const first = this.menuEntries.findIndex(e => !e.separator);
    this.menuHover = highlightFirst && first >= 0 ? first : null;
    this.menuRect = null; // the old menu's hit areas; rebuilt on the next draw
    this.menuItemRects = [];
  }

  closeMenu() {
    if (this.openMenu === null) return;
    this.openMenu = null;
    this.menuHover = null;
    this.menuRect = null;
    this.menuItemRects = [];
  }

  private choose(index: number) {
    const e = this.menuEntries[index];
    if (!e || e.separator || e.enabled === false) return;
    this.closeMenu();
    e.action?.();
  }

  private drawOpenMenu() {
    const id = this.openMenu;
    if (id === null) return;
    this.menuEntries = this.entries(id);
    const c = this.canvas, itemH = 14, sepH = 5, gutter = 16;
    const widths = this.menuEntries.filter(e => !e.separator).map(e => c.textWidth(stripMnemonic(e.title)));
    const textW = widths.length ? Math.max(...widths) : 40;
    const w = 1 + gutter + textW + 16 + 1;
    // Items run edge to edge inside the 1px frame, so a highlight meets the border with no white strip.
    const h = 1 + this.menuEntries.reduce((s, e) => s + (e.separator ? sepH : itemH), 0) + 1;
    let x: number, y: number;
    if (id === 'control') { x = 4; y = 23; } else { x = this.menuTitleRects[id]?.x ?? 7; y = 40; }
    x = Math.min(x, LAYOUT_W - 4 - w - 2);
    const r = new IRect(x, y, w, h);
    c.fill(x + 2, y + 2, w, h, Pal.dark); // drop shadow
    c.fillRect(r, Pal.white);
    c.frame(r, Pal.black);
    this.menuRect = r;
    this.menuItemRects = [];
    let cy = y + 1;
    this.menuEntries.forEach((e, i) => {
      if (e.separator) {
        c.hline(x + 1, x + w - 2, cy + 2, Pal.black);
        this.menuItemRects.push(new IRect(x + 1, cy, w - 2, sepH));
        cy += sepH;
        return;
      }
      const ir = new IRect(x + 1, cy, w - 2, itemH);
      const lit = this.menuHover === i;
      if (lit) c.fillRect(ir, Pal.navy);
      const enabled = e.enabled !== false;
      const ink = enabled ? (lit ? Pal.white : Pal.black) : (lit ? Pal.gray : Pal.dark);
      if (e.checked) checkmark(c, x + 5, cy + 4, ink);
      mnemonicText(c, e.title, x + 1 + gutter, cy + 1, ink);
      this.menuItemRects.push(ir);
      cy += itemH;
    });
  }

  private menuItem(px: number, py: number): number | null {
    if (!this.menuRect?.contains(px, py)) return null;
    const i = this.menuItemRects.findIndex(r => r.contains(px, py));
    if (i < 0 || i >= this.menuEntries.length) return null;
    return this.menuEntries[i].separator ? null : i;
  }

  private menuTitle(px: number, py: number): MenuID | null {
    const i = this.menuTitleRects.findIndex(r => r.contains(px, py));
    if (i >= 0) return i;
    if (new IRect(5, 5, 18, 18).contains(px, py)) return 'control';
    return null;
  }

  private insideMenu(px: number, py: number) { return this.menuRect?.contains(px, py) ?? false; }

  /** While a menu is open, hovering another menu title switches to it, as in Windows. */
  private trackMenu(px: number, py: number) {
    const t = this.insideMenu(px, py) ? null : this.menuTitle(px, py);
    if (t !== null && t !== this.openMenu) {
      this.open(t);
    } else {
      this.menuHover = this.menuItem(px, py);
    }
  }

  private moveHover(step: number) {
    const n = this.menuEntries.length;
    if (n === 0) return;
    let i = this.menuHover ?? (step > 0 ? -1 : n);
    for (let k = 0; k < n; k++) {
      i = (i + step + n) % n;
      if (!this.menuEntries[i].separator) { this.menuHover = i; break; }
    }
  }

  private switchMenu(step: number) {
    const order: MenuID[] = ['control', 0, 1, 2, 3];
    const i = order.indexOf(this.openMenu!);
    if (i < 0) return;
    this.open(order[(i + step + order.length) % order.length], true);
  }

  // Pointer (coordinates in the bitmap; `pointerDown` gets the click count)

  /** What's at a bitmap point (for telling double-clicks from clicks on neighbouring controls). */
  hitAt(bx: number, by: number): Hit | null { return this.hit(bx + INSET, by + INSET); }

  private hit(px: number, py: number): Hit | null {
    for (let i = this.hits.length - 1; i >= 0; i--) if (this.hits[i][1].contains(px, py)) return this.hits[i][0];
    return null;
  }

  private trackFraction(x: number): number {
    const span = this.trackX1 - this.trackX0 + 1 - this.thumbW;
    return Math.min(1, Math.max(0, (x - this.trackX0 - Math.trunc(this.thumbW / 2)) / span));
  }

  pointerDown(bx: number, by: number, clicks: number) {
    const px = bx + INSET, py = by + INSET;
    const current = this.openMenu;
    if (current !== null) {
      if (this.insideMenu(px, py)) {
        this.trackMenu(px, py); // chosen on release
      } else {
        const t = this.menuTitle(px, py);
        if (t === null) {
          this.closeMenu(); // a click outside only closes the menu
        } else if (t === current) {
          if (t === 'control' && clicks >= 2) this.host.minimize();
          this.closeMenu();
        } else {
          this.open(t);
        }
      }
      return;
    }
    const h = this.hit(px, py);
    if (h === null) return;
    if (h === 'title') {
      this.host.beginDrag();
    } else if (h === 'controlBox') {
      if (clicks >= 2) this.host.minimize(); else this.open('control');
    } else if (h.startsWith('menu')) {
      this.open(Number(h.slice(4)));
    } else if (h === 'track') {
      if (!this.model.midi) return;
      this.pressed = 'track';
      this.dragFraction = this.trackFraction(px);
    } else {
      this.pressed = h;
      this.pressedInside = true;
    }
  }

  /** The pointer moved, with the button held (`dragging`) or not. */
  pointerMove(bx: number, by: number, dragging: boolean) {
    const px = bx + INSET, py = by + INSET;
    if (this.openMenu !== null) { this.trackMenu(px, py); return; }
    if (!dragging) return;
    if (this.pressed === 'track') this.dragFraction = this.trackFraction(px);
    else if (this.pressed !== null) this.pressedInside = this.hit(px, py) === this.pressed;
  }

  pointerUp(bx: number, by: number) {
    const px = bx + INSET, py = by + INSET;
    if (this.openMenu !== null) {
      this.pressed = null;
      this.pressedInside = false;
      this.dragFraction = null;
      const i = this.menuItem(px, py);
      if (i !== null) {
        this.choose(i);
      } else if (this.menuTitle(px, py) === null && !(this.menuRect?.contains(px, py) ?? false)) {
        this.closeMenu(); // pressed on a title, released elsewhere
      }
      return;
    }
    if (this.pressed === 'track' && this.dragFraction !== null) {
      this.model.seek(this.dragFraction * this.model.duration);
    } else if (this.pressed !== null && this.hit(px, py) === this.pressed) {
      this.perform(this.pressed);
    }
    this.pressed = null;
    this.pressedInside = false;
    this.dragFraction = null;
  }

  /** The pointer was taken away (a gesture the browser claimed, or the window lost focus). */
  pointerCancel() {
    this.pressed = null;
    this.pressedInside = false;
    this.dragFraction = null;
  }

  private perform(h: Hit) {
    const m = this.model;
    switch (h) {
      case 'play': m.play(); break;
      case 'pause': m.togglePlay(); break;
      case 'stop': m.stop(); break;
      case 'open': this.host.openFile(); break;
      case 'speakers': m.setCheapSpeakers(!m.cheapSpeakers); break;
      case 'minimize': this.host.minimize(); break;
      case 'maximize': this.host.setScale(this.host.scale === 2 ? 3 : 2); break;
      default:
        if (h.startsWith('radio')) this.host.chooseProfile(Number(h.slice(5)) as Profile);
    }
  }

  // Keyboard. Returns whether the key was used (so the page can stop the browser's default).

  keyDown(k: Key): boolean {
    const m = this.model;
    if (this.openMenu !== null) {
      if (k.repeat && k.key !== 'up' && k.key !== 'down') return true; // a held Alt+S must not pick "&speakers"
      switch (k.key) {
        case 'escape': this.closeMenu(); break;
        case 'up': this.moveHover(-1); break;
        case 'down': this.moveHover(1); break;
        case 'left': this.switchMenu(-1); break;
        case 'right': this.switchMenu(1); break;
        case 'enter': if (this.menuHover !== null) this.choose(this.menuHover); break;
        default: {
          const i = this.menuEntries.findIndex(e => mnemonic(e.title) === k.key && e.enabled !== false);
          if (i >= 0) this.choose(i);
        }
      }
      return true;
    }
    // Alt+letter opens a menu; Alt+Space the control menu; F10 opens File.
    if (k.alt) {
      if (k.key === ' ') { this.open('control', true); return true; }
      const i = MENU_TITLES.findIndex(t => mnemonic(t) === k.key);
      if (i >= 0) { this.open(i, true); return true; }
      return false;
    }
    if (k.key === 'f10') { this.open(0, true); return true; }
    switch (k.key) {
      case ' ': m.togglePlay(); return true;
      case '1': this.host.chooseProfile(Profile.Win31); return true;
      case '2': this.host.chooseProfile(Profile.Win95); return true;
      case '3': this.host.chooseProfile(Profile.Win98); return true;
      case '4': this.host.chooseProfile(Profile.SoundCanvas); return true;
      case 's': m.setCheapSpeakers(!m.cheapSpeakers); return true;
      case 'left': m.seek(m.position - 5); return true;
      case 'right': m.seek(m.position + 5); return true;
    }
    return false;
  }

  /** Opens a menu with an item highlighted, for the pixel tests (like --snapshot --menu). */
  previewMenu(id: MenuID, hover: number | null) {
    this.render(); // lays out the menu titles
    this.open(id);
    this.menuHover = hover;
  }
}

const RADIO_ROWS = [
  '....####....',
  '..##wwww##..',
  '.#wwwwwwww#.',
  '.#wwwwwwww#.',
  '#wwwwwwwwww#',
  '#wwwwwwwwww#',
  '#wwwwwwwwww#',
  '#wwwwwwwwww#',
  '.#wwwwwwww#.',
  '.#wwwwwwww#.',
  '..##wwww##..',
  '....####....',
];
const RADIO_DOT = ['.##.', '####', '####', '.##.'];

export function clock(s: number): string {
  const t = Math.max(0, Math.floor(s));
  return `${Math.trunc(t / 60)}:${String(t % 60).padStart(2, '0')}`;
}
