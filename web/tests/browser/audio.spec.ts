// Phase 2 in real browsers: the worklet plays, the controls behave like the Mac's --selftest, the
// workers measure levels, and exports are byte-identical to the Mac app's.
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
    model.remembersLevels = false;
    model.setProfile(0);
    await model.open('dual.mid', bytes);
    log.scanning = model.statusText;
    for (let i = 0; i < 100 && model.position < 0.3; i++) await wait(0.05);
    log.playing = { state: model.state, position: model.position, flash: model.statusText };
    model.setProfile(1); await wait(0.5);
    log.afterSwitch = { state: model.state, position: model.position };
    // The worklet confirms the pause within a few blocks; from then on the position must not move.
    model.pause(); await wait(0.2); const p0 = model.position; await wait(0.5);
    log.pauseHolds = model.position === p0 && model.state === 'paused';
    model.seek(model.duration - 0.5); model.play();
    for (let i = 0; i < 100 && model.state !== 'stopped'; i++) await wait(0.1); // slower on a loaded machine
    log.afterEnd = { state: model.state, position: model.position };
    return log;
  });
  expect(steps.scanning).toBe("Checking the song's level...");
  expect(steps.playing).toMatchObject({ state: 'playing' });
  expect((steps.playing as any).position).toBeGreaterThan(0.3);
  expect(steps.afterSwitch).toMatchObject({ state: 'playing' });
  expect((steps.afterSwitch as any).position).toBeGreaterThan(0.3);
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
      model.setProfile(({ 31: 0, 95: 1, 98: 2 } as Record<string, number>)[p]);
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
