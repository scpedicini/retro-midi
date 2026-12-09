# Deferred: Windows version

**Status:** deferred (decided 2026-12-07). Revisit after the web version ships.

## Recommended approach

Wrap the web version in **Tauri**, a small native shell around the browser engine built into Windows 10
and 11 (WebView2). The web version's UI, WASM engines and audio all run unchanged inside it.

The native shell adds:

- an installer (likely 5-10 MB) and a Start menu entry
- `.mid`, `.midi`, `.rmi` and `.kar` file associations
- native file drop and Export WAV with a real Save dialog
- **finding `C:\Windows\System32\drivers\gm.dls` automatically.** Every Windows PC has it, so Windows 98
  mode would work with no setup there. (FluidSynth 2.5 has a native DLS loader; see research notes.)

The installer would be built on a GitHub-hosted Windows runner by the same tag-triggered release workflow
as the Mac build, and attached to the same GitHub release.

## Rejected: a native Windows port

Swift runs on Windows, but none of the Mac UI or audio code does (AppKit, AVAudioEngine, CoreGraphics). It
would be a third app to maintain. The C engines would port easily; everything around them would not.

## Signing

An unsigned installer shows SmartScreen's "Windows protected your PC" (More info > Run anyway). Microsoft's
Trusted Signing service (about $10 a month) is the cheapest way to remove it. Without it, document the
SmartScreen steps the same way as the Mac Gatekeeper steps.

## Possible extras

- Publish to winget (`winget install RetroMIDI`).
- A portable zip alongside the installer.
