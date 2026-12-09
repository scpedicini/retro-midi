# RetroMIDI

A tiny Mac MIDI player, drawn like a Windows 3.1 app, that plays any MIDI file the way old Windows PCs did.

| Hardware switch | What makes the sound |
|---|---|
| **Windows 3.1** (Sound Blaster) | Yamaha OPL2 (YM3812) emulation, instrument patches from Windows 3.1's `MSADLIB.DRV`, its volume curve, mono output |
| **Windows 95** (Sound Blaster 16) | Yamaha OPL3 (YMF262) emulation (Nuked OPL3), the Win9x FM driver patches, the Win9x SB16 volume curve |
| **Windows 98/XP** (GS Wavetable) | Microsoft's own GS Wavetable samples (`gm.dls`, Roland 1996, converted to `gm.sf2`), played by FluidSynth with linear interpolation |

The FM side uses [libADLMIDI](https://github.com/Wohlstand/libADLMIDI) (bank 77 for Windows 3.x and bank 58 for Win9x), and the sample side uses [FluidSynth](https://github.com/FluidSynth/fluidsynth).

## Download

Get the latest `.dmg` from [Releases](https://github.com/scpedicini/retro-midi/releases/latest). It needs an Apple Silicon Mac (M1 or later) and macOS 14 Sonoma or later.

1. Open the `.dmg` and drag **RetroMIDI** to **Applications**.
2. Open RetroMIDI. The first time, macOS stops it, because the app isn't registered with Apple (that costs $99 a year). To allow it, once:
   - **macOS 15 or later:** click **Done**, open **System Settings > Privacy & Security**, scroll down to "RetroMIDI was blocked", click **Open Anyway** and confirm.
   - **macOS 14:** Control-click RetroMIDI in Applications, choose **Open**, then click **Open**.

Or install from Terminal, with no warning at all:

```sh
curl -fsSL https://raw.githubusercontent.com/scpedicini/retro-midi/main/install.sh | sh
```

The script ([install.sh](install.sh)) downloads the latest release, checks its checksum and copies the app to `/Applications`. Run it again to update.

## Use

Drag a `.mid`, `.midi`, `.rmi` or `.kar` file onto the window. Change the hardware at any time, even mid-song.

- **Keys:** Space plays or pauses, 1/2/3 pick the hardware, S toggles the speakers, and the left/right arrows skip 5 s.
- **Volume:** each song plays at one fixed volume, like a knob set once before it starts. Before a song first plays, the app renders it silently on all cores to find its loudest moment, which takes a fraction of a second; the other two hardware settings are measured right behind it, so switching is immediate. Levels are remembered, so a song played before starts at once. A song that would overshoot full scale is turned down just enough to fit; quieter songs are left alone. There is no limiter or compressor, so the synth's own sound and dynamics are unchanged.
- **Cheap speakers:** simulates mid-90s plastic desktop speakers: no bass below about 170 Hz, rolled-off highs, a honky midrange and slight distortion.
- **Mapper menu:** chooses which channels are played, the way Windows' MIDI Mapper did. Old Microsoft-style files contain the song twice: a full arrangement on channels 1-10 and a cut-down 4-part one on 13-16. *Auto* plays the cut-down part on Windows 3.1 and the full one otherwise. Ordinary files always play all 16 channels.
- **File > Export WAV** renders the current settings to a file.
- The ▲ button in the title bar switches between 2x and 3x pixels.

## Build on a fresh Mac

Needs macOS 14 or later. Tested on Apple Silicon with Swift 6.2.3, CMake 4.4 and FluidSynth 2.5.

```sh
# 1. Tools (skip any you already have)
xcode-select --install                      # Apple Command Line Tools: git, clang, codesign
brew install cmake swiftly
swiftly init                                # once per machine; follow its prompt to update your shell

# 2. Get the code and build
git clone https://github.com/scpedicini/retro-midi.git
cd retro-midi
swiftly install                             # installs the Swift version pinned in .swift-version
./build.sh                                  # builds build/RetroMIDI.app
./build.sh --install                        # or: build and copy it into ~/Applications
./build.sh --release                        # or: also make dist/RetroMIDI-<version>.dmg and .zip
tests/smoke.sh                              # quick checks on the built app
```

The first build takes about a minute. `build.sh` checks for the tools above, downloads libADLMIDI and FluidSynth at pinned versions into `ThirdParty/`, builds both as static libraries, builds the app, and signs it ad hoc. The app links nothing outside macOS, so the same build runs on any Apple Silicon Mac with macOS 14 or later. Nothing else needs configuring, and the folder can live anywhere. If you move it later, delete `.build/`, `build/`, `ThirdParty/libADLMIDI/build/` and `ThirdParty/fluidsynth/build/` and run `./build.sh` again.

The version comes from git: a `vX.Y.Z` tag on the current commit, or `0.0.0` otherwise (`RETROMIDI_VERSION` overrides it). Pushing a version tag makes GitHub build the release and publish it under Releases (see `.github/workflows/release.yml`).

Apple's own Swift (from Xcode or the Command Line Tools) may also work, but only the swiftly toolchain has been tested.

### The Windows 98 sound font

The Windows 3.1 and 95 modes work immediately. The Windows 98 mode also needs `gm.sf2` (3 MB), which is not included because it is Roland's copyright. It is Microsoft's `gm.dls` (found in `C:\Windows\System32\drivers` on any Windows PC) converted to SoundFont format. When you switch to Windows 98 without it, RetroMIDI asks for it (or choose File > Locate GM.SF2). It keeps its own copy in `~/Library/Application Support/RetroMIDI/`, so the original can be moved or deleted afterwards.

## Command line

```sh
RetroMIDI --render 31|95|98 [--speakers] [--mapper auto|base|extended|all] in.mid out.wav
RetroMIDI --info in.mid         # channel usage and what Auto would pick
RetroMIDI --level in.mid        # the level measurement, sliced vs. one pass, with timings
RetroMIDI --selftest in.mid     # drives live playback with the output muted
RetroMIDI --snapshot out.png [in.mid]
```

## Known limits

- In Auto mode, Windows 95 and 98 play only channels 1-10 of dual-arranged files. That matches what Microsoft's authoring guidelines intended, but I haven't checked it against a real Windows 95 MIDI Mapper.
- A file is treated as dual-arranged when it has notes on 1-10 and on 13-16 and none on 11-12. A modern General MIDI file laid out that way would wrongly lose channels 13-16 in Auto mode. Pick *All 16 channels* if that happens.
- FluidSynth's reverb and envelopes differ a little from Microsoft's software synth.
- Windows 98 mode refuses format-2 and SMPTE-timed MIDI files, because FluidSynth's player can't load them. Use an FM mode for those.
- Deferred from review: if dropping channels joins two event gaps into one longer than 268 million ticks, the rewritten file is invalid. No real file has a gap that size.
- Deferred from review: Finder may leave RetroMIDI out of "Open With" for `.rmi` files, because another app (VLC) has registered its own type for them. Dragging `.rmi` files onto the window works.
- License: GPL-3 (see [LICENSE](LICENSE)), because libADLMIDI is. FluidSynth is LGPL-2.1-or-later; the Windows 95 FM patches (The Fat Man) are MIT and the YMFM emulator is BSD. All their license texts are in the app at `Contents/Resources/Licenses`. `gm.sf2` is Roland's copyright and is not bundled.
