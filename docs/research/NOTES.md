# Research notes

A running log of facts checked while planning releases. Newest first. Say how each one was checked.

## 2026-12-09

- **AVAudioFile converts float to 16-bit as round(x * 32768), halves away from zero.** Checked
  against all 10.8 million samples of a Mac export of CANYON.MID: JavaScript's `Math.round` (halves
  toward +infinity) differed on 534 exact halves, the away-from-zero rule on none.
- **The cheap-speakers filter couldn't match across platforms in Swift or JavaScript.** Apple's
  `cosf`/`sinf` differ from correctly rounded results in the last bit for some of the filter
  coefficients, and `tanhf` differs from `Math.tanh` (which itself isn't specified to be the same
  in every browser). It's now C (`Sources/CSpeakers`), compiled into both apps: the coefficients
  are constants (the exact values the Swift code computed at 44.1 kHz) and `tanh` is musl's
  `tanhf`/`expm1f`, which use only basic arithmetic. The Mac's speaker output changed by one 16-bit
  step in 506 of 10.8 million samples.
- **The level scan used one slice per performance core**, so a song's gain could differ slightly
  between Macs. It now always uses 8 slices (unchanged on an 8-performance-core M1 Max), which the
  web version also uses.

- **Fused multiply-adds made Windows 98 differ between Mac and web.** Apple's clang fuses `a*b+c`
  on ARM by default; WebAssembly can't. In FluidSynth the difference grows quickly (22 dB below the
  signal in the first 10 s of CANYON.MID, starting at the first note). A native build with
  `-ffp-contract=off` is bit-identical to the WASM build, so `build.sh` now builds FluidSynth that
  way. libADLMIDI matched without the flag. Checked by rendering natively with and without the flag
  and comparing hashes.
- **Mac bug: the first notes could play the wrong instrument (Windows 3.1 and 95).** `ADLEngine`
  found the last seekable point by seeking the playing device 14 times, then rewinding. Rewinding
  doesn't reset programs, so a channel that relies on the default instrument started with whatever
  program the song set last. Seeking back in the app did the same. Found by the Codex review with a
  two-note file (`tests/fixtures/default-program.mid`); the Mac and web renders differed by 6,000+
  16-bit steps. Fixed: the probe uses its own device, and seeks call `adl_reset` first. `adl_reset`
  alone after the probe wasn't enough to match a fresh device (chip state survives too).
- **FluidSynth needs C++ exceptions in the WASM build.** Its DLS loader uses `try`/`catch`. With
  Emscripten's default (exceptions off), a missing or unreadable sound font threw into JavaScript
  and skipped cleanup. Built with `-fwasm-exceptions`, both now return a null synth and the next
  valid load works. Checked in Node.
- **libADLMIDI's output depends on the render block size.** When one of its timing periods (at most
  512 samples) straddles two `adl_playFormat` calls, it runs the events at the end of the first
  call, so notes can start up to 512 samples (~12 ms) early. The Mac app renders 4096-frame chunks
  for export and smaller blocks live, so this was already true there. Too small to hear; parity
  tests must use 4096-frame chunks like the Mac export. FluidSynth is nearly independent of block
  size (53 dB below the signal), since it schedules events every 64 frames inside each call.
  Checked by rendering 128- and 4096-frame blocks in Node, and reading `adl_playFormat`.
- **FluidSynth's build downloads gcem** (a compile-time math library) from GitHub when the submodule
  is missing. It's pinned to commit `012ae73c` and checked against a SHA-256 in `FindGCEM.cmake`.
- **Playwright's Firefox runs WASM 20-30x slower than real Firefox** (2-11x real time vs 24-102x for
  the same benchmark in the installed Firefox 159). Forcing the optimizing-JIT prefs didn't help.
  Checked with the spike's `?autobench` page in both.

- **Static FluidSynth 2.5.7 matches Homebrew's exactly.** Built with `-Dosal=cpp11`, no drivers, no
  libsndfile. `--render 31/95/98` of `canyon.mid` and a Rise of the Triad file give byte-identical WAVs
  to the Homebrew-linked build (`cmp`). Without libsndfile, SF3 (compressed) sound fonts don't load;
  `gm.sf2` is uncompressed, so that's fine.
- **The configure summary confirms native DLS support** in that build ("Support for DLS files: yes,
  native: yes"). Testing it still needs a `gm.dls`; there's none on this Mac.
- **FM bank licenses** (libADLMIDI `fm_banks_new/`): the Win9x bank (The Fat Man) is MIT, so its notice
  must ship with the app. The Windows 3.1 bank (from `MSADLIB.DRV`) has no notice in libADLMIDI; it's
  Microsoft's data, distributed by libADLMIDI the same way as every other OPL player does. The YMFM
  emulator is BSD-3-Clause, which also requires its notice.
- **Crash at the end of `--selftest`** (report `RetroMIDI-2026-12-09-120737.ips`):
  `swift_abortRetainUnowned` in the `AVAudioSourceNode` block. The block captured `AudioOut` as
  `unowned`; when the model was freed while Core Audio was rendering, the retain aborted. Fixed by moving
  the audio-thread state into an object the block owns and stopping the engine in `deinit`. 6 of 6
  self-test runs were clean afterwards (before: 1 crash in 2 runs).

## 2026-12-07

- **FluidSynth has a native DLS loader.** The Homebrew build (2.5.7) contains `fluid_dls_font` and DLS
  error strings (`strings libfluidsynth.dylib`). So Windows' own `gm.dls` may load directly, with no
  conversion to `gm.sf2`. **Still to check:** load `gm.dls`, render a few files with `--render 98`, and
  compare against the converted `gm.sf2` by ear and spectrogram. The converter may have changed
  envelopes or reverb sends, in which case one of the two is closer to real Windows 98.
- **FluidSynth license:** LGPL-2.1-or-later (`brew info fluid-synth`). It can be bundled in a GPL-3 app.
- **Homebrew FluidSynth's dependencies** (`otool -L`): glib, gthread, gettext (libintl), libsndfile,
  portaudio, readline. None are needed if FluidSynth is built with its C++11 OS layer and the drivers
  and file-format extras turned off.
- **The FluidSynth functions the app uses** (from `Engines.swift`): settings, synth, `sfload`,
  `write_float`, interpolation method, active voice count, all-sounds-off, and the MIDI file player
  (`add_mem`, play, stop, seek, status, current tick). This is the surface the web version's C shim must
  expose.
- **Tooling on this Mac:** Node 22 through nvm. Emscripten isn't installed locally, but the Docker image
  `emscripten/emsdk:4.0.23` is already pulled (knowledge base `TOOLS.md`).
- **Knowledge base, distribution:** `macos-apps-without-xcode.md` confirms that ad-hoc signed apps are
  blocked by Gatekeeper on other Macs and that only Developer ID plus notarization removes it.
