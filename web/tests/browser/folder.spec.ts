// The sample folder on the desktop: double-click it, then a song, and the song plays with the
// settings it comes with. The tests put their own songs (the fixtures) in it.
import { expect, type Page, test } from '@playwright/test';
import { at, clickAt, dropFixture, openApp } from './helpers';

const state = (page: Page) => page.evaluate(() => {
  const { model, app } = (window as any).retromidi;
  return {
    file: model.fileName, state: model.state, profile: model.profile, mapper: model.mapper, speakers: model.cheapSpeakers,
    folder: app.windows.some((l: any) => l.folder), front: app.top?.folder ? 'folder' : 'player', active: app.active, dialog: app.dialog?.d.kind ?? null,
  };
});

/** CSS pixels per bitmap pixel of the player and of each window on the desktop. */
const scales = (page: Page) => page.evaluate(() => {
  const { app } = (window as any).retromidi;
  return { player: app.k / devicePixelRatio, windows: app.windows.map((l: any) => l.k / devicePixelRatio) as number[] };
});

/** CSS point of bitmap pixel (bx, by) of the folder's icon or window. */
const point = (page: Page, which: 'icon' | 'window', bx: number, by: number) => page.evaluate(({ which, bx, by }) => {
  const app = (window as any).retromidi.app, l = which === 'icon' ? app.icons[0].layer : app.top;
  const r = app.screen.getBoundingClientRect(), css = r.width / app.devW;
  return { x: r.left + (l.x + (bx + 0.5) * l.k) * css, y: r.top + (l.y + (by + 0.5) * l.k) * css };
}, { which, bx, by });

/** The middle of song `i`'s icon in the folder window. */
const song = (page: Page, i: number) => page.evaluate(i => {
  const w = (window as any).retromidi.app.top.folder, col = i % w.cols, row = Math.floor(i / w.cols);
  return [((w.canvas.width - w.cols * 80) >> 1) + col * 80 + 40, 21 + 6 + row * 66 + 16];
}, i);

async function dblclick(page: Page, which: 'icon' | 'window', bx: number, by: number) {
  const p = await point(page, which, bx, by);
  await page.mouse.dblclick(p.x, p.y);
}

test.beforeEach(async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const { model, app } = (window as any).retromidi;
    model.remembersLevels = false;
    app.setSamples([{
      title: 'Sample MIDIs',
      songs: [
        { name: 'DUAL.MID', url: '/fixtures/dual.mid', preset: { profile: 1, speakers: true, mapper: 3 } },
        { name: 'SCALE.MID', url: '/fixtures/scale.mid', preset: {} },
        { name: 'GONE.MID', url: '/gone/gone.mid', preset: { profile: 1 } },
        { name: 'WAVETABLE.MID', url: '/fixtures/dual.mid', preset: { profile: 2, speakers: false } },
      ],
    }]);
  });
});

test('double-clicking the folder opens it; a song plays with its settings, and the player comes to the front', async ({ page }) => {
  expect(await state(page)).toMatchObject({ folder: false, active: true });
  await dblclick(page, 'icon', 36, 16);
  expect(await state(page)).toMatchObject({ folder: true, front: 'folder', active: false });

  const [x, y] = await song(page, 0);
  await dblclick(page, 'window', x, y);
  await expect.poll(async () => (await state(page)).file).toBe('DUAL.MID');
  expect(await state(page)).toMatchObject({ state: 'playing', profile: 1, speakers: true, mapper: 3, front: 'player', active: true });
  // Kept for next time, like any change of settings.
  expect(await page.evaluate(() => localStorage.getItem('retromidi.profile'))).toBe('1');
});

test('a song without settings leaves them as they were; keys choose and open songs; Escape closes', async ({ page }) => {
  await page.keyboard.press('2'); // Windows 95, chosen by the visitor
  await page.keyboard.press('s');
  await dblclick(page, 'icon', 36, 16);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await state(page)).file).toBe('SCALE.MID');
  expect(await state(page)).toMatchObject({ profile: 1, speakers: true, mapper: 0 });

  await dblclick(page, 'icon', 36, 16); // brings it back to the front
  expect((await state(page)).front).toBe('folder');
  await page.keyboard.press(' '); // a key the folder doesn't use works the player
  expect((await state(page)).state).toBe('paused');
  await page.keyboard.press('Escape');
  expect((await state(page)).folder).toBe(false);
});

