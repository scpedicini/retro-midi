// Windows 98 mode end to end: the site's own GM.SF2 loading by itself, the prompt, a dropped sound
// font, playing, remembering it across visits, and an export identical to the Mac app's. Needs
// RETROMIDI_SF2 pointing at the gm.sf2 tests/fixtures/golden.json was made with.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { dropFiles, dropFixture, MIRROR_FONT, openApp, repo, SITE_FONT, serveFixtures, serveSiteFont } from './helpers';

const golden = JSON.parse(readFileSync(repo('tests/fixtures/golden.json'), 'utf8'));
const sf2 = process.env.RETROMIDI_SF2 ? resolve(process.env.RETROMIDI_SF2) : null;
const matches = !!sf2 && createHash('sha256').update(readFileSync(sf2)).digest('hex') === golden.sf2;

const look = (page: Page) => page.evaluate(() => {
  const { model, app } = (window as any).retromidi;
  return { state: model.state, profile: model.profile, font: model.soundFont?.name ?? null, position: model.position,
    dialog: app.dialog?.d.kind ?? null, status: app.view.statusLine, playing: model.out.loadedProfile,
    file: model.fileName, loading: model.fontDownload !== null, siteFont: model.canFetchFont };
});

/** Skips when the dev server was started without GM.SF2 sources (an already running `pnpm dev`). */
async function needSiteFont(page: Page) {
  test.skip(!(await look(page)).siteFont, 'the dev server has no GM_SOURCE; stop it and rerun');
}

/** A route handler that holds the request until `release` is called. */
function held(answer: (route: import('@playwright/test').Route) => unknown) {
  let release!: () => void;
  const go = new Promise<void>(r => { release = r; });
  return { handler: async (route: import('@playwright/test').Route) => { await go; await answer(route); }, release: () => release() };
}

test("GM.SF2 loads by itself in the background and is kept for the next visit", async ({ page }) => {
  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json');
  await openApp(page, '', serveSiteFont);
  await needSiteFont(page);
  await expect.poll(async () => (await look(page)).font, { timeout: 20_000 }).toBe('gm.sf2');
  expect(await look(page)).toMatchObject({ dialog: null, profile: 0, loading: false });
  expect((await look(page)).status ?? '').not.toMatch(/gm\.sf2/i); // nothing to say in Windows 3.1 mode

  // Next visit: it's in the browser already, so no source is asked again.
  let asked = 0;
  for (const source of [MIRROR_FONT, SITE_FONT]) await page.route(source, route => { asked++; return route.fulfill({ status: 500 }); });
  await page.reload();
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached' });
  await page.evaluate(() => (window as any).retromidi.model.out.setMuted(true));
  expect((await look(page)).font).toBe('gm.sf2');
  await dropFixture(page, 'dual.mid');
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(2);
  expect((await look(page)).dialog).toBe(null);
  expect(asked).toBe(0);
});

test('choosing Windows 98 while GM.SF2 is still loading shows a progress box, then plays', async ({ page }) => {
  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json');
  const slow = held(serveSiteFont);
  await openApp(page, '', slow.handler);
  await needSiteFont(page);
  await page.evaluate(() => { (window as any).retromidi.model.remembersLevels = false; });
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await look(page)).state).toBe('playing');
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('ProgressDialog');
  await expect(page.locator('.status')).toContainText('Loading GM.SF2');
  expect((await look(page)).loading).toBe(true);
  slow.release();
  await expect.poll(async () => (await look(page)).dialog, { timeout: 20_000 }).toBe(null);
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(2);
  expect(await look(page)).toMatchObject({ font: 'gm.sf2', state: 'playing', profile: 2 });
});

test("GM.SF2's download waits for the engines' (on a slow connection it would hold them back)", async ({ page }) => {
  test.skip(!!process.env.PW_BASE_URL, "needs the test server's GM.SF2 sources");
  await serveFixtures(page);
  let engines!: () => void;
  const enginesHeld = new Promise<void>(r => { engines = r; });
  // Only the engines' download (in the dev server, importing their address is a .wasm request too).
  await page.route(url => url.pathname.endsWith('.wasm'), async route => {
    if (route.request().resourceType() === 'fetch') await enginesHeld;
    await route.continue();
  });
  let asked = 0;
  for (const source of [MIRROR_FONT, SITE_FONT]) await page.route(source, route => { asked++; return route.fulfill({ status: 404 }); });
  await page.goto('/', { waitUntil: 'commit' }); // the page's script waits for the engines, so load would too
  await page.waitForTimeout(1500);
  expect(asked).toBe(0); // not while the engines are still coming
  engines();
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached' });
  await expect.poll(() => asked).toBeGreaterThan(0); // then at once
});

