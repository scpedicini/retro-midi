# RetroMIDI

A small MIDI player for Mac and the web that looks like a Windows 3.1 app and plays MIDI files the way old Windows PCs did.



https://github.com/user-attachments/assets/7309c859-03c8-4f51-814b-b68b4e790441


| Hardware switch | What makes the sound |
|---|---|
| Windows 3.1 (Sound Blaster) | Mono Yamaha OPL2 emulation with the patches and volume curve from Windows 3.1's `MSADLIB.DRV`, expanded to 24 melodic voices with one shared drum kit |
| Windows 95 (Sound Blaster 16) | Yamaha OPL3 FM emulation with the Win9x FM driver's patches and volume curve |
| Windows 98/XP (GS Wavetable) | Microsoft's GS Wavetable samples (`gm.dls`, made by Roland in 1996), played by FluidSynth |
| Roland Sound Canvas | SC-55 firmware 1.21 running on 88emu (gearmulator) by The Usual Suspects, with Nuked-SC55 by nukeykt |
| IBM PC speaker | One square wave from an emulated 8253 timer, with the song arranged for a single voice and pitch-slide drums, through a model of the IBM 5150's drive circuit and 2.25-inch cone |

The FM sound comes from [libADLMIDI](https://github.com/Wohlstand/libADLMIDI) and the samples from [FluidSynth](https://github.com/FluidSynth/fluidsynth).

The [web player](https://retromidi.specr.net) runs in your browser. Your MIDI files stay on your computer.

Press **4** or choose **Roland Sound Canvas** to play through the SC-55. The browser checks for
a saved set of ROMs, then tries the configured download sources. You can also use
**File > Locate Sound Canvas ROMs…** on either platform. Choose your SC-55 v1.21 ZIP or
select the five files together. The Mac app also accepts a folder.

RetroMIDI verifies all five files and saves a local copy. The device boots in the background
the first time you switch. Songs then start without a volume scan.

Press **5** or choose **IBM PC Speaker** to hear a song the way a PC with no sound card
would have played it. The speaker can only sound one note at a time, so the tune holds it, and bass
and accompaniment notes cut in for a moment where they start. A chord is a quick roll up to its top
note. Kick, snare and toms are short pitch slides. Hi-hats and cymbals are left out. It needs no extra files. [The plan](docs/PLAN-pc-speaker.md) has the
research behind it.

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

- Space plays and pauses, 1–5 pick the hardware, S toggles the speakers, and the left and right arrows skip 5 seconds.
- Cheap speakers imitates mid-90s plastic desktop speakers: no bass below about 170 Hz, dull highs, a honky midrange and a little distortion.
- The Mapper menu picks which channels play, like Windows' MIDI Mapper did. Old Microsoft-style files hold the song twice, a full arrangement on channels 1-10 and a cut-down one on 13-16. Auto plays the cut-down one on Windows 3.1 and the full one otherwise. Ordinary files always play all 16 channels.
- File > Export WAV renders the song with the selected hardware, mapper and speaker settings.
- The ▲ button in the title bar switches between 2x and 3x pixels.

On the Mac, Sound Canvas and the PC speaker play at a fixed gain. In the Windows modes, the app measures the loudest moment before playback and remembers the result. WAV export also uses a single volume setting for the whole song.

The web player starts without scanning the song. For the bundled albums, it matches loudness across all five devices and gently limits brief peaks. Web WAV exports use the same adjustment.

For other files or settings, the web player uses fixed gain on Sound Canvas and the PC speaker. In the Windows modes it looks about 46 ms ahead and lowers the volume when a louder passage would exceed the peak target. Earlier passages can sound louder than in the WAV export.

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

## License

GPL-3 (see [LICENSE](LICENSE)), because libADLMIDI is. FluidSynth is LGPL-2.1-or-later, the Windows 95 FM patches (The Fat Man) are MIT, and the YMFM emulator is BSD. The Sound Canvas uses gearmulator (GPL-3) and Nuked-SC55 (GPL-2.0-or-later). Both builds include the license notices. The sound bank and SC-55 ROMs are excluded from both builds.

The exact source for each release is its [tagged commit](https://github.com/scpedicini/retro-midi/tags).
[Dependency revisions](scripts/fetch-deps.sh) include the [gearmulator fork](https://github.com/scp-forks/gearmulator).
See [Development](docs/DEVELOPMENT.md) for build instructions.