test("a song that can't be fetched says so and changes nothing", async ({ page }) => {
  await page.route('**/gone/gone.mid', route => route.fulfill({ status: 404 }));
  await dblclick(page, 'icon', 36, 16);
  const [x, y] = await song(page, 2);
  await dblclick(page, 'window', x, y);
  await expect.poll(() => page.evaluate(() => (window as any).retromidi.app.view.statusLine)).toBe("Can't open GONE.MID: the server answered 404");
  expect(await state(page)).toMatchObject({ file: null, profile: 0 });
});

test("a Windows 98 song waits for GM.SF2, asking for it when it can't be had", async ({ page }) => {
  await dblclick(page, 'icon', 36, 16);
  const [x, y] = await song(page, 3);
  await dblclick(page, 'window', x, y);
  await expect.poll(async () => (await state(page)).file).toBe('WAVETABLE.MID');
  expect((await state(page)).profile).toBe(2);
  // Both of the tests' GM.SF2 sources are missing: the progress box, then the prompt.
  await expect.poll(async () => (await state(page)).dialog, { timeout: 15_000 }).toBe('MessageBox');
});

test("an album's text file opens in Notepad, which scrolls, and closes with Escape", async ({ page }) => {
  const top = () => page.evaluate(() => {
    const l = (window as any).retromidi.app.top;
    return { notepad: !!l.notepad, row: l.notepad?.row ?? null, columns: l.notepad ? (l.bitmap.width - 21) >> 3 : null };
  });
  // Room for 80 columns and 25 lines at the player's scale.
  await page.setViewportSize({ width: 1400, height: 960 });
  await expect.poll(() => page.evaluate(() => (window as any).retromidi.app.devW / devicePixelRatio)).toBe(1400);
  await page.evaluate(() => {
    const { app } = (window as any).retromidi;
    const text = Array.from({ length: 90 }, (_, i) => `Line ${i + 1} ░▒▓█`).join('\r\n');
    app.setSamples([{ ...app.albums[0], docs: [{ name: 'README.NFO', text }] }]);
  });
  await dblclick(page, 'icon', 36, 16);
  await expect(page.locator('.status')).toContainText('Sample MIDIs: 4 songs and 1 text file.');
  const [x, y] = await song(page, 4); // after the four songs
  await dblclick(page, 'window', x, y);
  expect(await top()).toEqual({ notepad: true, row: 0, columns: 80 });
  expect(await state(page)).toMatchObject({ file: null, active: false });
  expect(await scales(page)).toEqual({ player: 2, windows: [2, 2, 2] });
  await expect(page.locator('.status')).toContainText('Notepad - README.NFO. Line 1 Line 2');

  await page.keyboard.press('PageDown');
  expect((await top()).row).toBe(24);
  const inside = await point(page, 'window', 200, 200);
  await page.mouse.move(inside.x, inside.y);
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => (await top()).row).toBe(27);
  await page.keyboard.press(' '); // a key Notepad doesn't use works the player (nothing to play here)
  await page.keyboard.press('Alt+h');
  await page.keyboard.press('Enter');
  expect((await state(page)).dialog).toBe('MessageBox');
  await page.keyboard.press('Enter');
  expect(await top()).toMatchObject({ notepad: true, row: 27 });

  // The folder's icon brings the same Notepad back to the front instead of opening another.
  const folder = await page.evaluate(() => {
    const { app } = (window as any).retromidi;
    app.raise(app.windows.find((l: any) => l.folder));
    app.redraw();
    return app.windows.length;
  });
  await page.keyboard.press('Enter'); // README.NFO is still selected
  expect(await top()).toMatchObject({ notepad: true, row: 27 });
  expect(await page.evaluate(() => (window as any).retromidi.app.windows.length)).toBe(folder);
  await page.keyboard.press('Escape');
  expect(await top()).toMatchObject({ notepad: false });
  expect((await state(page)).front).toBe('folder');
});

