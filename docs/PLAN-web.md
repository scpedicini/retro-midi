# Plan: RetroMIDI on the web

**Status:** not started; comes after the Mac release. **Written:** 2026-12-07.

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
- Domain: to be decided (for example `retromidi.specr.net`).

## Phases

1. **Spike: prove the engines.** Compile libADLMIDI and FluidSynth to WASM, play a MIDI file in an
   AudioWorklet in Chrome, Firefox and Safari, and measure CPU use. If this fails, everything else
   changes, so it comes first.
2. **Core port:** MIDI parsing and mapper, player, level scan, speaker filter. Audio parity tests.
3. **UI port:** glyph atlas, pixel drawing, widgets, menus, keyboard shortcuts, drag and drop, About.
   Pixel comparison tests.
4. **Sound font handling and Export WAV.**
5. **Deploy:** workflow, Caddy block, domain.

## Open questions

- Domain name.
- Whether the web page links to the Mac download, and the Mac README links to the web player.
- Phones: the window is a fixed pixel size. Decide whether to support small screens (scale to fit) or
  only desktop browsers.
