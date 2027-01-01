import { readFileSync, statSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { dropFixture, openApp, repo } from './helpers';

const source = '**/test-roland.zip';
const path = process.env.RETROMIDI_SC55_ROMS;
const archive = path && statSync(path).isFile() ? readFileSync(path) : null;
const golden = JSON.parse(readFileSync(repo('tests/fixtures/golden-sc55.json'), 'utf8'));

const look = (page: Page) => page.evaluate(() => {
  const { model, app } = (window as any).retromidi;
  return { profile: model.profile, ready: !!model.out.canvas, playing: model.out.loadedProfile,
    dialog: app.dialog?.d.kind ?? null, position: model.position, state: model.state };
});

test('a missing set keeps the previous hardware and offers a local import', async ({ page }) => {
  await page.route(source, route => route.fulfill({ status: 404 }));
  await openApp(page);
  await page.keyboard.press('2');
  await page.keyboard.press('4');
  await expect.poll(() => look(page)).toMatchObject({ dialog: 'MessageBox', profile: 1, ready: false });
  // Keep interception active between the rejected ZIP and the retry. Re-enabling it
  // just before Enter can miss the second file chooser in headless Chromium.
  let prompts = 0;
  page.on('filechooser', () => { prompts++; });
  const choose = async (buffer: Buffer) => {
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    await (await chooser).setFiles({ name: 'roms.zip', mimeType: 'application/zip', buffer });
  };
  await choose(Buffer.from('bad archive'));
  await expect.poll(() => look(page)).toMatchObject({ dialog: 'MessageBox', profile: 1, ready: false });
  if (archive) {
    await choose(archive);
    await expect.poll(() => look(page), { timeout: 30000 }).toMatchObject({ dialog: null, profile: 3, ready: true });
  }
  expect(prompts).toBe(archive ? 2 : 1);
});

test('Sound Canvas downloads once, exports on a fresh worker, seeks and switches mid-song', async ({ page }) => {
  test.skip(!archive, 'set RETROMIDI_SC55_ROMS to the v1.21 ZIP');
  let requests = 0;
  await page.route(source, route => { requests++; return route.fulfill({ body: archive! }); });
  await openApp(page);
  await page.keyboard.press('4');
  await expect.poll(() => look(page), { timeout: 30000 }).toMatchObject({ profile: 3, ready: true });
  await dropFixture(page, 'dual.mid');
  await expect.poll(() => look(page), { timeout: 30000 }).toMatchObject({ playing: 3 });
  const digest = await page.evaluate(async () => {
    const m = (window as any).retromidi.model;
    const wav = await m.export(() => {});
    const hash = await crypto.subtle.digest('SHA-256', wav.subarray(44));
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
  });
  expect(digest).toBe(golden['dual.mid|direct']);
  await page.reload();
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached' });
  await page.evaluate(() => (window as any).retromidi.model.out.setMuted(true));
  await page.keyboard.press('4');
  await expect.poll(() => look(page), { timeout: 30000 }).toMatchObject({ profile: 3, ready: true });
  expect(requests).toBe(1);
  await dropFixture(page, 'scale.mid');
  // A headless browser can load the renderer but leave its audio clock suspended.
  await expect.poll(() => page.evaluate(() => {
    const { model } = (window as any).retromidi;
    const { ctx } = model.out;
    return { context: ctx.state, clock: ctx.currentTime, position: model.position,
      state: model.state, advancing: model.position > 0.05 };
  }), { timeout: 30000 }).toEqual({ context: expect.any(String), clock: expect.any(Number),
    position: expect.any(Number), state: expect.any(String), advancing: true });
  await page.evaluate(() => {
    const m = (window as any).retromidi.model;
    m.pause();
    m.seek(1);
    m.seek(0.5);
    m.play();
  });
  await expect.poll(async () => (await look(page)).position, { timeout: 30000 }).toBeGreaterThan(0.55);
  await page.keyboard.press('2');
  await expect.poll(() => look(page), { timeout: 30000 }).toMatchObject({ state: 'playing', playing: 1 });
  await page.keyboard.press('4');
  await expect.poll(() => look(page)).toMatchObject({ state: 'playing', playing: 3 });
});

test('the same album song keeps its measured gain when switching through all five devices', async ({ page, browserName }) => {
  const sf = process.env.RETROMIDI_SF2;
  test.skip(browserName !== 'chromium' || !archive || !sf, 'requires the local reference banks and Chromium');
  await page.route(source, route => route.fulfill({ body: archive! }));
  await openApp(page, 'discombobulation', route => route.fulfill({ path: sf! }));
  for (const profile of [1, 3, 2, 4, 0, 3]) {
    await page.keyboard.press(String(profile + 1));
    await expect.poll(() => look(page), { timeout: 30000 }).toMatchObject({ playing: profile });
    const audio = await page.evaluate(async () => {
      const m = (window as any).retromidi.model;
      const meter = m.out.ctx.createAnalyser();
      m.out.node.connect(meter);
      const samples = new Float32Array(meter.fftSize);
      m.seek(14);
      let sum = 0, count = 0;
      const deadline = performance.now() + 10000;
      while (m.position < 16.5 && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 40));
        if (m.position < 14.5) continue;
        meter.getFloatTimeDomainData(samples);
        for (const v of samples) sum += v * v;
        count += samples.length;
      }
      m.out.node.disconnect(meter);
      return { db: 10 * Math.log10(sum / count), gain: m.out.lastLoad.gain, gaps: m.out.underruns };
    });
    expect(audio.gain).toBeGreaterThan(0);
    expect(audio.db).toBeGreaterThan(-24);
    expect(audio.gaps).toBe(0);
  }
});