test('Notepad is drawn at the same scale as the player and the folder, on any screen; a small one scrolls sideways', async ({ page }) => {
  await page.evaluate(() => {
    const { app } = (window as any).retromidi;
    app.setSamples([{ ...app.albums[0], docs: [{ name: 'WIDE.TXT', text: ('0123456789'.repeat(12) + '\n').repeat(40) }] }]);
  });
  await dblclick(page, 'icon', 36, 16);
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  const notepad = () => page.evaluate(() => {
    const { app } = (window as any).retromidi, l = app.top;
    return { col: l.notepad.col, fits: l.x >= 0 && l.y >= 0 && l.x + l.w <= app.devW && l.y + l.h <= app.devH, maximized: l.notepad.maximized };
  });
  const seen = new Set<number>();
  for (const [width, height] of [[1280, 720], [640, 512], [2000, 1200]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => (window as any).retromidi.app.devW / devicePixelRatio)).toBe(width);
    const { player, windows } = await scales(page);
    expect(windows).toEqual([player, player, player]); // the player, the folder and Notepad
    expect(await notepad()).toMatchObject({ fits: true });
    seen.add(player);
  }
  expect(seen.size).toBeGreaterThan(1); // the small screen made everything smaller together
  // Maximize (3x) scales every window together too.
  await page.evaluate(() => { const { app } = (window as any).retromidi; app.setScale(3); });
  expect(await scales(page)).toEqual({ player: 3, windows: [3, 3, 3] });
  await page.keyboard.press('ArrowRight'); // wider than the window: the text scrolls sideways
  expect(await notepad()).toMatchObject({ col: 4, fits: true });
  await dblclick(page, 'window', 100, 9);
  expect(await notepad()).toMatchObject({ maximized: true, fits: true });
  expect(await scales(page)).toEqual({ player: 3, windows: [3, 3, 3] });
});

test('minimizing Notepad leaves its icon at the bottom left; double-clicking the icon brings it back as it was', async ({ page }) => {
  const desk = () => page.evaluate(() => {
    const { app } = (window as any).retromidi, r = app.screen.getBoundingClientRect(), css = r.width / app.devW;
    const icons = [...(app.minimized ? [app.icon] : []), ...app.shelved.map((l: any) => l.icon)];
    return {
      open: app.windows.filter((l: any) => l.notepad).length, shelved: app.shelved.length, row: app.shelved[0]?.notepad.row ?? app.top?.notepad?.row,
      // Each icon's left edge and its gap below, in CSS pixels, and where to click it.
      icons: icons.map((l: any) => ({ left: Math.round(l.x * css), below: Math.round((app.devH - l.y - l.h) * css), x: (l.x + l.w / 2) * css, y: (l.y + 16 * l.k) * css })),
    };
  });
  await page.evaluate(() => {
    const { app } = (window as any).retromidi;
    const doc = { name: 'README.TXT', text: Array.from({ length: 90 }, (_, i) => `Line ${i + 1}`).join('\n') };
    app.setSamples([{ ...app.albums[0], docs: [doc] }]);
    app.openDoc(doc);
  });
  await page.keyboard.press('PageDown');
  const row = (await desk()).row;
  expect(row).toBeGreaterThan(0);
  const width = await page.evaluate(() => (window as any).retromidi.app.top.bitmap.width);
  const button = await point(page, 'window', width - 29, 9);
  await page.mouse.click(button.x, button.y);
  let d = await desk();
  expect(d).toMatchObject({ open: 0, shelved: 1, row, icons: [{ left: 8, below: 8 }] });

  // The player's own icon takes the corner; Notepad's moves along.
  await page.keyboard.press('Alt+ ');
  await page.keyboard.press('n');
  d = await desk();
  expect(d.icons.map(i => i.below)).toEqual([8, 8]);
  expect(d.icons[0].left).toBe(8);
  expect(d.icons[1].left).toBeGreaterThan(8 + 72);

  await page.mouse.dblclick(d.icons[1].x, d.icons[1].y);
  expect(await desk()).toMatchObject({ open: 1, shelved: 0, row });
  expect(await point(page, 'window', width - 29, 9)).toEqual(button);

  // Minimized again, opening the file from its folder restores that Notepad too. Exit really closes it.
  await page.mouse.click(button.x, button.y);
  await page.evaluate(() => { const { app } = (window as any).retromidi; app.openDoc(app.albums[0].docs[0]); });
  expect(await desk()).toMatchObject({ open: 1, shelved: 0, row });
  await page.keyboard.press('Alt+f');
  await page.keyboard.press('x');
  expect(await desk()).toMatchObject({ open: 0, shelved: 0 });
});

