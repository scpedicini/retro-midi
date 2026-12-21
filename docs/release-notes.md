## Install

Needs a Mac with Apple Silicon (M1 or later) and macOS 14 Sonoma or later.

1. Download the `.dmg` below, open it, and drag **RetroMIDI** to **Applications**.
2. Open RetroMIDI. The first time, macOS blocks it because the app isn't registered with Apple (that costs $99 a year). To allow it, once: click OK (or Done), go to System Settings > Privacy & Security, scroll down to "RetroMIDI was blocked" and click Open Anyway, then Open.

Or install from Terminal with no warning at all:

```sh
curl -fsSL https://raw.githubusercontent.com/scpedicini/retro-midi/main/install.sh | sh
```

Windows 3.1 and Windows 95 modes work immediately. Windows 98 mode needs Microsoft's `gm.sf2` sound bank, which can't be included. [Download it from Musical Artifacts](https://musical-artifacts.com/artifacts/713); RetroMIDI asks for it when you switch to Windows 98.

`SHA256SUMS.txt` has checksums for both downloads.

For Roland Sound Canvas, press **4** and select your SC-55 v1.21 ROM ZIP or folder.
The app verifies all five files and keeps its own copy.

The source is the tagged commit linked on this release. Its `scripts/fetch-deps.sh` pins
each dependency, including [gearmulator](https://github.com/scp-forks/gearmulator).
Build instructions are in `docs/DEVELOPMENT.md` at that tag.
