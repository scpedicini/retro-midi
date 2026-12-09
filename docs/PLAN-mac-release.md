# Plan: Mac release on GitHub

**Status:** built and tested locally (2026-12-09); not yet released. **Written:** 2026-12-07.

## Progress (2026-12-09)

Done:
- Public-release audit: clean (gitleaks and trufflehog over full history, no binaries or LFS, no Actions
  runs, releases, issues or wiki content).
- FluidSynth 2.5.7 built from source as a static library (no glib, drivers or extras). The app links
  only macOS's own libraries. Renders of two songs in all three modes are byte-for-byte identical to the
  Homebrew build.
- Version from the git tag, bundle ID `io.github.scpedicini.retromidi`, version and license line in About.
- Sound font: copied into `~/Library/Application Support/RetroMIDI/`; picking Windows 98 without one asks
  for it.
- `build.sh --release` makes the `.dmg`, `.zip` and `SHA256SUMS.txt`. License texts ship in
  `Contents/Resources/Licenses`. Top-level `LICENSE` added.
- `tests/smoke.sh` and `tests/fixtures/scale.mid` (an original test file).
- `.github/workflows/release.yml`, `docs/release-notes.md`, `install.sh`, README Download section.
- Fixed a crash found while testing: the audio callback captured the player `unowned`, so freeing the
  player during a render aborted the process (seen at the end of `--selftest`).

Still to do:
- First workflow run: needs the changes pushed. Try a manual run (Actions > Release > Run workflow)
  before pushing the first tag.
- `install.sh` can only be tested end to end once a release exists.
- Test on a Mac or user account that has never seen the app, downloading from the real release page.
- `gm.dls` support: needs a copy of the file to test (none on this Mac).
- Optional: screenshots of the Gatekeeper steps for the README.

Goal: anyone with an Apple Silicon Mac on macOS 14 or later can go to the repo's Releases page, download a
versioned `.dmg`, drag RetroMIDI to Applications and play a MIDI file, without Homebrew, a compiler or
the Terminal.

## What blocks that today

| Problem | Why | Fix |
|---|---|---|
| The app links Homebrew's FluidSynth | `otool -L` shows `/opt/homebrew/...` for FluidSynth, glib, gettext, libsndfile, portaudio and readline; none of these exist on another Mac | Build FluidSynth from source at a pinned version, statically, with the optional pieces turned off (below) |
| No version numbers | `CFBundleShortVersionString` is hard-coded to `1.0` | Take the version from the git tag |
| Ad-hoc signature, no notarization | No paid Apple Developer account (decided: we won't buy one) | We can't remove the warning. We make it as painless as possible (next section) |
| Windows 98 mode needs a file we can't ship | `gm.sf2` is Roland's copyright | Better first-run handling, and accept Windows' `gm.dls` directly (see research notes) |

## Gatekeeper without the $99 account

There is no free way to make a downloaded app open with a plain double-click. Apple only trusts apps that
are signed with a Developer ID and notarized, and both need the paid membership. What we can do:

1. **Sign ad hoc.** Apple Silicon refuses to run unsigned code at all. With an ad-hoc signature,
   macOS shows "Apple could not verify..." instead of the worse "RetroMIDI is damaged".
2. **Tell users exactly what to do, with screenshots,** in the README and the release notes:
   - macOS 14 (Sonoma): right-click the app, choose Open, then Open again.
   - macOS 15 and later: open it once, click Done, then go to System Settings > Privacy & Security,
     scroll down and click **Open Anyway**. This is needed only once.
3. **Offer a one-line Terminal install** as the alternative. Files downloaded by `curl` don't get the
   quarantine flag that triggers Gatekeeper, so a short script that fetches the latest release zip and
   copies the app to `/Applications` opens without any warning. Some people distrust
   `curl | bash`, so the script must be short and readable and live in the repo.
4. Possibly a Homebrew tap later. Homebrew has been phasing out its workarounds for unsigned apps, so
   check its current rules before relying on it.

## Steps

### 1. Bundle FluidSynth

- Fetch FluidSynth at a pinned release into `ThirdParty/fluidsynth`, like libADLMIDI, and build a static
  library with CMake. Turn off everything the app doesn't use: audio drivers (it uses AVAudioEngine),
  MIDI drivers, readline, libsndfile, portaudio, libinstpatch, OpenMP and D-Bus. Use the C++11 OS layer
  so glib isn't needed. Check the exact option names against the pinned version's `CMakeLists.txt`.
  **Keep the native DLS loader.**
- Replace the `pkg-config` system-library target in `Package.swift` with the local headers and static
  library. After this the build no longer needs `brew install fluid-synth`; update the README's
  fresh-machine steps.
- Check: `otool -L build/RetroMIDI.app/Contents/MacOS/RetroMIDI` lists only `/System/...` and
  `/usr/lib/...`.
- Check: `--render 98` output matches the Homebrew build. It doesn't have to be bit-identical, but there
  should be no audible difference. Look at it in a spectrogram if unsure.

### 2. Versions

- Version comes from the tag: `v1.2.0` becomes `CFBundleShortVersionString` `1.2.0`. Keep
  `git rev-list --count HEAD` as `CFBundleVersion`. Local builds without a tag say `0.0.0-dev`.
- Show the version in the About dialog.
- Bundle ID: change `local.retromidi.app` to something stable and public-looking, such as
  `io.github.scpedicini.retromidi`. That resets saved settings and remembered song levels once, so do it
  before the first release, not after.

### 3. First-run experience for Windows 98 mode

- Look for the sound font in `~/Library/Application Support/RetroMIDI/` as well as the current places.
- Accept `gm.dls` as well as `gm.sf2`, if the research check passes (see research notes).
- When it's missing, explain in one sentence what the file is and where to get it (`C:\Windows\System32\drivers\gm.dls`
  on any Windows PC), with a button to locate it. Copy the file into Application Support so moving the
  original doesn't break it.