test('on a phone, a text file with a narrower layout shows that one, with nothing to scroll sideways', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 760 }, deviceScaleFactor: 3, hasTouch: true });
  try {
    await openApp(page);
    const shown = () => page.evaluate(() => {
      const { app } = (window as any).retromidi, l = app.top, n = l.notepad;
      return { columns: n.columns, sideways: n.maxCol, scale: l.k === app.k, onScreen: l.x >= 0 && l.x + l.w <= app.devW };
    });
    await page.evaluate(() => {
      const { app } = (window as any).retromidi;
      const doc = { name: 'RELEASE.NFO', text: ('W'.repeat(76) + '\n').repeat(30), narrower: [('n'.repeat(36) + '\n').repeat(60)] };
      app.setSamples([{ title: 'Phone', songs: [{ name: 'Scale.mid', url: '/fixtures/scale.mid', preset: {} }], docs: [doc] }]);
      app.openDoc(doc);
    });
    expect(await shown()).toEqual({ columns: 36, sideways: 0, scale: true, onScreen: true });
    for (const width of [360, 320]) { // smaller phones
      await page.setViewportSize({ width, height: 640 });
      await expect.poll(() => page.evaluate(() => Math.round((window as any).retromidi.app.devW / devicePixelRatio))).toBe(width);
      expect(await shown()).toEqual({ columns: 36, sideways: 0, scale: true, onScreen: true });
    }
    await page.setViewportSize({ width: 844, height: 390 }); // turned sideways: room for the wide one
    await expect.poll(async () => (await shown()).columns).toBe(76);
    expect(await shown()).toEqual({ columns: 76, sideways: 0, scale: true, onScreen: true });
  } finally { await page.close(); }
});

test('Notepad is only as wide as the layout it shows, with desktop left on both sides', async ({ browser }) => {
  // Too narrow for the 76 column layout at the player's scale, far wider than the 36 column one needs.
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2 });
  try {
    await openApp(page);
    const shown = () => page.evaluate(() => {
      const { app } = (window as any).retromidi, l = app.top, n = l.notepad;
      return {
        columns: n.columns, sideways: n.maxCol, visible: (l.bitmap.width - 23) >> 3,
        left: Math.round(l.x / l.k), right: Math.round((app.devW - l.x - l.w) / l.k), desktop: Math.floor(app.devW / l.k),
      };
    });
    await page.evaluate(() => {
      const { app } = (window as any).retromidi;
      const doc = { name: 'RELEASE.NFO', text: ('W'.repeat(76) + '\n').repeat(30), narrower: [('n'.repeat(36) + '\n').repeat(60)] };
      app.setSamples([{ title: 'Desk', songs: [{ name: 'Scale.mid', url: '/fixtures/scale.mid', preset: {} }], docs: [doc] }]);
      app.openDoc(doc);
    });
    const narrow = await shown();
    expect(narrow.desktop).toBeLessThan(631); // the premise: no room for 76 columns
    expect(narrow).toMatchObject({ columns: 36, sideways: 0, visible: 40 });
    expect(narrow.left).toBeGreaterThan(100);
    expect(Math.abs(narrow.left - narrow.right)).toBeLessThanOrEqual(1); // in the middle

    await page.setViewportSize({ width: 1440, height: 900 }); // room for the wide layout
    await expect.poll(async () => (await shown()).columns).toBe(76);
    const wide = await shown();
    expect(wide).toMatchObject({ sideways: 0, visible: 80 });
    expect(Math.min(wide.left, wide.right)).toBeGreaterThanOrEqual(8); // still clear of both edges
  } finally { await page.close(); }
});

