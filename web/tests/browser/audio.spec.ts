// Phase 2 in real browsers: the worklet plays, the controls behave like the Mac's --selftest, the
// exports are byte-identical to the Mac app's.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { openApp, repo } from './helpers';

const golden = JSON.parse(readFileSync(repo('tests/fixtures/golden.json'), 'utf8'));
// Windows 98 renders are checked only with the sound font golden.json was made with.
const sf2 = process.env.RETROMIDI_SF2;
const withWin98 = !!sf2 && createHash('sha256').update(readFileSync(sf2)).digest('hex') === golden.sf2;

test('plays, switches hardware, seeks, pauses and finishes', async ({ page }) => {
  await openApp(page);
  const steps = await page.evaluate(async () => {
    const { model } = (window as any).retromidi;
    const wait = (s: number) => new Promise<void>(resolve => {
      const end = performance.now() + s * 1000;
      const t = setInterval(() => { model.tick(); if (performance.now() >= end) { clearInterval(t); resolve(); } }, 30);
    });
    const log: Record<string, unknown> = {};
    const bytes = new Uint8Array(await (await fetch('/fixtures/dual.mid')).arrayBuffer());
    model.setProfile(0);
    await model.open('dual.mid', bytes);
    log.loadedImmediately = model.out.hasRenderer;
    for (let i = 0; i < 100 && model.position < 0.3; i++) await wait(0.05);
    log.playing = { state: model.state, position: model.position, flash: model.statusText };
    model.setProfile(1); await wait(0.5);
    log.afterSwitch = { state: model.state, position: model.position };
    model.setProfile(4); await wait(0.5);
    log.onSpeaker = { state: model.state, position: model.position, flash: model.statusText };
    // The worklet confirms the pause within a few blocks; from then on the position must not move.
    model.pause(); await wait(0.2); const p0 = model.position; await wait(0.5);
    log.pauseHolds = model.position === p0 && model.state === 'paused';
    model.seek(model.duration - 0.5); model.play();
    for (let i = 0; i < 100 && model.state !== 'stopped'; i++) await wait(0.1); // slower on a loaded machine
    log.afterEnd = { state: model.state, position: model.position };
    return log;
  });
  expect(steps.loadedImmediately).toBe(true);
  expect(steps.playing).toMatchObject({ state: 'playing' });
  expect((steps.playing as any).position).toBeGreaterThan(0.3);
  expect(steps.afterSwitch).toMatchObject({ state: 'playing' });
  expect((steps.afterSwitch as any).position).toBeGreaterThan(0.3);
  expect(steps.onSpeaker).toMatchObject({ state: 'playing', flash: null });
  expect((steps.onSpeaker as any).position).toBeGreaterThan((steps.afterSwitch as any).position);
  expect(steps.pauseHolds).toBe(true);
  expect(steps.afterEnd).toMatchObject({ state: 'stopped', position: 0 });
});

test('exports are byte-identical to the Mac app', async ({ page }) => {
  await openApp(page);
  const keys = Object.keys(golden.renders).filter(k => withWin98 || !k.includes('|98|'));
  const hashes = await page.evaluate(async ({ keys, withWin98 }) => {
    const { model } = (window as any).retromidi;
    if (withWin98) {
      await model.adoptSoundFont('gm.sf2', new Uint8Array(await (await fetch('/fixtures/gm.sf2')).arrayBuffer()));
    }
    const out: Record<string, string> = {};
    for (const key of keys) {
      const [file, p, speakers] = key.split('|');
      const bytes = new Uint8Array(await (await fetch('/fixtures/' + file)).arrayBuffer());
      await model.open(file, bytes);
      model.pause();
      model.setProfile(({ 31: 0, 95: 1, 98: 2, spk: 4 } as Record<string, number>)[p]);
      model.setCheapSpeakers(speakers === 'speakers');
      const wav: Uint8Array = await model.export(() => {});
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', wav.slice(44)));
      out[key] = [...d].map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return out;
  }, { keys, withWin98 });
  expect(Object.keys(hashes)).toEqual(keys);
  for (const [key, hash] of Object.entries(hashes)) expect(hash, key).toBe(golden.renders[key]);
});

test('Final Showdown plays on a first visit without scanning or starving the audio stream', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Chromium audio timing regression');
  await openApp(page, '?audioDebug');
  const result = await page.evaluate(async () => {
    const { app, model } = (window as any).retromidi;
    const out = model.out;
    const track = app.albums.flatMap((a: any) => a.songs).find((s: any) => s.name === 'Final Showdown.MID');
    const meter = out.ctx.createAnalyser();
    out.node.connect(meter); // before the mute switch
    const samples = new Float32Array(meter.fftSize);
    const start = performance.now();
    await app.openSample(track);
    const immediate = out.hasRenderer;
    let firstSound = 0;
    while (performance.now() - start < 5000 && model.position < 2) {
      await new Promise(r => setTimeout(r, 20));
      meter.getFloatTimeDomainData(samples);
      if (!firstSound && samples.some(s => Math.abs(s) > 0.001)) firstSound = performance.now() - start;
    }
    return { immediate, firstSound, profile: out.loadedProfile, position: model.position,
      underruns: out.underruns, background: model.pool.slots.length };
  });
  expect(result).toMatchObject({ immediate: true, profile: 1, underruns: 0, background: 0 });
  await expect(page.locator('#audio-debug')).toContainText('Stream gaps 0  Output gaps');
  expect(result.firstSound).toBeGreaterThan(0);
  expect(result.position).toBeGreaterThanOrEqual(2);
});

