# Development

## Building

Needs macOS 14 or later. Tested on Apple Silicon with Swift 6.2.3 (through swiftly) and CMake 4.4. Apple's own Swift from Xcode or the Command Line Tools may also work, but only swiftly's has been tested.

```sh
./build.sh              # builds build/RetroMIDI.app
./build.sh --install    # and copies it into ~/Applications
./build.sh --release    # and makes dist/RetroMIDI-<version>.dmg, .zip and SHA256SUMS.txt
tests/smoke.sh          # quick checks on the built app
```

`build.sh` checks for the tools it needs, downloads libADLMIDI, FluidSynth and gearmulator at pinned versions into `ThirdParty/`, builds them as static libraries, builds the app, copies the license texts into it and signs it ad hoc. The app links nothing outside macOS, so the same build runs on any Apple Silicon Mac with macOS 14 or later. If you move the folder, delete `.build/`, `build/`, `ThirdParty/libADLMIDI/build/`, `ThirdParty/fluidsynth/build/` and `ThirdParty/gearmulator/build-mac/` and build again.

Quit RetroMIDI before rebuilding, because the build replaces the app it's running from.

The version comes from git: a `vX.Y.Z` tag on the current commit, or `0.0.0` otherwise. `RETROMIDI_VERSION` overrides it. The build number is the commit count.

`tests/smoke.sh` checks that the app links only macOS's own libraries, that its signature verifies, that it draws its window, and that both FM modes and the PC speaker render sound from `tests/fixtures/scale.mid`.

Set `RETROMIDI_SC55_ROMS` to a folder or ZIP containing the v1.21 ROM set to enable the
Sound Canvas smoke checks. The CLI also accepts `--roms`. The app keeps its adopted copy in
`~/Library/Application Support/RetroMIDI/sc55`. All five SHA-256 digests are checked before
the process opens its private ROM directory. A replacement has identical verified contents.
Release CI reads HTTPS sources from `ROLAND_SOURCE`, one per line. A configured list must yield
a complete set. Both workflows run `scripts/check-no-roms.py` against the unpacked product.

## How the sound is made

