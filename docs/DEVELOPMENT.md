# Development

## Building

Needs macOS 14 or later. Tested on Apple Silicon with Swift 6.2.3 (through swiftly) and CMake 4.4. Apple's own Swift from Xcode or the Command Line Tools may also work, but only swiftly's has been tested.

```sh
./build.sh              # builds build/RetroMIDI.app
./build.sh --install    # and copies it into ~/Applications
./build.sh --release    # and makes dist/RetroMIDI-<version>.dmg, .zip and SHA256SUMS.txt
tests/smoke.sh          # quick checks on the built app
```

The first build takes about a minute. `build.sh` checks for the tools it needs, downloads libADLMIDI and FluidSynth at pinned versions into `ThirdParty/`, builds both as static libraries, builds the app, copies the license texts into it and signs it ad hoc. The app links nothing outside macOS, so the same build runs on any Apple Silicon Mac with macOS 14 or later. If you move the folder, delete `.build/`, `build/`, `ThirdParty/libADLMIDI/build/` and `ThirdParty/fluidsynth/build/` and build again.

Quit RetroMIDI before rebuilding, because the build replaces the app it's running from.

The version comes from git: a `vX.Y.Z` tag on the current commit, or `0.0.0` otherwise. `RETROMIDI_VERSION` overrides it. The build number is the commit count.

`tests/smoke.sh` checks that the app links only macOS's own libraries, that its signature verifies, that it draws its window, and that both FM modes render sound from `tests/fixtures/scale.mid`.

## How the sound is made

- Windows 3.1: libADLMIDI bank 77 (from `MSADLIB.DRV`), the MS AdLib volume model, OPL2 emulation (MAME, falling back to YMFM, then Nuked).
- Windows 95: libADLMIDI bank 58 (The Fat Man's Win9x set), the Win9x volume model, Nuked OPL3 emulation.
- Windows 98: FluidSynth with `gm.sf2` and linear interpolation.

## Command line

```sh
RetroMIDI --render 31|95|98 [--speakers] [--mapper auto|base|extended|all] in.mid out.wav
RetroMIDI --info in.mid         # channel usage and what Auto would pick
RetroMIDI --level in.mid        # the level measurement, sliced vs. one pass, with timings
RetroMIDI --selftest in.mid     # drives live playback with the output muted
RetroMIDI --snapshot out.png [in.mid]
```

Run these on `build/RetroMIDI.app/Contents/MacOS/RetroMIDI`.

## Releasing a new version

Work on `main` as usual. When it's worth shipping:

```sh
scripts/release.sh 1.1.0
```

The script stops unless you're on `main`, everything is committed and pushed, and the version is newer than the last release. Then it builds the app, runs the smoke test, lists the commits since the last release and asks you to confirm. It tags the commit `v1.1.0` and pushes the tag, and GitHub Actions builds the app and publishes the release in about four minutes. The release notes are `docs/release-notes.md` followed by GitHub's list of changes.

Version numbers: bump the last number for fixes (1.0.1), the middle one for new features (1.1.0), and the first one for big changes (2.0.0).

To try the release build on GitHub without publishing anything, go to Actions > Release > Run workflow.

If a release turns out broken, publish a fixed version with the next number. To withdraw it completely, `gh release delete v1.1.0 --cleanup-tag` removes the release and its tag.

There are no release branches. `main` is where work happens and where Mac releases are tagged from. The `prod` branch planned for the web version deploys the website only.

## Deferred from review

- If dropping channels joins two event gaps into one longer than 268 million ticks, the rewritten file is invalid. No real file has a gap that size.
