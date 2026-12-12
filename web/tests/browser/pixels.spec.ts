// The web window must match the Mac app's drawing pixel for pixel: each UI state in
// tests/fixtures/snapshots/cases.json is drawn here and compared with the Mac's PNG of it
// (made by tests/make-snapshots.sh).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { PNG } from 'pngjs';
import { openApp, repo } from './helpers';

interface Case {
  name: string; file?: string; as?: string; profile?: string; mapper?: string; speakers?: boolean;
  menu?: string; about?: boolean;
}
const spec: { version: string; cases: Case[] } = JSON.parse(readFileSync(repo('tests/fixtures/snapshots/cases.json'), 'utf8'));

test('the window, its menus and About match the Mac app', async ({ page }, info) => {
  await openApp(page);
  const drawn: Record<string, { w: number; h: number; rgba: string }> = await page.evaluate(async ({ cases, version }) => {
    const { model, app } = (window as any).retromidi;
    const { PlayerModel } = await import('/src/model.ts' as string);
    const { PixelView } = await import('/src/ui/view.ts' as string);
    const { AboutDialog } = await import('/src/ui/dialogs.ts' as string);
    const toB64 = (a: Uint8ClampedArray) => { let s = ''; for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000)); return btoa(s); };
    const profiles: Record<string, number> = { 31: 0, 95: 1, 98: 2 };
    const mappers: Record<string, number> = { auto: 0, base: 1, extended: 2, all: 3 };
    const out: Record<string, { w: number; h: number; rgba: string }> = {};
    for (const c of cases) {
      let canvas;
      if (c.about) {
        const d = new AboutDialog(version);
        d.render(true);
        canvas = d.canvas;
      } else {
        const m = new PlayerModel(model.out, model.pool);
        m.previewSettings(profiles[c.profile ?? '31'], mappers[c.mapper ?? 'auto'], !!c.speakers);
        if (c.file) {
          const bytes = new Uint8Array(await (await fetch('/fixtures/' + c.file)).arrayBuffer());
          m.loadForPreview(c.as ?? c.file, bytes);
        }
        // Compare the shared menu items. The browser adds samples and File Info (folder.spec.ts).
        const view = new PixelView(m, { scale: app.scale, active: app.active, notice: null, webFileItems: [] });
        if (c.menu) {
          const [id, hover] = c.menu.split(':');
          view.previewMenu(id === 'c' ? 'control' : Number(id), hover === undefined ? null : Number(hover));
        }
        view.render();
        canvas = view.canvas;
      }
      out[c.name] = { w: canvas.width, h: canvas.height, rgba: toB64(canvas.rgba()) };
    }
    return out;
  }, spec);

  const failures: string[] = [];
  for (const c of spec.cases) {
    const mac = PNG.sync.read(readFileSync(repo(`tests/fixtures/snapshots/${c.name}.png`)));
    const web = drawn[c.name];
    if (web.w !== mac.width || web.h !== mac.height) {
      failures.push(`${c.name}: size ${web.w}x${web.h}, Mac ${mac.width}x${mac.height}`);
      continue;
    }
    const px = Buffer.from(web.rgba, 'base64');
    const diff = new PNG({ width: mac.width, height: mac.height });
    let bad = 0, first = '';
    for (let i = 0; i < px.length; i += 4) {
      const same = px[i] === mac.data[i] && px[i + 1] === mac.data[i + 1] && px[i + 2] === mac.data[i + 2] && px[i + 3] === mac.data[i + 3];
      diff.data.set(same ? [px[i], px[i + 1], px[i + 2], 60] : [255, 0, 0, 255], i);
      if (!same && bad++ === 0) first = `(${(i / 4) % mac.width}, ${Math.floor(i / 4 / mac.width)})`;
    }
    if (bad) {
      const dir = info.outputPath();
      mkdirSync(dir, { recursive: true });
      const webPng = new PNG({ width: mac.width, height: mac.height });
      webPng.data.set(px);
      writeFileSync(`${dir}/${c.name}-web.png`, PNG.sync.write(webPng));
      writeFileSync(`${dir}/${c.name}-diff.png`, PNG.sync.write(diff));
      failures.push(`${c.name}: ${bad} pixels differ, first at ${first}`);
    }
  }
  expect(failures).toEqual([]);
});