// Exercise the Android route in Gecko. Desktop tests can verify transport and
// buffering, but only a physical Pixel exercises Android's AAudio device.
test.describe('Android Firefox output', () => {
  test.use({ userAgent: 'Mozilla/5.0 (Android 17; Mobile; rv:162.0) Gecko/162.0 Firefox/162.0' });
  test.beforeEach(({ browserName }) => test.skip(browserName !== 'firefox', 'Gecko only'));

  test('streams Final Showdown locally without creating a Web Audio graph', async ({ page }) => {
    await openApp(page);
    const read = () => page.evaluate(() => {
      const { model: m } = (window as any).retromidi;
      return { state: m.state, position: m.position, underruns: m.out.underruns, profile: m.out.loadedProfile };
    });
    const media = await page.evaluate(async () => {
      const { app, model } = (window as any).retromidi;
      const track = app.albums.flatMap((a: any) => a.songs).find((s: any) => s.name === 'Final Showdown.MID');
      await app.openSample(track);
      return !model.out.ctx && model.out.audio instanceof HTMLAudioElement;
    });
    expect(media).toBe(true);
    await expect.poll(async () => (await read()).position, { timeout: 12000 }).toBeGreaterThan(3);
    await page.evaluate(() => (window as any).retromidi.model.pause());
    const paused = await read();
    expect(paused).toMatchObject({ state: 'paused', profile: 1, underruns: 0 });
    await page.waitForTimeout(250);
    expect((await read()).position).toBeCloseTo(paused.position, 1);
    await page.evaluate(() => {
      const m = (window as any).retromidi.model;
      m.setCheapSpeakers(true);
      m.seek(20);
      m.play();
    });
    await expect.poll(async () => (await read()).position, { timeout: 12000 }).toBeGreaterThan(20.3);
    await page.evaluate(() => {
      const m = (window as any).retromidi.model;
      m.seek(m.duration - 0.5);
    });
    await expect.poll(read, { timeout: 12000 }).toMatchObject({ state: 'stopped', position: 0 });
  });

  test('a truncated response reconnects instead of ending the song', async ({ page }) => {
    await openApp(page);
    await page.evaluate(async () => {
      const { app } = (window as any).retromidi;
      await app.openSample(app.albums.flatMap((a: any) => a.songs).find((s: any) => s.name === 'Final Showdown.MID'));
    });
    const position = () => page.evaluate(() => (window as any).retromidi.model.position);
    await expect.poll(position, { timeout: 12000 }).toBeGreaterThan(1);
    const url = await page.evaluate(() => {
      const { out } = (window as any).retromidi.model;
      out.sink.postMessage(null);
      return out.audio.src;
    });
    await expect.poll(() => page.evaluate(() => (window as any).retromidi.model.out.audio.src),
      { timeout: 12000 }).not.toBe(url);
    await expect.poll(position, { timeout: 12000 }).toBeGreaterThan(4);
    expect(await page.evaluate(() => (window as any).retromidi.model.state)).toBe('playing');
  });

  test('falls back to the worklet when service workers are unavailable', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'serviceWorker', { value: undefined }));
    await openApp(page);
    expect(await page.evaluate(() => (window as any).retromidi.model.out.ctx instanceof AudioContext)).toBe(true);
  });
});