test('no samples: no folder', async ({ page }) => {
  await page.evaluate(() => (window as any).retromidi.app.setSamples([{ title: 'Sample MIDIs', songs: [] }]));
  expect(await page.evaluate(() => (window as any).retromidi.app.icons.length)).toBe(0);
});

test('File opens the group on a small desktop. Dragging its caption moves just that window', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 512 });
  await expect.poll(() => page.evaluate(() => (window as any).retromidi.app.devW / devicePixelRatio)).toBe(640);
  await clickAt(page, 8, 27);
  await clickAt(page, 40, 58);
  expect((await state(page)).front).toBe('folder');
  const start = await point(page, 'window', 80, 9);
  const player = await at(page, 80, 9);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x - 50, start.y - 40, { steps: 5 });
  await page.mouse.up();
  expect(await point(page, 'window', 80, 9)).toEqual({ x: start.x - 50, y: start.y - 40 });
  expect(await at(page, 80, 9)).toEqual(player);
  await dblclick(page, 'window', 80, 9);
  expect(await page.evaluate(() => (window as any).retromidi.app.top.folder.maximized)).toBe(true);
  await dblclick(page, 'window', 80, 9);
  expect(await point(page, 'window', 80, 9)).toEqual({ x: start.x - 50, y: start.y - 40 });
});

test('click selects, dragging off the window cancels, dropping on the player opens with presets', async ({ page }) => {
  await dblclick(page, 'icon', 44, 16);
  const [x, y] = await song(page, 1);
  const second = await point(page, 'window', x, y);
  await page.mouse.click(second.x, second.y);
  await expect(page.locator('.status')).toContainText('SCALE.MID is selected');
  expect((await state(page)).file).toBeNull();
  const [a, b] = await song(page, 0);
  const first = await point(page, 'window', a, b);
  for (const dest of [{ x: 20, y: 20 }, await at(page, 70, 65)]) {
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    await page.mouse.move(dest.x, dest.y, { steps: 6 });
    expect(await page.evaluate(() => (window as any).retromidi.app.view.dropHover)).toBe(dest.x !== 20);
    await page.mouse.up();
    if (dest.x === 20) expect((await state(page)).file).toBeNull();
  }
  await expect.poll(() => state(page)).toMatchObject({ file: 'DUAL.MID', profile: 1, speakers: true, front: 'player' });
});

test('each album has its own window and the Albums group opens it again', async ({ page }) => {
  await page.evaluate(() => {
    const { app } = (window as any).retromidi;
    app.setSamples([app.albums[0], { title: 'Second Album', songs: app.albums[0].songs.slice(1) }]);
  });
  await dblclick(page, 'icon', 44, 16);
  await page.keyboard.press('Alt+f');
  await page.keyboard.press('a');
  await expect(page.locator('.status')).toContainText('2 albums');
  const [x, y] = await song(page, 1);
  await dblclick(page, 'window', x, y);
  await expect(page.locator('.status')).toContainText('Second Album');
  await dblclick(page, 'icon', 44, 16);
  await expect(page.locator('.status')).toContainText('Sample MIDIs: 4 songs');
  expect(await page.evaluate(() => (window as any).retromidi.app.windows.length)).toBe(4);
});

test('dialog arrows leave the underlying album selection alone', async ({ page }) => {
  await dblclick(page, 'icon', 44, 16);
  await page.keyboard.press('3');
  await expect.poll(async () => (await state(page)).dialog).toBe('MessageBox');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await expect(page.locator('.status')).toContainText('DUAL.MID is selected');
});

