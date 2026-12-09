## Install

Needs a Mac with Apple Silicon (M1 or later) and macOS 14 Sonoma or later.

1. Download the `.dmg` below, open it, and drag **RetroMIDI** to **Applications**.
2. Open RetroMIDI. The first time, macOS stops it, because the app isn't registered with Apple (that costs $99 a year). To allow it, once:
   - **macOS 15 or later:** click **Done**, open **System Settings > Privacy & Security**, scroll down to "RetroMIDI was blocked", click **Open Anyway** and confirm.
   - **macOS 14:** Control-click RetroMIDI in Applications, choose **Open**, then click **Open**.

Or install from Terminal with no warning at all:

```sh
curl -fsSL https://raw.githubusercontent.com/scpedicini/retro-midi/main/install.sh | sh
```

Windows 3.1 and Windows 95 modes work immediately. Windows 98 mode needs Microsoft's `GM.SF2` sound bank, which can't be included; RetroMIDI asks for it when you switch to Windows 98. See the README.

`SHA256SUMS.txt` has checksums for both downloads.
