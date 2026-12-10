# Plan: RetroMIDI on the web

**Status:** phases 1-5 done 2026-12-09; the site goes live with the first push to `prod`. **Written:** 2026-12-07.

**Stack:** pnpm, Vite, Vitest (unit tests), Playwright 1.61.1 (browser tests; the last version that drives
WebKit on macOS 14).

Goal: a web page that looks pixel for pixel like the Mac app and sounds the same. Visitors drag a MIDI
file onto it and it plays. Everything runs in the browser: files never leave the visitor's machine and
there is no server code. It's served as static files from our VPS.

## Layout in this repo

```
web/
  engines/      C shim + build script that compiles libADLMIDI and FluidSynth to one WASM module
  src/          TypeScript: MIDI file + mapper, player, level scan, pixel UI, speaker filter
  public/       font atlas, icons
  tests/        Playwright: pixel comparison against the Mac app, audio parity
```

libADLMIDI and FluidSynth use the same pinned versions as the Mac build, so both platforms make the same
sound from the same C code.

## Architecture

| Mac (Swift) | Web |
|---|---|
| `Engines.swift` (libADLMIDI, FluidSynth through C) | Same C libraries compiled with Emscripten (Docker image `emscripten/emsdk:4.0.23`, already pulled), behind a small C shim that exposes the functions `Engines.swift` uses |
| `Player.swift` (AVAudioEngine source node) | An AudioWorklet that owns the WASM synth and renders each 128-frame block. The UI sends it commands (play, seek, switch hardware) by message |
| `SongLevel.swift` (silent render on all cores) | Web Workers, each with its own WASM instance, rendering slices in parallel and reporting peaks |
| `MIDIFile.swift` (parsing, mapper channel rewriting) | Ported to TypeScript |
| `SpeakerSim.swift` | Ported to TypeScript, run inside the worklet |
| `PixelCanvas` / `PixelView` / `Widgets` / `AboutDialog` | Ported to TypeScript, drawing a 1x canvas scaled 2x or 3x with `image-rendering: pixelated` |
| UserDefaults (settings, remembered levels) | `localStorage` |
| File > Locate GM.SF2 | A file picker. The font is kept in IndexedDB so it's asked for only once |
| File > Export WAV | Render in a worker, then download the file |

### Making it look exactly the same

- The UI is already a 1x bitmap drawn by our own code, so porting the drawing code reproduces it exactly.
- The exception is text. The Mac app draws Geneva, which can't be shipped to browsers. Plan: add a
  `--glyph-atlas` command to the Mac app that writes every glyph it uses, as rendered, into a PNG.
  The web version draws from that PNG. Then switch the Mac app to draw from the same PNG too, so the
  two can never drift apart and the Mac app no longer depends on Geneva. (Bitmap glyph shapes generally
  aren't protected by copyright in the US the way font files are. If that's a concern, the fallback is
  to hand-draw or adopt a free bitmap font with the same metrics.)
- Test: the Mac app's `--snapshot` PNGs and Playwright screenshots of the page at 1x must match pixel
  for pixel, for the main window, each menu open, and the About dialog.

### Making it sound the same

- Test: render the same MIDI files with the Mac app's `--render` and the web version's export, then
  compare. The FM modes should be nearly bit-identical (same C code; only float rounding can differ).
  Windows 98 mode should be very close.

## Browser gotchas to handle

- **Autoplay:** browsers only start audio after a click or key press. Dropping a file probably doesn't
  count, so the first drop may need one click on Play. Check in Chrome, Firefox and Safari.
- **iPhone silent switch:** Web Audio is muted when the switch is on unless the page asks for playback
  audio. See the knowledge base's `browser-audio-ios-silent-switch-and-autoplay.md`.
- **Threads:** keep the synth single-threaded inside the worklet so we don't need `SharedArrayBuffer`.
  If we ever do, our Caddy can send the two cross-origin isolation headers it requires.
- **Download size:** the WASM module is likely 1-2 MB. Load it once and cache it by its content hash.

## Windows 98 sound font on the web

We can't host `gm.sf2` or `gm.dls`. Windows 98 mode stays greyed out until the visitor drops one in. The
page should explain this in one line. If FluidSynth's DLS loader checks out (see research notes),
visitors with a Windows PC can drop `C:\Windows\System32\drivers\gm.dls` directly with no conversion.

## Hosting

Served as a static folder by our VPS's Caddy, following the knowledge base:

- Workflow: start from `sample-static-site-deploy.yml`, not another repo's workflow. Deploys on push to
  a `prod` branch; `main` never deploys. Server details live only in GitHub secrets, never in this repo.
- Caddy block: added in the `caddy-specular-realms` repo, with the `@hashed_assets` and `no-store` HTML
  headers from `caddy-info.md`. Add the `application/wasm` content type if Caddy doesn't already set it.