test('File Info also works for untagged user files', async ({ page }) => {
  await dropFixture(page, 'scale.mid');
  await expect.poll(async () => (await state(page)).file).toBe('SCALE.MID');
  await page.keyboard.press('Alt+f');
  await page.keyboard.press('i');
  await expect(page.locator('.status')).toContainText('File: SCALE.MID');
  await expect(page.locator('.status')).not.toContainText('Composer');
  await page.keyboard.press('Enter');
  expect((await state(page)).dialog).toBeNull();
});

test('one tap opens an album, one tap selects a song, two taps play it', async ({ browser }) => {
  const page = await browser.newPage({ hasTouch: true });
  try {
    await openApp(page);
    await page.evaluate(() => (window as any).retromidi.app.setSamples([
      { title: 'Touch', songs: [{ name: 'Scale.mid', url: '/fixtures/scale.mid', preset: {} }] },
    ]));
    const icon = await point(page, 'icon', 44, 16);
    await page.touchscreen.tap(icon.x, icon.y);
    const [x, y] = await song(page, 0);
    const item = await point(page, 'window', x, y);
    await page.touchscreen.tap(item.x, item.y);
    expect(await state(page)).toMatchObject({ file: null, front: 'folder' });
    await page.touchscreen.tap(item.x + 10, item.y + 6);
    await expect.poll(async () => (await state(page)).file).toBe('SCALE.MID');
  } finally { await page.close(); }
});

test('the actual bundled album URLs are same-origin files and load in the player', async ({ page }) => {
  await page.reload(); // discard the fixture albums
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached' });
  const tracks = await page.evaluate(() => {
    const { app, model } = (window as any).retromidi;
    model.out.setMuted(true);
    return app.albums.flatMap((a: any) => a.songs) as { name: string; url: string }[];
  });
  test.skip(!tracks.length, 'No albums included in this build');
  for (const t of tracks) expect(t.url).toMatch(/^\//);
  await dblclick(page, 'icon', 44, 16);
  const [x, y] = await song(page, 0);
  await dblclick(page, 'window', x, y);
  await expect.poll(async () => (await state(page)).file).toBe(tracks[0].name.toUpperCase());
});

test('large albums scroll, and minimizing preserves position and selection', async ({ page }) => {
  await page.evaluate(() => {
    const { app } = (window as any).retromidi;
    const songs = Array.from({ length: 30 }, (_, i) => ({ name: (i + 1) + '.mid', url: '/fixtures/dual.mid', preset: {} }));
    app.setSamples([{ title: 'Anthology', songs }]);
  });
  await dblclick(page, 'icon', 44, 16);
  const width = await page.evaluate(() => (window as any).retromidi.app.top.bitmap.width);
  const thumb = await point(page, 'window', width - 9, 40);
  const bottom = await point(page, 'window', width - 9, 335);
  await page.mouse.move(thumb.x, thumb.y);
  await page.mouse.down();
  await page.mouse.move(bottom.x, bottom.y, { steps: 5 });
  await page.mouse.up();
  const last = await point(page, 'window', 220, 27 + 4 * 66 + 16);
  await page.mouse.click(last.x, last.y);
  await expect(page.locator('.status')).toContainText('30.mid is selected');
  const min = await point(page, 'window', width - 29, 9);
  await page.mouse.click(min.x, min.y);
  expect((await state(page)).folder).toBe(false);
  await dblclick(page, 'icon', 44, 16);
  await expect(page.locator('.status')).toContainText('30.mid is selected');
  expect(await point(page, 'window', width - 29, 9)).toEqual(min);
});

test('a finger can drag a song to the player without a second tap', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Continuous touchscreen gestures use CDP');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', p?: { x: number; y: number }) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] });
  await touch('touchStart', await point(page, 'icon', 44, 16));
  await touch('touchEnd');
  const [x, y] = await song(page, 1);
  await touch('touchStart', await point(page, 'window', x, y));
  await touch('touchMove', await at(page, 70, 65));
  await expect.poll(() => page.evaluate(() => (window as any).retromidi.app.view.dropHover)).toBe(true);
  expect((await state(page)).file).toBeNull();
  await touch('touchEnd');
  await expect.poll(async () => (await state(page)).file).toBe('SCALE.MID');
});