### 4. Packaging

- `build.sh --release` builds the app, then makes:
  - `RetroMIDI-<version>.dmg`: the app plus an Applications shortcut, made with `hdiutil` (works without
    Xcode).
  - `RetroMIDI-<version>.zip` for the Terminal installer.
  - `SHA256SUMS.txt`.
- Clear extended attributes and sign last, after every change to the bundle.

### 5. Release workflow

- `.github/workflows/release.yml`, triggered by pushing a `v*` tag (plus `workflow_dispatch` for dry
  runs that don't publish).
- Runs on a GitHub-hosted Apple Silicon macOS runner. It installs the Swift version in `.swift-version`,
  runs `./build.sh --release`, and publishes with `gh release create` (preinstalled on runners) using
  `--generate-notes` plus a short install section.
- Follow the knowledge base conventions: actions pinned to full commit SHAs, `timeout-minutes` on the
  job, least-privilege `permissions` (`contents: write` only on this job), no third-party actions beyond
  `actions/checkout`.
- macOS runner minutes are free on public repos. On a private repo they cost 10x Linux minutes.

### 6. README

- Put "Download" first: link to the latest release, the Gatekeeper steps and the one-line install.
- Move "Build on a fresh Mac" lower, as a section for developers.

## Licensing (checked)

- **FluidSynth** is LGPL-2.1-or-later. Bundling it, statically or dynamically, is allowed. LGPL code can
  be combined into a GPL-3 program, and the app is already GPL-3 because of libADLMIDI.
- What we owe: ship the license texts (add a `LICENSES/` folder in the bundle's Resources and show
  credits in the About dialog), and make the full source available. A public repo with pinned versions
  of both libraries covers the source requirement.
- The repo needs a top-level `LICENSE` file (GPL-3). It doesn't have one yet.
- `gm.sf2` and `gm.dls` are never bundled or uploaded.

## Open questions

- **Intel Macs:** the first release targets Apple Silicon only. A universal build means building
  FluidSynth, libADLMIDI and the app for both architectures and joining them with `lipo`. That's a
  moderate extra; add it if someone asks.
- **Release name and first version number:** `v1.0.0` unless you prefer otherwise.

## Done when

- Tagging `v1.0.0` produces a GitHub release with the `.dmg`, `.zip` and checksums, without any manual
  steps.
- On a Mac that has never seen the project (a new macOS user account at minimum, ideally a clean VM),
  downloading the `.dmg` from the release page, following the README's Gatekeeper steps, and dropping a
  MIDI file plays it in Windows 3.1 and 95 modes, and in 98 mode once `gm.dls` or `gm.sf2` is located.
- The Terminal installer works on the same machine.
