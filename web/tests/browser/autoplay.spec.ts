// With the browser's normal autoplay rules (project chromium-autoplay), a song that starts without
// a click can't make sound: the page says so, and a click or tap anywhere starts it.
// In Chromium, Playwright's page.evaluate and locator calls count as user gestures, which would
// unlock audio. So these tests never call them: an init script opens the file and logs the
// player's state to the console, and the click lands on the desktop at a fixed point.
import { expect, type Page, test } from '@playwright/test';
import { serveFixtures } from './helpers';

interface Look { state: string; running: boolean; loaded: boolean; status: string; position: number }

async function openWithoutGesture(page: Page, path = '/') {
  await serveFixtures(page);
  const box: { look: Look | null } = { look: null };
  page.on('console', m => { if (m.text().startsWith('look ')) box.look = JSON.parse(m.text().slice(5)); });
  await page.addInitScript(() => {
    localStorage.clear();
    const timer = setInterval(async () => {
      const r = (window as any).retromidi;
      if (!r) return;
      clearInterval(timer);
      r.model.out.setMuted(true);
      setInterval(() => {
        const m = r.model;
        console.log('look ' + JSON.stringify({ state: m.state, running: m.out.running, loaded: m.out.hasRenderer,
          status: r.app.notice ?? r.app.view.statusLine, position: m.position }));
      }, 50);
      if (location.pathname !== '/') return; // the page opens the song itself
      await r.model.open('dual.mid', new Uint8Array(await (await fetch('/fixtures/dual.mid')).arrayBuffer()));
    }, 20);
  });
  await page.goto(path);
  // Wait until the level scan is done and the song is loaded: it still can't start.
  await expect.poll(() => box.look?.loaded, { timeout: 20_000 }).toBe(true);
  await page.waitForTimeout(500);
  expect(box.look).toMatchObject({ state: 'playing', running: false, position: 0, status: 'Click anywhere to start the sound.' });
  return box;
}

async function startsPlaying(box: { look: Look | null }) {
  await expect.poll(() => box.look?.position, { timeout: 20_000 }).toBeGreaterThan(0.2);
  expect(box.look).toMatchObject({ state: 'playing', running: true });
  expect(box.look!.status).not.toBe('Click anywhere to start the sound.');
}

test('a click on the desktop starts the sound', async ({ page }) => {
  const box = await openWithoutGesture(page);
  await page.mouse.click(4, 4);
  await startsPlaying(box);
});

test('a song link loads its song, and a click starts it', async ({ page }) => {
  const box = await openWithoutGesture(page, '/canyon');
  await page.mouse.click(4, 4);
  await startsPlaying(box);
  expect(await page.evaluate(() => (window as any).retromidi.model.fileName)).toMatch(/^canyon\.mid$/i);
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });
  test('a tap starts the sound', async ({ page }) => {
    const box = await openWithoutGesture(page);
    await page.touchscreen.tap(4, 4);
    await startsPlaying(box);
  });
});

test('the Discombobulation short link opens the level-matched Windows 3.1 version', async ({ page }) => {
  const box = await openWithoutGesture(page, '/discombobulation');
  await page.mouse.click(4, 4);
  await startsPlaying(box);
  const song = await page.evaluate(() => {
    const { model } = (window as any).retromidi;
    return { name: model.fileName, profile: model.out.loadedProfile, gain: model.out.lastLoad.gain };
  });
  expect(song.name).toBe('DISCOMBOBULATION STATION.MID');
  expect(song.profile).toBe(0);
  expect(song.gain).toBeCloseTo(6.06, 1);
});