- Domain: `retromidi.specr.net` (the zone's wildcard DNS record already covers it).

## Phases

1. **Spike: prove the engines.** Done 2026-12-09, see "Phase 1 results" below.
2. **Core port:** MIDI parsing and mapper, player, level scan, speaker filter. Audio parity tests.
   Done 2026-12-09, see "Phase 2 results".
3. **UI port:** glyph atlas, pixel drawing, widgets, menus, keyboard shortcuts, drag and drop, About.
   Pixel comparison tests. Done 2026-12-09, see "Phase 3 results".
4. **Sound font handling and Export WAV.** Done 2026-12-09, see "Phase 4 results".
5. **Deploy:** workflow, Caddy block, domain. Ready 2026-12-09, see "Phase 5 results".

## Phase 1 results

- `web/engines/build.sh` compiles both libraries plus `shim.c` with Emscripten 4.0.23 in Docker:
  `engines.wasm` 850 KB, `engines.js` 64 KB. No threads, no `SharedArrayBuffer`.
- Same sound: rendered in Node, all three modes match the Mac app's `--render` to within one 16-bit
  step on CANYON.MID, `tests/fixtures/scale.mid` and `tests/fixtures/default-program.mid`
  (`web/engines/parity.mjs`). Getting there took two Mac changes: FluidSynth built with
  `-ffp-contract=off`, and a fix for a Mac bug where the first notes could play the wrong instrument
  (details in the research notes).
- Same in every browser: the spike's browser test (since replaced by phase 2's) rendered 10 s of each mode through the
  AudioWorklet in an OfflineAudioContext. Chromium 149, Firefox 151 and WebKit 26.5 all give output
  bit-identical to Node's. Live playback works in all three.
- Speed (60 s of CANYON.MID rendered on the page's main thread, M1 Max under heavy load):

  | Browser | Win 3.1 | Win 95 | Win 98 |
  |---|---|---|---|
  | Chromium 149 | 125x | 38x | 99x |
  | WebKit 26.5 | 124x | 39x | 80x |
  | Firefox 159 (installed) | 74-102x | 24-33x | 43-76x |

  Windows 95 (Nuked OPL3) is the slowest, at about 3% of one core. Playwright's own Firefox build
  runs WASM 20-30x slower than real Firefox (2-11x), so don't benchmark with it.
- The spike page and its tests were removed in phase 2.

### Carried into phase 2 (from the phase 1 review)

The spike's JavaScript cuts corners the real port must not:

- ~~Build a new engine completely before freeing the old one~~ (done in phase 2: the worklet swaps
  only after a successful build).
- ~~Port the Mac's Windows 98 checks and end-of-song logic~~ (done in phase 2).
- ~~Tag load and status messages with an id; send play together with load~~ (done in phase 2).
- ~~Check frame counts against the WASM buffer sizes~~ (engines cap each call at 4096 frames).
- ~~Test the Play button with the browser's normal autoplay rules~~ (done in phase 3).

## Phase 2 results

- `web/src/core/` ports `MIDIFile`, the engines, `Renderer`, `SongLevel` and `Exporter`;
  `web/src/audio/` holds the worklet (`AudioOut`'s render side), the worker pool (`LevelScanner`)
  and the page-side `AudioOut`; `web/src/model.ts` is `PlayerModel`. Settings and remembered levels
  live in `localStorage`, the sound font in IndexedDB.
- **Exports are byte-identical to the Mac app's**, in every mode, with and without cheap speakers,
  in Node and in Chromium, Firefox and WebKit. `tests/make-golden.sh` records SHA-256s of the Mac
  app's renders of `tests/fixtures/*.mid` in `tests/fixtures/golden.json`;
  `web/tests/unit/parity.test.ts` and `web/tests/browser/audio.spec.ts` render the same files and
  must match. Windows 98 renders are checked when `RETROMIDI_SF2` points at the recorded gm.sf2.
- Two Mac changes made that possible (research notes, 2026-12-09): the speaker filter moved to C
  shared by both builds, and the level scan always uses 8 slices. The web's 16-bit conversion
  copies AVAudioFile's rounding.
- The browser test drives the player like the Mac's `--selftest`: open, play, switch hardware
  mid-song, pause, seek near the end, run off the end.
- Reviewed (one astra xhigh pass, two sol high follow-ups). The fixes that shaped the design: the
  FM seek limit (14 probe seeks, up to ~300 ms on a large file) is worked out in a worker and handed
  to the worklet, and a mid-song FM load waits for it while the old renderer keeps playing; each
  worker task carries the sound font it needs; a finished song only counts if nothing loaded,
  cleared or seeked since. The Mac app's remembered levels moved to `songLevels.v2` (8 fixed slices),
  and `--render` takes `--sf2` so `tests/make-golden.sh` doesn't depend on the adopted font.

## Phase 3 results

- **Text:** `assets/glyphs.txt` is the bitmap font, written by `RetroMIDI --glyph-atlas` from Geneva 10
  exactly as the Mac app drew it (printable ASCII and Latin-1, including the hand-drawn V). The Mac app
  now draws from it too (bundled as a resource; Geneva remains the fallback for other characters), and
  its snapshots came out byte-identical before and after. The web falls back to a browser font for
  characters outside the atlas.
- `web/src/ui/` ports `PixelCanvas`, `Widgets`, `PixelView` and `AboutDialog`, plus a pixel message box
  for the Windows 98 sound font prompt. `app.ts` is the page: a teal desktop, the window scaled by whole
  device pixels (2x or 3x like the Mac, smaller if the screen needs it, so a phone shows it at full
  width), a draggable title bar, minimize to a desktop icon (Close and Exit minimize too: a page can't
  quit), file pickers, drop anywhere, and a download for Export WAV.
- **Pixel tests:** `tests/fixtures/snapshots/cases.json` lists 12 UI states (empty, each hardware,
  speakers, mappers, a long accented file name, every menu with a highlighted item, a disabled item,
  About). `tests/make-snapshots.sh` draws them with the Mac app at 1x (`--snapshot` gained `--scale`,
  `--profile`, `--mapper`, `--speakers` and `--version-line`); `web/tests/browser/pixels.spec.ts` draws
  them on the web and they match pixel for pixel in Chromium, Firefox and WebKit.
- **Behaviour tests** (`ui.spec.ts`): buttons, dragging the track, radios, keyboard shortcuts, Alt
  menus with arrows and mnemonics, click-and-slide menus, File > Open through the browser's picker,
  Export WAV as a download, About, the Windows 98 prompt, minimize/restore and 3x.
- **Review** (astra xhigh, two sol high follow-ups) reshaped the page layer: one canvas covering the
  viewport in exact device pixels, with the window, dialogs and icon composed at whole-pixel positions
  and whole-number scales, so it stays crisp at any `devicePixelRatio` (a test compares device-scale
  screenshots at 1, 1.25, 1.5, 1.75, 2 and 3). Also from review: one pointer at a time with proper
  cancel, a desktop click closes menus, a tap restores the icon on touch screens, the newest dropped or
  picked file wins, files dropped while loading aren't lost, sound fonts are checked (complete RIFF
  sfbk/DLS) before they replace a working one, Control/Command shortcuts from the Mac menu bar
  (O, E, P, period, K), and screen readers get the status bar and dialog text through a live region.
- **Autoplay:** a song that starts before any click shows "Click anywhere to start the sound." in the
  status bar until the page gets a click or key; `autoplay.spec.ts` checks this under Chrome's normal
  rules. (Playwright's `page.evaluate` and locator reads count as user gestures in Chromium, so that
  test only listens to console output until it clicks.) iPhones get `navigator.audioSession.type =
  'playback'` so the silent switch doesn't mute it.

## Phase 4 results

- Choosing Windows 98 without a sound font shows the pixel message box (Locate / Download / Cancel).
  A sound font comes from File > Locate GM.SF2, or by dropping `.sf2` or `.dls` anywhere,
  including onto that prompt. It must be a complete RIFF `sfbk` or DLS file, so a truncated download
  can't replace a working one. It's kept in IndexedDB and used again on the next visit. On iPhones and
  iPads the pickers don't filter by extension (iOS greys out types it doesn't know).