- Windows 3.1 uses libADLMIDI bank 77 (from `MSADLIB.DRV`), the MS AdLib volume model and MAME OPL2 emulation. YMFM OPL2 is the fallback.
- Windows 95: libADLMIDI bank 58 (The Fat Man's Win9x set), the Win9x volume model, Nuked OPL3 emulation.
- Windows 98: FluidSynth with `gm.sf2` and linear interpolation.
- Roland Sound Canvas runs the SC-55 v1.21 firmware in 88emu. On Mac, a serial producer fills a
  44,100-frame queue. Playback begins after 1,024 frames are ready. Each song or seek gets its own queue. A second device boots in the background.
  On the web, a dedicated worker sends 2,048-frame stereo blocks to the audio worklet. The worklet
  waits for five blocks before starting and permits up to 44 outstanding blocks. A second worker
  boots a spare. Each seek gets a new channel so queued audio from the old position cannot play.
  Rapid restarts reuse the current device after reset and silent pre-roll. Each export boots a private
  device. Default gain is 1.8× after a 5 Hz DC blocker. See [the plan](PLAN-sc55.md) for measurements.

- The IBM PC speaker is `Sources/CSpeakers/pcspeaker.c`, shared by both builds. It reads the mapped
  MIDI file, chooses one timer divisor per 120 Hz tick (the tune, brief interruptions by other parts, pitch-slide drums),
  counts the 8253 in integers, and runs the 5150's driver and cone at 176.4 kHz before filtering
  down to 44.1 kHz. It uses only integer and double arithmetic with no maths library, so the Mac
  and WebAssembly builds match. Default gain 1.0. The circuit and cone parameters live in
  `scripts/pcspeaker-model.py`, which writes `Sources/CSpeakers/pcspeaker_model.h`; after changing
  one, run `python3 -I scripts/pcspeaker-model.py`, rebuild both, and refresh the goldens. See
  [the plan](PLAN-pc-speaker.md) for where each number comes from.

The Mac and web builds share the FM setup in `Sources/CEngines/fm.h`. A single OPL2 in rhythm mode has six melodic voices. Windows 3.1 mode runs four emulated chips for 24 melodic voices, keeping all percussion on the first chip so closed hi-hats cut off open ones and toms retune the same rhythm section. The default MS AdLib allocation reuses released voices for the same instrument. Forcing OffDelay lets old bass notes build up during fast runs in Canyon. A 12 kHz low-pass filter models the card output even when the optional speaker effect is off.

Both builds apply `scripts/adlmidi.patch` to a copy of the pinned source in their build directory. It starts the MAME OPL2 rhythm noise clock. Without it, the Windows 3.1 snare produces a strong 260 Hz tone that doubles in frequency when a closed hi-hat joins it. For bank 77, the patch also corrects 20 instrument pitch offsets, drum mappings, snare and cymbal operators, and the shared rhythm frequencies at startup and after tom hits. The patch hash is part of each library's build cache key.

The Mac smoke test checks both hits in `tests/fixtures/snare.mid` for the unwanted tones. The web tests compare the same fixture with the Mac render. When updating libADLMIDI, check whether upstream has fixed the clock before carrying the patch forward.

## Command line

```sh
RetroMIDI --render 31|95|98|sc|spk [--speakers] [--mapper auto|base|extended|all] [--sf2 gm.sf2] [--roms folder] in.mid out.wav
RetroMIDI --test-sequencer
RetroMIDI --test-sc tests/fixtures --roms folder
RetroMIDI --measure-sc --roms folder in.mid
RetroMIDI --selftest tests/fixtures/scale.mid --sc --seconds 600 --roms folder
RetroMIDI --info in.mid         # channel usage and what Auto would pick
RetroMIDI --level in.mid        # the level measurement, sliced vs. one pass, with timings
RetroMIDI --selftest in.mid     # drives live playback with the output muted
RetroMIDI --snapshot out.png [--menu N[:item] | --about] [--scale N] [--profile 31|95|98|sc|spk] [--mapper MODE] [--speakers] [in.mid]
RetroMIDI --glyph-atlas out.txt # the bitmap font, drawn from Geneva (assets/glyphs.txt came from this)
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

There are no release branches. `main` is where work happens and where Mac releases are tagged from. The `prod` branch deploys the website only (see below).

## Web version

See [PLAN-web.md](PLAN-web.md). Needs Docker Desktop running and pnpm. The engines are the same C
code as the Mac app, compiled to WebAssembly; `scripts/fetch-deps.sh` fetches them for both builds.

```sh
cd web && pnpm install
pnpm exec playwright install    # once: the browsers for the browser tests
pnpm engines                    # compiles the engines to web/engines/dist/
pnpm dev                        # http://localhost:7722, or from another device the https address it prints
pnpm typecheck && pnpm test     # unit tests, including byte-for-byte parity with the Mac app
pnpm test:browser               # Chromium, Firefox and WebKit
```

`pnpm dev` takes HTTP and HTTPS on port 7722: plain `localhost:7722` just works, and another device is
sent to HTTPS, which audio needs off localhost (a self-signed certificate; the browser warns once per
device). Behind it, Vite itself listens on 7725 on this computer only. The browser tests use 7723.

### Web playback and first-visit testing

Opening a bundled album starts fetching its MIDI files. A dedicated worker synthesizes Windows audio in
128-frame calls and sends groups of 2,048 frames to the worklet. Playback starts once two groups arrive.
Twelve groups can be in flight, about 557 ms at 44.1 kHz. The player requests more as it consumes them.
Sound Canvas has its own worker and larger reserve. Pause and the speaker switch act in the worklet.
A seek replaces the message channel so queued audio from the old position cannot play.

Bundled tracks have a separate integrated loudness measurement for each of the five devices. The player
looks up the MIDI digest, hardware, resolved mapper and (for Windows 98) sound font digest in
`web/src/album-levels.json`. Values are LUFS at unity gain, measured at 44.1 kHz in the same
128-frame calls used for playback. After changing songs, presets or synthesizers, run this
from `web/` with the reference bank and verified SC-55 v1.21 ROMs.

```sh
UPDATE_ALBUM_LEVELS=1 RETROMIDI_SF2=/path/to/gm.sf2 RETROMIDI_SC55_ROMS=/path/to/sc55 \
  pnpm test tests/unit/album-levels.test.ts
```

By default the test checks the table without writing. Without the sound bank or ROMs it
still checks that each track has a measurement for the missing device. A refresh without
ROMs keeps existing Sound Canvas measurements and fails if a new track needs one.

Playback and WAV export aim for −16 LUFS with one gain setting per render. A stereo limiter
looks ahead 128 frames and eases back over a 60 ms time constant after a peak. The sample
ceiling before the optional speaker effect is 0.8, or 0.68 for Sound Canvas to allow for higher
intersample peaks. The synth workers apply the gain once, before the worklet or media element.
For files and settings without a matching measurement, Sound Canvas and the PC speaker use
fixed gain. Windows playback keeps the original one-block lookahead and downward adjustments,
and export measures the peak over the whole song.

For on-device counters add `?audioDebug` to the URL. The readout is local and updates once a
second. Stream gaps count times the worklet ran out of PCM since the last load or seek. Output
gaps are browser-reported underrun events since the AudioContext was created, or n/a if
unavailable. Watch for increases during the glitch. Neither counter measures Bluetooth packet
loss. Media element playback instead shows the number of waiting events after startup.

For a device check, open a fresh browser session on the phone, open Lands of Aeroth, and double-tap
Final Showdown.MID. Listen for at least 15 seconds and repeat in the same session. Compare first play
and replay. In the remote console, `retromidi.model.out.underruns` counts times the worklet ran out of
queued audio since starting or seeking. Where supported, compare
`retromidi.model.out.ctx.playbackStats?.toJSON()` before and after for output underruns.
A desktop browser with a phone viewport still uses the desktop's audio hardware and scheduler.

### Firefox on Android

[Mozilla bug 2087144](https://bugzilla.mozilla.org/show_bug.cgi?id=2087144) reports audible output
underruns even for a sine wave on Pixel phones. Firefox on Android therefore uses a plain audio
element for playback and opens no AudioContext. The synth still renders on demand. A service worker
at `/midi-stream.js` serves a single kind of request, `/_midi_stream/<random id>.wav`. Only the
requesting tab can supply its samples. No MIDI or audio goes to the server or into a cache.
The worker registers at the site root so it can serve media to the player at `/`.

The media element buffers ahead. A change to Cheap speakers can take about 1.5 seconds to reach
the output. The player uses the MIDI and synth duration because the streaming WAV header allows
extra room for the release tail. On this route `retromidi.model.out.underruns` counts media
waiting events after playback has started. It cannot see hardware underruns.

Use a trusted HTTPS origin or localhost for the device test. Private browsing and a self-signed
development certificate can disable service workers. Check `retromidi.model.out.audio` for the
media element. If registration fails the app uses Web Audio. To compare with that path, open
`/?audio=worklet` separately. Close Web Audio tabs and restart Firefox before testing the media
path so an already active AudioContext cannot affect output. Listen past one minute, pause,
resume and seek. Check the song plays through its release tail and returns to zero.

### Web sound banks

For Windows 98, **File > Locate GM.SF2** saves a copy in that browser for the current origin.
Changing the protocol, host or port gives you separate storage. To test the automatic download,
use a fresh browser profile and set `GM_SOURCE` in the Git-ignored `web/.env.development.local`.
Use one direct HTTPS URL per line inside a single pair of quotes, in preference order.
The browser must be able to read the file from localhost (CORS), and its SHA-256 must match
`tests/fixtures/golden.json`. The URLs are visible to the browser, so keep credentials out of them.

`pnpm dev` reads that file. An explicit `GM_SOURCE` in the environment takes precedence.
The production build gets its list from the `GM_SOURCE` GitHub Actions secret. Without sources
or a saved copy, Windows 98 prompts for the file. Keep the sound bank out of `web/public`.

For Sound Canvas, set `ROLAND_SOURCE` the same way, using direct HTTPS URLs to ZIPs.
The web build embeds the list. Every source must allow cross-origin requests and its host and
redirects must be allowed by the site's `connect-src` policy. The deploy tests a configured list
and requires at least one working source. The browser verifies all five hashes against
`Sources/RetroMIDI/SoundCanvasROMs.swift` before caching the files in IndexedDB.
If the download fails, **File > Locate Sound Canvas ROMs…** accepts a ZIP or all five files.
Keep ROMs outside the site and source tree.

Set `RETROMIDI_SC55_ROMS` to an absolute path to a ZIP for the full browser and unit tests.
The unit tests also accept a directory. To refresh `tests/fixtures/golden-sc55.json`, build the
Mac app and run `python3 tests/make-sc55-golden.py` from the repository root. It renders the
fixtures with the speaker effect both off and on and stores hashes of the PCM.

The parity tests compare against `tests/fixtures/golden.json`, the SHA-256s of the Mac app's
renders of `tests/fixtures/*.mid`. After a change that's meant to change the sound, run
`tests/make-golden.sh [gm.sf2]` and commit the new file (without a sound font it keeps the Windows 98
entries already there). With `RETROMIDI_SF2=/path/to/gm.sf2` the
tests also check Windows 98. To compare a real song with a Mac render, use
`node engines/parity.mjs 31 in.mid mac.wav [gm.sf2]` with `RetroMIDI --render 31 --mapper all in.mid mac.wav`.

The web pixel tests compare all five modes against the Mac captures in
`tests/fixtures/snapshots/`. After changing the window, run `tests/make-snapshots.sh` and commit
the updated PNGs. The browser tests cover the extra web File menu items separately.
Text is drawn from `assets/glyphs.txt` on both platforms; edit it (or regenerate it
with `--glyph-atlas`, which draws from Geneva) to change a character.

`PW_BASE_URL=http://localhost:PORT pnpm test:browser` runs the browser tests (all but the pixel tests,
which need the dev server) against a build served some other way, such as `web/dist` behind the
production Caddy block. Use localhost or HTTPS: browsers only allow audio worklets on a secure origin.

### Checking Sound Canvas on Linux locally

With Docker running, the web engines built and `RETROMIDI_SC55_ROMS` set to the absolute
path of the ZIP, run these from the repository root. Choose either the full Sound Canvas suite
or a single browser.

```sh
scripts/test-canvas-linux.sh
scripts/test-canvas-linux.sh --project firefox
```

The first build downloads the Ubuntu 24.04 Playwright image and dependencies. The tests run
offline with the ZIP mounted read-only and PulseAudio providing a virtual output. Firefox
without an audio output can load a MIDI file and export a correct WAV while the Web Audio
clock stays at zero. If the playback assertion fails, check the context state and clock
alongside the song position. A running clock with a stuck song warrants a separate investigation.

### Adding albums to the web desktop

Drag a folder of MIDI files into `web/samples/`. Each folder with songs gets a desktop icon
named after the folder. Keep the songs directly inside it, one level below `web/samples/`.
For example, `web/samples/Night Drive/01 Intro.mid` and `web/samples/Night Drive/02 City Lights.mid`
appear together in **Night Drive**. Remove the whole `Sample MIDIs` folder to retire the examples.
The files go into the web build and become public when deployed. Dropping a file onto the running
player only plays it locally.

The player accepts .mid, .midi, .rmi, .kar and .smf files. It sorts filenames in natural order
(2 before 10). For a different order, folder title or per-song hardware settings, add an optional
`samples.json` next to the songs. See [the example](../web/samples/Sample%20MIDIs/samples.json)
and [the supported settings](../web/src/samples.ts). Listed filenames must match exactly.
Unlisted tracks follow the listed ones and use the player's current settings.

Each song has a link that opens and plays it: the filename without its extension, in lowercase, with
dashes for everything but letters and digits. `Dunes and Saloons.MID` is `/dunes-and-saloons`. Add
`"alias": "discombobulation"` to a song in `samples.json` to give it a second link at
`/discombobulation`. Links must stay unique across albums (a unit test checks).
The site's Caddy block serves the page at these addresses. If the browser blocks sound until a
click, the player says so and starts on the first one.

A text file next to the songs (.nfo, .txt or .diz) appears after them and opens in Notepad when
double-clicked. Save it as UTF-8 and keep to the characters of IBM code page 437 (letters, the
shade and block characters, line drawing), at most 80 columns wide: Notepad draws it in an 8x16
DOS font (`web/src/ui/unscii-16.hex`) and shows "?" for anything else. The unit tests check every
bundled text file for both. The file goes into the page's script, so keep it small.

Every window is drawn at the player's scale, so a phone has room for about 40 columns, not 80.
To keep a text file readable there, add a narrower layout of it with a number before the
extension: `RELEASE.36.NFO` beside `RELEASE.NFO`. It gets no icon of its own. Notepad shows the
widest layout that fits its window without scrolling sideways, centred, and swaps when the window
changes (a phone turned sideways, Maximize). Keep a narrow layout to 36 columns, which fits a
320-pixel-wide phone; 76 columns fit an iPhone held sideways.

The caption uses the sequence name in the first MIDI track, falling back to the filename.
For credits, add text events such as `Composer: Shaun Pedicini`, `Author: ...` or `Artist: ...`
at the start of that track. **File → File Info** shows those credits and any copyright notice.

### Deploying the website

The site is https://retromidi.specr.net, served as static files by Caddy on our VPS. Its Caddy block
(cache headers and security policy) is in the private `caddy-specular-realms` repo.

Run browser tests locally from `web/` before deploying with `pnpm test:browser`. Set
`RETROMIDI_SC55_ROMS` and `RETROMIDI_SF2` for full coverage. GitHub Actions skips Playwright
to keep browser installation and testing off the paid runner.

To deploy what's on `main`:

```sh
git push origin main:prod
```

`.github/workflows/deploy-web.yml` then compiles the engines, runs the type check and unit tests
(including PCM comparisons), builds `web/dist` and checks that every file the page and scripts
refer to is there. It copies the build to the server as a new release, along with the previous release's
scripts (for pages opened just before the switch), and switches the site to it in one step, keeping
the release before it. It deploys only if the commit is still the tip of `prod`, so re-running an old
run can't undo a newer deploy, and only into a folder marked as RetroMIDI's. Last, it checks that the
live site serves this release, every script and the engines (as `application/wasm`), with the right
cache headers; if not, the run fails.
The server's address, user, key, host key and folder are repo secrets (`SSH_HOST`, `SSH_USERNAME`,
`SSH_KEY`, `SSH_KNOWN_HOSTS`, `DEPLOY_BASE`), never in this repo.

To roll back, push an older commit that has the web version and this workflow:
`git push --force origin <commit>:prod`. (A commit from before the workflow existed starts no deploy.)

## Deferred from review

- Seeking to the last fraction of a second of a song with tempo changes can jump back to 0:00 in the
  FM modes. The seek limit is found by probing libADLMIDI, and its repeated seeks keep the last tempo
  they met, so the limit can land a little past what a fresh seek handles.

- If dropping channels joins two event gaps into one longer than 268 million ticks, the rewritten file is invalid. No real file has a gap that size.

- Re-running an old deploy run (Actions > Re-run) while a newer push's run is waiting replaces the
  waiting run (GitHub keeps one pending run per concurrency group). The old run then refuses to
  deploy because its commit isn't `prod`'s tip, so nothing deploys; push again or re-run the newest run.
  Don't re-run old deploy runs.

- A release carries the previous release's scripts, not the next one's. Pointing `current` back at an
  older release by hand can break a page loaded just before; roll back by pushing to `prod` instead.

- On a browser window under about 280 pixels tall, the About box and the Windows 98 prompt are taller
  than the window even at 1x, so their buttons are cut off (Escape still closes them).