test('the first source with the right file wins; a wrong or missing one is skipped', async ({ page }) => {
  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json');
  await openApp(page); // both sources missing
  await needSiteFont(page);
  await expect.poll(async () => (await look(page)).loading).toBe(false);
  let second = 0;
  await page.route(SITE_FONT, route => { second++; return serveSiteFont(route); });
  const fresh = async () => {
    await page.evaluate(() => new Promise(done => {
      const q = indexedDB.deleteDatabase('retromidi');
      q.onsuccess = q.onerror = q.onblocked = () => done(null);
    }));
    await page.reload();
    await page.waitForSelector('body[data-ready="true"]', { state: 'attached' });
  };

  // The first source has it: the second is never asked.
  await page.route(MIRROR_FONT, serveSiteFont);
  await fresh();
  await expect.poll(async () => (await look(page)).font, { timeout: 20_000 }).toBe('gm.sf2');
  expect(second).toBe(0);

  // The first source has some other file: it's skipped for the second.
  const junk = Buffer.alloc(4096, 0x55);
  junk.write('RIFF', 0, 'latin1'); junk.writeUInt32LE(4088, 4); junk.write('sfbk', 8, 'latin1');
  await page.route(MIRROR_FONT, route => route.fulfill({ body: junk }));
  await fresh();
  await expect.poll(async () => (await look(page)).font, { timeout: 20_000 }).toBe('gm.sf2');
  expect(second).toBe(1);
});

test('after the first download failed, choosing Windows 98 tries again and the song keeps playing', async ({ page }) => {
  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json');
  await openApp(page); // the startup download gets a 404
  await needSiteFont(page);
  await expect.poll(async () => (await look(page)).loading).toBe(false);
  await page.evaluate(() => { (window as any).retromidi.model.remembersLevels = false; });
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(0);
  const slow = held(serveSiteFont);
  await page.route(SITE_FONT, slow.handler);
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('ProgressDialog');
  expect((await look(page)).state).toBe('playing'); // waiting for it, not stopped
  slow.release();
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(2);
  expect(await look(page)).toMatchObject({ state: 'playing', dialog: null, font: 'gm.sf2' });
});

test('leaving Windows 98 while GM.SF2 loads: when it fails, the song plays on', async ({ page }) => {
  const slow = held(route => route.fulfill({ status: 404 }));
  await openApp(page, '', slow.handler);
  await needSiteFont(page);
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(0);
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('ProgressDialog');
  await page.keyboard.press('Escape'); // closing the box doesn't stop the download
  await page.keyboard.press('2');
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(1);
  slow.release();
  await expect.poll(async () => (await look(page)).loading, { timeout: 20_000 }).toBe(false);
  const before = (await look(page)).position;
  await expect.poll(async () => (await look(page)).position, { timeout: 10_000 }).toBeGreaterThan(before + 0.2);
  expect(await look(page)).toMatchObject({ state: 'playing', profile: 1, dialog: null });
});

test('a song dropped on the progress box leaves it up, and a failure still offers Try Again', async ({ page }) => {
  const slow = held(route => route.fulfill({ status: 404 }));
  await openApp(page, '', slow.handler);
  await needSiteFont(page);
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('ProgressDialog');
  await dropFixture(page, 'dual.mid');
  await expect.poll(async () => (await look(page)).file).toBe('DUAL.MID');
  expect((await look(page)).dialog).toBe('ProgressDialog');
  slow.release();
  await expect.poll(async () => (await look(page)).dialog, { timeout: 20_000 }).toBe('MessageBox');
  await expect(page.locator('.status')).toContainText('Try Again');
});

test('a failed GM.SF2 download offers Try Again, which loads it', async ({ page }) => {
  await openApp(page); // the site's copy answers 404
  await needSiteFont(page);
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('MessageBox');
  await expect(page.locator('.status')).toContainText("Couldn't load GM.SF2");
  await expect(page.locator('.status')).toContainText('404');
  expect((await look(page)).font).toBe(null);

  // A download that isn't a sound font is refused the same way.
  await page.route(SITE_FONT, route => route.fulfill({ body: Buffer.from('<!doctype html><p>not a sound font') }));
  await page.keyboard.press('t');
  await expect(page.locator('.status')).toContainText("the file wasn't the right GM.SF2"); // the new prompt says why
  expect(await look(page)).toMatchObject({ dialog: 'MessageBox', font: null });

  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json (for the rest)');
  await page.route(SITE_FONT, serveSiteFont);
  await page.keyboard.press('t');
  await expect.poll(async () => (await look(page)).font, { timeout: 20_000 }).toBe('gm.sf2');
  expect((await look(page)).dialog).toBe(null);
});

