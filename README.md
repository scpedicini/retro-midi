# RetroMIDI

A small Mac MIDI player that looks like a Windows 3.1 app and plays MIDI files the way old Windows PCs did.

<img src="docs/images/screenshot.png" width="624" alt="RetroMIDI playing CANYON.MID in Windows 3.1 mode: a Windows 3.1 style window with a song info box, a position slider, play, pause, stop and eject buttons, a Cheap speakers checkbox, and Sound Hardware radio buttons for Windows 3.1, 95 and 98/XP">

| Hardware switch | What makes the sound |
|---|---|
| Windows 3.1 (Sound Blaster) | Yamaha OPL2 FM emulation with the instrument patches and volume curve from Windows 3.1's `MSADLIB.DRV`, in mono |
| Windows 95 (Sound Blaster 16) | Yamaha OPL3 FM emulation with the Win9x FM driver's patches and volume curve |
| Windows 98/XP (GS Wavetable) | Microsoft's GS Wavetable samples (`gm.dls`, made by Roland in 1996), played by FluidSynth |

The FM sound comes from [libADLMIDI](https://github.com/Wohlstand/libADLMIDI) and the samples from [FluidSynth](https://github.com/FluidSynth/fluidsynth).

## Install

You need an Apple Silicon Mac (M1 or later) with macOS 14 or later.

The easiest way is this Terminal command. It downloads the latest release, checks it against its checksum and puts RetroMIDI in your Applications folder. Run it again whenever you want to update.

```sh
curl -fsSL https://raw.githubusercontent.com/scpedicini/retro-midi/main/install.sh | sh
```

You can also download the `.dmg` from [Releases](https://github.com/scpedicini/retro-midi/releases/latest) and drag RetroMIDI to Applications. The first time you open it, macOS blocks it with a warning like this:

<img src="docs/images/gatekeeper-blocked.jpg" width="372" alt="macOS warning: RetroMIDI.app can't be opened because Apple cannot check it for malicious software">

That's because I haven't paid Apple $99 a year to register the app, not because anything is wrong with it. You only have to allow it once: click OK (or Done), go to System Settings > Privacy & Security, scroll down to "RetroMIDI was blocked" and click Open Anyway, then Open.

### Windows 98 mode

Windows 3.1 and 95 work straight away. Windows 98 needs Microsoft's sound bank, `gm.sf2` (3 MB), which I can't include because Roland owns it. You can [download it from Musical Artifacts](https://musical-artifacts.com/artifacts/713) (it's the `gm.dls` from any Windows PC, converted to SoundFont format). Switch to Windows 98 and RetroMIDI asks you for the file. It keeps its own copy, so you can delete the download afterwards.

## Use

Drag a `.mid`, `.midi`, `.rmi` or `.kar` file onto the window. You can switch hardware at any time, even mid-song.

- Space plays and pauses, 1, 2 and 3 pick the hardware, S toggles the speakers, and the left and right arrows skip 5 seconds.
- Cheap speakers imitates mid-90s plastic desktop speakers: no bass below about 170 Hz, dull highs, a honky midrange and a little distortion.
- The Mapper menu picks which channels play, like Windows' MIDI Mapper did. Old Microsoft-style files hold the song twice, a full arrangement on channels 1-10 and a cut-down one on 13-16. Auto plays the cut-down one on Windows 3.1 and the full one otherwise. Ordinary files always play all 16 channels.
- File > Export WAV saves what you hear to a file.
- The ▲ button in the title bar switches between 2x and 3x pixels.

Each song plays at one fixed volume, like a knob set before it starts. The first time you play a song, RetroMIDI renders it silently (it takes a fraction of a second) to find its loudest moment, and turns it down only if it would clip. It remembers the result, and measures the other two hardware settings right after, so switching is instant. There's no limiter or compressor, so the synths keep their own sound and dynamics.

## Build from source

```sh
xcode-select --install
brew install cmake swiftly
swiftly init                  # once per machine
git clone https://github.com/scpedicini/retro-midi.git
cd retro-midi
swiftly install               # the Swift version in .swift-version
./build.sh                    # makes build/RetroMIDI.app
```

[docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) has the details: what the build does, the command-line options, tests, and how to publish a new release.

## Known limits

- Auto mode treats a file as dual-arranged when it has notes on channels 1-10 and 13-16 and none on 11-12. A modern file laid out that way loses channels 13-16, so pick All 16 channels for it. I also haven't checked Auto's choice for Windows 95 and 98 against a real Windows 95 MIDI Mapper.
- FluidSynth's reverb and envelopes differ a little from Microsoft's software synth.
- Windows 98 mode can't play format-2 or SMPTE-timed MIDI files. Use an FM mode for those.
- Finder may leave RetroMIDI out of Open With for `.rmi` files, because VLC registers its own type for them. Dragging them onto the window works.

## License

GPL-3 (see [LICENSE](LICENSE)), because libADLMIDI is. FluidSynth is LGPL-2.1-or-later, the Windows 95 FM patches (The Fat Man) are MIT, and the YMFM emulator is BSD. Their license texts ship inside the app. `gm.sf2` is Roland's copyright and isn't included.