- Export WAV renders in a worker, shows its progress in the status bar, and downloads as
  `<song> (<hardware>[ speakers]).wav`, the Mac's name.
- `soundfont.spec.ts` (with `RETROMIDI_SF2`): drop gm.sf2 on the prompt, play Windows 98, reload and
  play again without being asked, then Export WAV and compare with the Mac's render (byte-identical);
  and a fake `.sf2` is refused. DLS is still untested for lack of a `gm.dls` (research notes).
- Ports: `pnpm dev` serves on 7722, the browser tests on 7723.

## Phase 5 results

- `.github/workflows/deploy-web.yml`, from the knowledge base's sample: a push to `prod` compiles the
  engines, runs the type check and unit tests (parity included), builds, and swaps the release in
  atomically on the server, keeping the one before. It then proves the live site: this run's
  `_release-id`, `no-store` on the page, `immutable` on hashed assets, `application/wasm` on the
  engines and `no-store` on a 404. Before upload it checks that every file the page and scripts refer
  to (entry, worker, worklet, engines) is in the build and that every file in `assets/` has a hashed
  name. Each release carries the previous one's own assets (`_own-assets`), so a page loaded during the
  switch still works. It refuses to deploy a commit that is no longer `prod`'s tip (a re-run of an old
  run) or into a folder without its `.deploy-project` marker. Server details are repo secrets only.
- Caddy block for `retromidi.specr.net` (in `caddy-specular-realms`): the standard static tiers plus a
  security policy (`'wasm-unsafe-eval'` for the engines, `connect-src 'self'`, so the page's own requests
  can only go to this site; dropped files stay local because nothing uploads them). Caddy 2.8.4 serves `.wasm` as `application/wasm` and gzips it (885 KB to 398 KB) on its own.
- Checked locally: the block, with only the address and root changed, served `web/dist` from Caddy
  2.8.4 in Docker; every tier's headers were right, and the browser tests passed against it in all
  three browsers with the policy on (`PW_BASE_URL`). The server script was run in Ubuntu: first
  deploy, repeats, pruning, a repeated id and a bundle without `index.html` (refused, site untouched).
- The README links to the web player.

## Open questions

- Whether the web page links to the Mac download (the About box already names the GitHub repo).
- Phones: the window is a fixed pixel size. Decide whether to support small screens (scale to fit) or
  only desktop browsers.