test('a sound font dropped while GM.SF2 loads wins over it', async ({ page }) => {
  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json');
  const slow = held(serveSiteFont);
  await openApp(page, '', slow.handler);
  await needSiteFont(page);
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('ProgressDialog');
  await dropFixture(page, sf2!, 'mine.sf2');
  await expect.poll(async () => (await look(page)).font, { timeout: 20_000 }).toBe('mine.sf2');
  expect((await look(page)).dialog).toBe(null);
  slow.release();
  await expect.poll(async () => (await look(page)).loading, { timeout: 20_000 }).toBe(false);
  expect((await look(page)).font).toBe('mine.sf2');
});

test('a dropped GM.SF2 plays Windows 98, is remembered, and exports like the Mac', async ({ page }) => {
  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json');
  await openApp(page);
  await page.evaluate(() => { (window as any).retromidi.model.remembersLevels = false; });
  await dropFixture(page, 'dual.mid');
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('MessageBox');
  await dropFixture(page, sf2!);
  await expect.poll(async () => (await look(page)).font, { timeout: 20_000 }).toBe('gm.sf2');
  expect((await look(page)).dialog).toBe(null);
  await page.keyboard.press(' '); // like the Mac, the song waits after the prompt
  await expect.poll(async () => (await look(page)).position, { timeout: 30_000 }).toBeGreaterThan(0.3);
  expect(await look(page)).toMatchObject({ state: 'playing', profile: 2 });

  // Next visit: the sound font is still there, so Windows 98 plays without asking.
  await page.reload();
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached' });
  await page.evaluate(() => (window as any).retromidi.model.out.setMuted(true));
  expect((await look(page)).font).toBe('gm.sf2');
  await dropFixture(page, 'dual.mid');
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(2); // a Windows 98 renderer
  await expect.poll(async () => (await look(page)).position, { timeout: 30_000 }).toBeGreaterThan(0.3);
  expect((await look(page)).dialog).toBe(null);

  // File > Export WAV: a download, byte-identical to the Mac app's render.
  await page.keyboard.press(' ');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Alt+f');
  await page.keyboard.press('e');
  const file = await (await download).path();
  const wav = readFileSync(file);
  expect((await download).suggestedFilename()).toBe('dual (Win98 GS).wav');
  expect(createHash('sha256').update(wav.subarray(44)).digest('hex')).toBe(golden.renders['dual.mid|98|']);
  // A plain 16-bit stereo 44.1 kHz PCM header.
  expect(wav.toString('latin1', 0, 4) + wav.toString('latin1', 8, 16) + wav.toString('latin1', 36, 40)).toBe('RIFFWAVEfmt data');
  expect([wav.readUInt32LE(4), wav.readUInt16LE(20), wav.readUInt16LE(22), wav.readUInt32LE(24), wav.readUInt16LE(34),
    wav.readUInt32LE(40)]).toEqual([wav.length - 8, 1, 2, 44100, 16, wav.length - 44]);
});

test('a sound font and a song dropped together on the prompt: both are taken', async ({ page }) => {
  test.skip(!matches, 'set RETROMIDI_SF2 to the gm.sf2 in golden.json');
  await openApp(page);
  await page.keyboard.press('3');
  await expect.poll(async () => (await look(page)).dialog).toBe('MessageBox');
  await dropFiles(page, [['dual.mid', 'dual.mid'], [sf2!, 'gm.sf2']]);
  await expect.poll(async () => (await look(page)).playing, { timeout: 30_000 }).toBe(2);
  expect(await look(page)).toMatchObject({ font: 'gm.sf2', file: 'DUAL.MID', dialog: null, state: 'playing' });
});

test('File > Locate GM.SF2 refuses files FluidSynth can\'t use, keeping the one it has', async ({ page }) => {
  await openApp(page);
  if (matches) await page.evaluate(async () => {
    const r = await fetch('/fixtures/gm.sf2');
    await (window as any).retromidi.model.adoptSoundFont('gm.sf2', new Uint8Array(await r.arrayBuffer()));
  });
  const before = (await look(page)).font;
  const junk = Buffer.alloc(4096, 0x55);
  junk.write('RIFF', 0, 'latin1'); junk.writeUInt32LE(4088, 4); junk.write('sfbk', 8, 'latin1'); // right header, junk inside
  const truncated = Buffer.from('RIFF\x00\x10\x00\x00sfbk', 'latin1'); // claims 4 KB, has 12 bytes
  for (const [name, buffer] of [['junk.sf2', junk], ['short.sf2', truncated]] as const) {
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Alt+f');
    await page.keyboard.press('l');
    await (await chooser).setFiles({ name, mimeType: 'application/octet-stream', buffer });
    await expect.poll(async () => (await look(page)).status).toMatch(new RegExp(`Can't open ${name.replace('.', '\\.')}`));
    expect((await look(page)).font).toBe(before);
  }
});
