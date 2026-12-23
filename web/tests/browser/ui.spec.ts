// The window behaves like the Mac app's: mouse, keyboard, menus, drag and drop, file pickers,
// minimize, dialogs and Export WAV. Points are in the window's 1x bitmap.
import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import { PNG } from 'pngjs';
import { at, clickAt, dropFixture, openApp, repo } from './helpers';

const state = (page: Page) => page.evaluate(() => {
  const { model, app } = (window as any).retromidi;
  return {
    state: model.state, file: model.fileName, profile: model.profile, mapper: model.mapper,
    speakers: model.cheapSpeakers, position: model.position, duration: model.duration,
    menu: app.view.menuIsOpen, dialog: app.dialog?.d.kind ?? null, scale: app.scale,
    status: app.view.statusLine,
    minimized: app.minimized,
  };
});

test.beforeEach(async ({ page }) => {
  await openApp(page);
});

test('dropping a file plays it; buttons, track and radios work', async ({ page }) => {
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await state(page)).position, { timeout: 20_000 }).toBeGreaterThan(0.2);
  expect(await state(page)).toMatchObject({ state: 'playing', file: 'DUAL.MID' });

  await clickAt(page, 53, 144); // Pause
  expect((await state(page)).state).toBe('paused');
  await clickAt(page, 22, 144); // Play
  expect((await state(page)).state).toBe('playing');

  // Drag the thumb to the middle of the track and let go: seeks there.
  const from = await at(page, 20, 112), to = await at(page, 155, 112);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
  const s = await state(page);
  expect(s.position).toBeGreaterThan(s.duration * 0.4);

  await clickAt(page, 60, 197); // Windows 95 radio
  expect((await state(page)).profile).toBe(1);
  await clickAt(page, 151, 145); // Cheap speakers
  expect((await state(page)).speakers).toBe(true);
  await clickAt(page, 84, 144); // Stop
  expect(await state(page)).toMatchObject({ state: 'stopped', position: 0 });
});

test('keyboard: shortcuts, Alt menus with arrows and mnemonics', async ({ page }) => {
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await state(page)).state).toBe('playing');
  await page.keyboard.press('5');
  expect((await state(page)).profile).toBe(4); // the PC speaker
  await page.keyboard.press('2');
  await page.keyboard.press('s');
  expect(await state(page)).toMatchObject({ profile: 1, speakers: true });
  await page.keyboard.press(' ');
  expect((await state(page)).state).toBe('paused');

  await page.keyboard.press('Alt+m'); // Mapper menu, first item lit
  expect((await state(page)).menu).toBe(true);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter'); // Base-level only
  expect(await state(page)).toMatchObject({ menu: false, mapper: 1 });

  await page.keyboard.press('Alt+s'); // Synth menu; "1" isn't a mnemonic but "3" is
  await page.keyboard.press('9');
  expect(await state(page)).toMatchObject({ menu: false, profile: 1 });
  await page.keyboard.press('F10'); // File; Right goes to Synth, Escape closes
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  expect((await state(page)).menu).toBe(false);
});

test('menus open on click, follow the pointer and choose on release', async ({ page }) => {
  await clickAt(page, 8, 27); // File
  expect((await state(page)).menu).toBe(true);
  await clickAt(page, 150, 60); // outside: closes
  expect((await state(page)).menu).toBe(false);
  await clickAt(page, 8, 27);
  await page.mouse.click(3, 3); // on the desktop: closes too, so "o" doesn't open a file
  expect((await state(page)).menu).toBe(false);

  // Press on File, slide onto the Synth title and down to Windows 95, release.
  const file = await at(page, 8, 27);
  await page.mouse.move(file.x, file.y);
  await page.mouse.down();
  for (const [x, y] of [[40, 27], [60, 54]]) { const p = await at(page, x, y); await page.mouse.move(p.x, p.y, { steps: 3 }); }
  await page.mouse.up();
  expect(await state(page)).toMatchObject({ menu: false, profile: 1 });
});

test('File > Open, Export WAV, Help > About, Windows 98 prompt', async ({ page }) => {
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Alt+f');
  await page.keyboard.press('o');
  await (await chooser).setFiles({ name: 'Dual.mid', mimeType: 'audio/midi', buffer: readFileSync(repo('tests/fixtures/dual.mid')) });
  await expect.poll(async () => (await state(page)).file).toBe('DUAL.MID');

  const download = page.waitForEvent('download');
  await page.keyboard.press('Alt+f');
  await page.keyboard.press('e');
  const wav = await download;
  expect(wav.suggestedFilename()).toBe('Dual (Win31 OPL2).wav');
  await expect.poll(async () => (await state(page)).status).toBe('Exported Dual (Win31 OPL2).wav');

  await page.keyboard.press('Alt+h');
  await page.keyboard.press('Enter');
  expect((await state(page)).dialog).toBe('AboutDialog');
  await page.keyboard.press('2'); // a dialog takes every key
  expect((await state(page)).profile).toBe(0);
  await page.keyboard.press('Enter');
  expect((await state(page)).dialog).toBe(null);

  await page.keyboard.press('3'); // no sound font, and it can't be fetched: asks for one
  await expect.poll(async () => (await state(page)).dialog).toBe('MessageBox');
  // Tab moves to the second button, and screen readers hear it: Locate after Try Again where it can
  // be fetched, else Download after Locate.
  const site = await page.evaluate(() => (window as any).retromidi.model.canFetchFont);
  await page.keyboard.press('Tab');
  await expect(page.locator('.status')).toContainText(site ? 'Enter picks Locate GM.SF2... (L)' : 'Enter picks Download GM.SF2 (D)');
  await page.keyboard.press('Escape');
  expect((await state(page)).dialog).toBe(null);
});

