import { defineConfig, devices } from '@playwright/test';

// Playwright stays on 1.61.1: the last version that drives WebKit on macOS 14 (see the knowledge
// base's PLAYWRIGHT_BROWSER_TESTING.md).
// PW_BASE_URL runs the suite against an already served build (for example web/dist behind the
// production Caddy block) instead of the dev server; pixels.spec needs the dev server's /src.
const external = process.env.PW_BASE_URL;
const onlyDev = external ? ['pixels.spec.ts'] : [];

export default defineConfig({
  testDir: 'tests/browser',
  timeout: 120_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: external ?? 'http://localhost:7723' },
  // GM.SF2's two sources, which the tests answer themselves (helpers.ts: 404 unless a test serves it).
  webServer: external ? undefined : { command: 'pnpm exec vite --port 7723 --strictPort --bypass-lock', url: 'http://localhost:7723',
    reuseExistingServer: true, env: { ROLAND_SOURCE: '/test-roland.zip', GM_SOURCE: '/mirror/gm.sf2\n/gm.sf2' } },
  projects: [
    // The browser's normal autoplay rules: sound may only start after a click or key press.
    { name: 'chromium-autoplay', testMatch: 'autoplay.spec.ts', use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--mute-audio', '--autoplay-policy=document-user-activation-required'] } } },
    { name: 'chromium', testIgnore: ['autoplay.spec.ts', ...onlyDev], use: { ...devices['Desktop Chrome'], launchOptions: { args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] } } },
    { name: 'firefox', testIgnore: ['autoplay.spec.ts', ...onlyDev], use: { ...devices['Desktop Firefox'], launchOptions: { firefoxUserPrefs: { 'media.volume_scale': '0.0', 'media.autoplay.default': 0 } } } },
    { name: 'webkit', testIgnore: ['autoplay.spec.ts', ...onlyDev], use: { ...devices['Desktop Safari'] } },
  ],
});
