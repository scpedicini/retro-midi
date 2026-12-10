import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

export const repo = (p: string) => fileURLToPath(new URL('../../../' + p, import.meta.url));

/** Serves the repo's fixtures (and, if RETROMIDI_SF2 is set, the sound font) under /fixtures/. */
export async function serveFixtures(page: Page) {
  await page.route('**/fixtures/**', route => {
    const name = new URL(route.request().url()).pathname.split('/').pop()!;
    if (name === 'gm.sf2') {
      const p = process.env.RETROMIDI_SF2;
      return p ? route.fulfill({ body: readFileSync(p) }) : route.fulfill({ status: 404 });
    }
    return route.fulfill({ body: readFileSync(repo('tests/fixtures/' + name)) });
  });
}

/** Opens the app with its sound muted (WebKit has no mute switch) and waits until it's ready. */
export async function openApp(page: Page, query = '') {
  await serveFixtures(page);
  await page.addInitScript(() => localStorage.clear());
  await page.goto('/' + query);
  await page.waitForSelector('body[data-ready="true"]', { state: 'attached' });
  await page.evaluate(() => (window as any).retromidi.model.out.setMuted(true));
}

/** Where a bitmap pixel of the window (or the minimized icon) is, in CSS pixels. */
export async function at(page: Page, bx: number, by: number, layer: 'win' | 'icon' = 'win'): Promise<{ x: number; y: number }> {
  return page.evaluate(({ bx, by, layer }) => {
    const app = (window as any).retromidi.app;
    const r = app.screen.getBoundingClientRect(), css = r.width / app.devW, l = app[layer];
    return { x: r.left + (l.x + (bx + 0.5) * app.k) * css, y: r.top + (l.y + (by + 0.5) * app.k) * css };
  }, { bx, by, layer });
}

export async function clickAt(page: Page, bx: number, by: number) {
  const p = await at(page, bx, by);
  await page.mouse.click(p.x, p.y);
}

/** Drops a file from tests/fixtures (or an absolute path) onto the page, the way a file manager would. */
export async function dropFixture(page: Page, name: string, as = name.split('/').pop()!) {
  await dropFiles(page, [[name, as]]);
}

/** Drops several files at once: [path or fixture name, file name]. */
export async function dropFiles(page: Page, files: [string, string][]) {
  const list = files.map(([name, as]) => ({ as, bytes: [...readFileSync(name.startsWith('/') ? name : repo('tests/fixtures/' + name))] }));
  const dt = await page.evaluateHandle(list => {
    const dt = new DataTransfer();
    for (const f of list) dt.items.add(new File([new Uint8Array(f.bytes)], f.as));
    return dt;
  }, list);
  for (const type of ['dragenter', 'dragover', 'drop']) await page.dispatchEvent('body', type, { dataTransfer: dt });
}