test('minimize to an icon and restore; maximize to 3x', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 1000 });
  await expect.poll(() => page.evaluate(() => (window as any).retromidi.app.screen.width / devicePixelRatio)).toBe(1400);
  const k = () => page.evaluate(() => (window as any).retromidi.app.k);
  const small = await k();
  await clickAt(page, 301, 9); // maximize
  expect((await state(page)).scale).toBe(3);
  expect(await k()).toBeGreaterThan(small);

  await clickAt(page, 282, 9); // minimize
  expect((await state(page)).minimized).toBe(true);
  const icon = await at(page, 36, 16, 'icon');
  await page.mouse.dblclick(icon.x, icon.y);
  expect((await state(page)).minimized).toBe(false);

  await page.keyboard.press('Alt+ '); // control menu: Restore
  await page.keyboard.press('r');
  expect((await state(page)).scale).toBe(2);
});

test('Minimize leaves the song playing; File > Exit and Close minimize and stop it', async ({ page }) => {
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await state(page)).state).toBe('playing');
  const restore = async () => {
    const icon = await at(page, 36, 16, 'icon');
    await page.mouse.dblclick(icon.x, icon.y);
    expect((await state(page)).minimized).toBe(false);
  };
  await clickAt(page, 282, 9); // the minimize button
  expect(await state(page)).toMatchObject({ minimized: true, state: 'playing' });
  await restore();

  await page.keyboard.press('Alt+f');
  await page.keyboard.press('x'); // Exit
  expect(await state(page)).toMatchObject({ minimized: true, state: 'stopped' });
  await restore();
  await page.keyboard.press(' ');
  expect((await state(page)).state).toBe('playing');
  await page.keyboard.press('Alt+ ');
  await page.keyboard.press('c'); // the control menu's Close
  expect(await state(page)).toMatchObject({ minimized: true, state: 'stopped' });
  await restore();
  await page.keyboard.press(' ');
  await page.keyboard.press('Alt+ ');
  await page.keyboard.press('n'); // its Minimize
  expect(await state(page)).toMatchObject({ minimized: true, state: 'playing' });
  await restore();
  const box = await at(page, 9, 9);
  await page.mouse.dblclick(box.x, box.y); // double-clicking the control box closes, as in Windows
  expect(await state(page)).toMatchObject({ minimized: true, state: 'stopped' });
});

test('a sound font dropped on the Windows 98 prompt is taken; Ctrl+period stops', async ({ page }) => {
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await state(page)).state).toBe('playing');
  await page.keyboard.press('Control+.');
  expect((await state(page)).state).toBe('stopped');
  await page.keyboard.press('3');
  await expect.poll(async () => (await state(page)).dialog).toBe('MessageBox');
  await dropFixture(page, 'scale.mid', 'not-really.sf2'); // not a sound font: it says so, but the drop is taken
  await expect.poll(async () => (await state(page)).dialog).toBe(null);
  await expect.poll(async () => (await state(page)).status).toMatch(/not-really\.sf2/);
});

test('the window is drawn crisp, a whole number of screen pixels per pixel, at any zoom', async ({ browser, browserName }) => {
  for (const dpr of [1, 1.25, 1.5, 1.75, 2, 3]) {
    const context = await browser.newContext({ deviceScaleFactor: dpr, viewport: { width: 1280, height: 900 } });
    const page = await context.newPage();
    await openApp(page);
    const r = await page.evaluate(() => {
      const { app } = (window as any).retromidi;
      return { k: app.k, x: app.win.x, y: app.win.y, w: app.view.canvas.width, h: app.view.canvas.height,
        want: Array.from(app.view.canvas.rgba() as Uint8ClampedArray) };
    });
    // What reached the screen, in screen pixels.
    const shot = PNG.sync.read(await page.screenshot({ scale: 'device' }));
    let bad = 0;
    for (let y = 0; y < r.h * r.k; y++) for (let x = 0; x < r.w * r.k; x++) {
      const i = ((r.y + y) * shot.width + r.x + x) * 4, j = (Math.floor(y / r.k) * r.w + Math.floor(x / r.k)) * 4;
      if (shot.data[i] !== r.want[j] || shot.data[i + 1] !== r.want[j + 1] || shot.data[i + 2] !== r.want[j + 2]) bad++;
    }
    expect(shot.width, `${browserName} at ${dpr}x`).toBe(Math.round(1280 * dpr));
    expect(bad, `${browserName} at ${dpr}x: pixels blurred or shifted`).toBe(0);
    await context.close();
  }
});
