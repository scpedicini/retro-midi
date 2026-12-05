# RetroMIDI

A tiny Mac MIDI player, drawn like a Windows 3.1 app, that plays any MIDI file the way old Windows PCs did.

| Hardware switch | What makes the sound |
|---|---|
| **Windows 3.1** (Sound Blaster) | Yamaha OPL2 (YM3812) emulation, instrument patches from Windows 3.1's `MSADLIB.DRV`, its volume curve, mono output |
| **Windows 95** (Sound Blaster 16) | Yamaha OPL3 (YMF262) emulation (Nuked OPL3), the Win9x FM driver patches, the Win9x SB16 volume curve |
| **Windows 98/XP** (GS Wavetable) | Microsoft's own GS Wavetable samples (`gm.dls`, Roland 1996, converted to `gm.sf2`), played by FluidSynth with linear interpolation |

The FM side uses [libADLMIDI](https://github.com/Wohlstand/libADLMIDI) (bank 77 for Windows 3.x and bank 58 for Win9x), and the sample side uses [FluidSynth](https://github.com/FluidSynth/fluidsynth).

## Use

Drag a `.mid`, `.midi`, `.rmi` or `.kar` file onto the window. Change the hardware at any time, even mid-song.

- **Keys:** Space plays or pauses, 1/2/3 pick the hardware, S toggles the speakers, and the left/right arrows skip 5 s.
- **Volume:** each song plays at one fixed volume, like a knob set once before it starts. Before a song first plays, the app renders it silently on all cores to find its loudest moment, which takes a fraction of a second; the other two hardware settings are measured right behind it, so switching is immediate. Levels are remembered, so a song played before starts at once. A song that would overshoot full scale is turned down just enough to fit; quieter songs are left alone. There is no limiter or compressor, so the synth's own sound and dynamics are unchanged.
- **Cheap speakers:** simulates mid-90s plastic desktop speakers: no bass below about 170 Hz, rolled-off highs, a honky midrange and slight distortion.
- **Mapper menu:** chooses which channels are played, the way Windows' MIDI Mapper did. Old Microsoft-style files contain the song twice: a full arrangement on channels 1-10 and a cut-down 4-part one on 13-16. *Auto* plays the cut-down part on Windows 3.1 and the full one otherwise. Ordinary files always play all 16 channels.
- **File > Export WAV** renders the current settings to a file.
- The ▲ button in the title bar switches between 2x and 3x pixels.

## Build

```sh
./build.sh            # builds build/RetroMIDI.app
./build.sh --install  # also installs it into ~/Applications
```

You need CMake, `brew install fluid-synth`, and Swift 6.2 (the Command Line Tools are enough). The script clones and builds libADLMIDI the first time it runs. The Windows 98 profile looks for `~/misc/soundfonts/gm.sf2`; to use a different file, choose File > Locate GM.SF2.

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
- The app links Homebrew's FluidSynth, so after a major FluidSynth upgrade, run `./build.sh` again.
- Windows 98 mode refuses format-2 and SMPTE-timed MIDI files, because FluidSynth's player can't load them. Use an FM mode for those.
- Deferred from review: if dropping channels joins two event gaps into one longer than 268 million ticks, the rewritten file is invalid. No real file has a gap that size.
- Deferred from review: Finder may leave RetroMIDI out of "Open With" for `.rmi` files, because another app (VLC) has registered its own type for them. Dragging `.rmi` files onto the window works.
- License: libADLMIDI is GPL-3, so the app is too. `gm.sf2` is Roland's copyright and is not bundled.
