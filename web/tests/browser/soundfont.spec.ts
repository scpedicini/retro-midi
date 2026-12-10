// Windows 98 mode end to end: the prompt, a dropped sound font, playing, remembering it across
// visits, and an export identical to the Mac app's. Needs RETROMIDI_SF2 pointing at the gm.sf2
// tests/fixtures/golden.json was made with.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { dropFiles, dropFixture, openApp, repo } from './helpers';

const golden = JSON.parse(readFileSync(repo('tests/fixtures/golden.json'), 'utf8'));
const sf2 = process.env.RETROMIDI_SF2 ? resolve(process.env.RETROMIDI_SF2) : null;
const matches = !!sf2 && createHash('sha256').update(readFileSync(sf2)).digest('hex') === golden.sf2;

const look = (page: Page) => page.evaluate(() => {
  const { model, app } = (window as any).retromidi;
  return { state: model.state, profile: model.profile, font: model.soundFont?.name ?? null, position: model.position,
    dialog: app.dialog?.d.kind ?? null, status: app.view.statusLine, playing: model.out.loadedProfile,
    file: model.fileName };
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
