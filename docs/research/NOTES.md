# Research notes

A running log of facts checked while planning releases. Newest first. Say how each one was checked.

## 2026-12-09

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
