# Plan: Roland Sound Canvas (SC-55) mode

18 December 2026 · branch `sc55`

A fourth hardware choice, **Roland Sound Canvas**, played by an emulation of a real SC-55 (firmware 1.21) running
Roland's original ROMs. The web version depends on passing the browser performance tests.

**Status:** Mac implementation complete. The [web spike](#w0-results--18-december-2026) failed the delivery gate. The [review summaries](#changes-from-review-1) record the findings and design changes.
Implementation approved. The deterministic Mac build booted in 0.61 s and rendered at 6.9× real time.
The one-second fallback pre-roll took 152–166 ms with an opening-rest peak below 0.00044.
Under heavy concurrent load the fallback took up to 458 ms. ROM replacement uses a validated, immutable snapshot per
process because every accepted installation has identical contents.

The final signed app completed 600 seconds of muted Core Audio playback with zero underruns and
zero late callbacks. First audio after boot took 19 ms, restart took 104 ms, and both concurrent
WAV exports matched the isolated export. The longest callback interval was 11.87 ms and the
longest render including lock acquisition took 52 µs.

The fixed gain is **1.5×**. The ten bundled songs, five fixtures and a 16-channel loud brass stress
case had zero clipped samples, both directly and through the speaker filter. Highest peaks were
0.778 direct and 0.525 through speakers. The scale at unity measured 0.0269 RMS versus 0.0559
in Windows 95 over its first two seconds. The 1.5× setting brings them closer while retaining headroom.

## What the user decided

- **One SC-55 sound only:** the SC-55 v1.21 ROM set. No mkII, no version picker.
- **The GUI and the graphic just say "Roland Sound Canvas".** Keep it simple.
- **Getting the ROMs works like GM.SF2:** on the Mac the user locates the file once and RetroMIDI keeps its own copy;
  on the web the page fetches them from a URL set at build time from a GitHub secret (`ROLAND_SOURCE`, like
  `GM_SOURCE`), and otherwise asks the visitor. The ROMs are never in the repo, the app or the site.
- **A dropped-in file must start playing straight away.** No loudness pre-pass for this mode, and no wait for
  anything per song. Whatever would make the listener wait 10-30 seconds is out.
- **GPL:** the emulator code is GPL (gearmulator GPL-3, Nuked-SC55 GPL-2-or-later), compatible with RetroMIDI's
  GPL-3. Its licence texts and notices ship with both builds, the source stays available (the build fetches
  gearmulator from the user's own fork at a pinned commit), and the About box and README credit 88emu and Nuked-SC55.

## What we know already

- **The emulator:** 88emu from gearmulator, through its C interface `source/ronaldo/88emu/88lib/c_interface.h`. It runs
  the SC-55's firmware on an emulated H8/532 with the GP sound chip derived from Nuked-SC55. The interface: a
  process-wide ROM search path, contexts (one per device; a context is not thread-safe), `emu88_open_synth` (boots),
  `emu88_play_msg` / `emu88_play_sysex`, `emu88_render_float` (interleaved stereo at a rate we set; resampled from the
  device's 64 kHz). Its header names "a WebAssembly bundle" as an intended host.
- **How MIDI reaches the device** (review 1, from the source): messages go into a queue that is sent at MIDI speed,
  3,125 bytes per second, in order; after a reset the device pauses sending for 50 ms. So 16 All Sound Off messages
  and a GS Reset take about 69 ms of emulated time before the next message gets through, and a chase of a few hundred
  bytes takes a few hundred ms. The header's "delivered with the next frame rendered" means "queued".
- **What a render does** (review 1): every non-empty `emu88_render_float` publishes a display snapshot (allocates a
  `vector<string>` of the LCD's text), and the resampler is built lazily on the first render. So it must not run on
  the Core Audio thread.
- **A GS Reset does not clean a device:** review 1 played `scale.mid` to 1.85 s, sent All Sound Off and a GS Reset,
  rendered and threw away 100 ms, then played `snare.mid`'s opening 250 ms rest: the old song's effects were still
  there (−52 dBFS RMS, peaks near −38 dBFS after a DC blocker), three times out of three. A freshly booted device is
  silent there.
- **A GS Reset is needed for a correct backward seek:** `tests/fixtures/default-program.mid` plays its first note on
  the default instrument before setting program 40. Seeking back to 0 with All Sound Off and a chase only, the first
  note kept program 40 (−34.70 instead of −37.94 dBFS RMS); with a GS Reset first it was right.
- **The ROMs:** `Roland SC-55 v1.21 ROMs.zip`, five files, 3.4 MB. Every file matches 88emu's registry of known dumps
  (`88lib/rom/romSignatures.h`, by MD5):

  | File in the zip | 88emu name | What it is | SHA-256 |
  |---|---|---|---|
  | `sc55_rom1.bin` (32 KB) | `sc55mk1_internal.bin` | H8/532 mask ROM, 1.20/1.21, R15199778 | `7e1bacd1…6c6544` |
  | `sc55_rom2.bin` (256 KB) | `sc55mk1_program.bin` | firmware 1.21, R15209363 | `effc6132…913af1` |
  | `sc55_waverom1.bin` (1 MB) | `sc55mk1_wave0.bin` | wave ROM A, R15209276 | `5655509a…4d2007` |
  | `sc55_waverom2.bin` (1 MB) | `sc55mk1_wave1.bin` | wave ROM B, R15209277 | `c655b159…1006b1` |
  | `sc55_waverom3.bin` (1 MB) | `sc55mk1_wave2.bin` | wave ROM C, R15209281 | `334b2d16…7cc2` |

  The full hashes are in `SoundCanvasROMs.swift`. The zip at `ROLAND_SOURCE` is byte-identical (SHA-256
  `9252f209acf8d2ab…`), sends `Access-Control-Allow-Origin: *` (CORS added for `.zip` on the Bunny pull zone), and the
  live site's `connect-src` already allows `https://gen-store.b-cdn.net` (checked 18 December 2026).
- **Speed:** sfumato (`docs/research/score-workstation/audio-engine-phase0.md` §7, gearmulator's Release build:
  `-Ofast -flto`) measured about 8% of one core live, 5.8-15.5× real time offline, boot 0.66-0.79 s. A spike here
  measured 15.2× and a 0.32 s boot, but it too turned out to be built with `-Ofast -flto` (gearmulator's CMake turns an
  empty build type into Release). Phase 1 measured the deterministic build at 6.9× under load, above the 5× target.
- **Where RetroMIDI stands:** `SynthEngine` (`Engines.swift`) is the engine protocol: `render`, `seek`, `position`,
  `duration`; `render` returning 0 means the song is over. A new engine is built for every song, hardware switch,
  mapper change and stop (`PlayerModel.rebuild`) and renders inside the Core Audio callback under `AudioOut`'s lock.
  Each song plays at one gain from `SongLevel`'s pre-pass; the level scan and exports build their own engines on other
  threads, several at once. None of the test fixtures or web samples contains SysEx or RPNs.

## Design (Mac)

### Build

- `scripts/fetch-deps.sh` pins gearmulator (`https://github.com/scp-forks/gearmulator`, commit
  `d427eb3c06254af07737a1cbba23666eb9bac036`, = upstream main of 3 December 2026) into `ThirdParty/gearmulator`, with
  the seven submodules its CMake project needs to configure with only 88emu on.
- `build.sh` builds the `88emu_bundle` target (`lib88emu.a`, about 15 MB; links with only `libc++`) once per pinned
  commit, submodule commits and options. **Not Release:** an explicit non-Release build type with our own flags
  (`-O3 -DNDEBUG -ffp-contract=off`), because gearmulator's Release appends `-Ofast -flto` and an empty type is turned
  into Release. `build.sh` checks the generated compiler flags and fails if `-Ofast`, `-ffast-math` or `-flto`
  appear. `CHIPS_FORCE_NO_JIT=ON`: the bundle includes the other boards' chips, and the SC-55 needs no JIT.
- If the deterministic build is too slow (below 5× real time on this Mac), the fallback is `-O3` plus the safe parts
  of fast math that don't change results (none, probably) or giving up exact Mac/web parity; decided on the numbers.
- `Sources/CEngines` includes the C interface header; `Package.swift` links `lib88emu.a`.
- The release workflow builds it too, and records how much time it adds on the `macos-15` runner (45-minute limit).
- **Licences:** an audit of every component compiled into `lib88emu.a` (not just the SC-55's): gearmulator and
  dsp56300 (GPL-3), Nuked-SC55's GP chip (GPL-2-or-later), the MAME resampler (BSD-3), libresample (LGPL-2.1 or BSD),
  asmjit (zlib), and the notices in the other chips (`mt32reverb` LGPL, `la32` GPL, and whatever else the audit finds).
  Their texts and notices go into the app's `Licenses` folder and the web build's equivalent; the About box and README
  credit "88emu (gearmulator) by The Usual Suspects, with Nuked-SC55 by nukeykt".

### The ROMs

- `SoundCanvasROMs` next to `SoundFontLocator`. **File > Locate Sound Canvas ROMs...** takes the zip, a folder, or
  the five files, recognised by SHA-256, never by name. A zip is unpacked with `/usr/bin/ditto -x -k` into a temporary
  folder. The five files are copied into `~/Library/Application Support/RetroMIDI/sc55/` under 88emu's names through a
  staging folder swapped into place.
- **The ROM path is set once,** to that folder only (`emu88_set_rom_path`), before any context opens. It is
  process-wide. `--roms <folder>` checks the folder's files against the five hashes and stages exactly the five that
  passed into a temporary folder under 88emu's names, which becomes the ROM path: 88emu's scanner prefers canonical
  file names over contents, so pointing it at a whole ROM collection could pick a different dump.
- **Replacing the ROMs** (a second Locate) closes an admission gate first, so no new context can open: not an export
  already dispatched, not a spare boot. Then, off the main thread, it stops the Sound Canvas, closes the live and spare
  contexts, waits for exports and boots already running, swaps the folder, rescans, reopens the gate and boots again.
- Choosing the Sound Canvas without ROMs says so, like Windows 98 without GM.SF2: "Roland Sound Canvas needs its
  ROMs: use File > Locate Sound Canvas ROMs...".

### The Sound Canvas service: one owner, rendering ahead

All live use of the emulator goes through one long-lived object, `SoundCanvasService`, and its own thread (the
"Sound Canvas thread"). The audio callback never calls the emulator.

- **Devices.** The service owns the **live** device and a **spare**: a booted, untouched device, kept ready. A spare
  boots on a separate background thread, outside `Profile`'s setup lock, and is handed to the Sound Canvas thread once
  idle (88emu allows an idle context to move between threads; phase 1 confirms two contexts can run at once on
  different threads, and measures the memory of two: the board keeps its three wave ROMs and copies them into the
  chip, so about 12 MiB of wave data for live and spare before any export).
- **Sessions.** Whatever plays (a song from a position) is a session with a generation number. The service renders the
  session ahead into a bounded queue of PCM blocks tagged with that generation: up to 44,100 frames
  (one second of stereo audio, about 345 KiB). Playback starts with 1,024 frames ready. The 2,048- and
  8,192-frame queues both ran dry under load. A latency-critical activity lasts from Play until Pause
  or renderer replacement. When
  a session's song ends, the service puts an end marker after its last block.
- **Requests are merged.** The service acts only on the newest request; a request superseded before it started (a
  held arrow key, a quick switch back) is dropped without using a device.
- **Clean starts.** A session starts on the **spare** when one is ready: booted with the firmware's factory
  initialisation, it is in its default state with silent effects and needs no reset. The old live device is closed and
  a new spare starts booting in the background. Without a spare (a second restart within a boot's time), the
  **fallback** starts the session on the live device: All Sound Off and a GS Reset, then render and throw away until the
  device has sent everything queued (the old song's MIDI still inside 88emu, the reset and the chase: the bytes sent at
  3,125 per second, plus 50 ms after each reset, plus a margin) and the effects have decayed below a measured level.
  The fallback has a budget: phase 1 measures it with review 1's `scale.mid` → `snare.mid` test and with a third
  restart before the spare is replaced; its time from command to audio must stay under 250 ms (the spare path: under
  50 ms). 88emu's own way of dropping queued MIDI (its transport discontinuity) is not in the C interface; if the
  fallback cannot meet its budget without it, a small addition to the fork's C interface is the next step.
- **`SoundCanvasEngine`** is what `PlayerModel` gets for the Sound Canvas, a thin `SynthEngine`. Building one does not
  start anything: it records the song and the start position (`makeRenderer`'s immediate `seek` only moves that
  position). `SynthEngine` gains a `setPlaying(_:)` call, a no-op for the other engines, which `AudioOut` makes under
  its lock **whenever the renderer's playing state changes**: in `swap` (the renderer, its generation and whether it
  plays, published in one step) and in `setPlaying` (Play after Stop, after the end of a song, after a paused hardware
  switch, after Pause). The engine asks the service for a session the first time it is set playing, and again after a
  seek that came while it wasn't. A stopped or paused renderer at a position needs no audio until Play, so a stop, or
  the end of a song, which rebuild at 0, do not use the spare.
- **Pause and Play** keep the session: on Pause the callback stops consuming, the service stops once the queue is full,
  and Play resumes the same generation where it stopped.
- **Rendering in the callback:** `render` copies PCM blocks of its own generation (an older generation's blocks are
  dropped, a newer one's are never taken: the engine being replaced keeps getting its own until the swap). On an
  underrun it outputs silence and still returns the frames asked for. It returns 0 only when it reaches its session's
  end marker, so `takeFinished` fires when the callback has played the last block, not when the service finished
  rendering.
- **Position and seek:** `position` is the session's start plus the song frames the callback has consumed (pre-roll and
  underrun silence don't count; nothing is consumed while paused). `seek`, called under the audio lock, records the new
  target, which `position` shows at once (repeated seeks add up, as with a held arrow key), and drops the current
  session's blocks. While playing it also posts a request for a session at the target; while paused or stopped it
  posts nothing, and the session starts at the latest target on Play.
- **Obsolete work stops early:** the service renders a drain, a chase or a pre-roll in bounded chunks (a few ms each)
  and checks between chunks for a newer request, so the last of several quick seeks doesn't wait for the chase of one
  that is already out of date. The time from the **last** key press to audio is what the budgets measure.

### The sequencer

The other engines carry their own MIDI player; this one sequences the song itself, on the Sound Canvas thread.

- **Events:** from `MIDIFile`'s parsed tracks through `MapperMode.route` (no serialising and reparsing of the mapped
  SMF), merged in a deterministic order: by tick, then track, then position in the track. Frame times come from one
  walk of the tempo map (also handling SMPTE timing). The End-of-Track time is kept: it is where the song ends.
  Format-2 files are refused, as in Windows 98 mode.
- **SysEx:** `MIDIFile.Event.bytes` keeps the SMF's length field after `F0`/`F7`. The sequencer turns events into wire
  format: an `F0` event starts a SysEx (`F0 <data>`), an `F7` event either continues a SysEx split across events (the
  pieces are assembled into one complete `F0 … F7` for `emu88_play_sysex`) or, when no SysEx is open, is an escape whose
  raw bytes go to `emu88_parse_stream` as they are (which can be short messages as well as a SysEx). Meta events are
  skipped.
- **Rendering:** render up to the next event's frame, queue the event, carry on.
- **Chase (start mid-song):** the session's device is in its default state (a spare, or after the GS Reset). The chase
  replays the song's **state messages before the target, in their original order**, dropping only a message that a
  later one before the target overwrites in the same setting. Order is kept across SysEx and channel messages because
  they can set the same thing: a GS SysEx that sets a part's volume to 60 followed by CC7 100 must leave 100. Nothing
  is dropped for being equal to a default. In detail:
  - the replay starts at the last reset in the file before the target (GS Reset, GM System On), and that reset is sent
    first;
  - CC121 (Reset All Controllers) is replayed where it was and makes nothing earlier redundant: on the SC-55 it
    leaves volume and pan alone (review 3 measured a part about 12 dB too loud when an earlier CC7 was dropped for a
    CC121), and since the replay keeps order, keeping the earlier settings is always right;
  - a setting is a channel's controller, its program with the bank selected for it, a bank select still waiting for its program change (sent
    after), pitch bend, channel pressure, an RPN or NRPN *parameter value* (sent as select, data entry, then the next
    message), and a SysEx (the whole message; SysEx are kept unless an identical one follows);
  - at the end, each channel's active RPN/NRPN selection at the target is restored, so a Data Entry at or just after
    the target reaches the parameter selected before it;
  - events on the target's frame are played by normal playback, once; the chase covers what came before;
  - the chase is rendered silently until it has drained (its bytes at 3,125 per second, plus 50 ms after the reset,
    plus a margin) and settled, then the song plays from the target.
- **Held notes across the target are not retriggered:** a note that started before the target sounds from its next
  attack, as on the other three modes (FluidSynth's and libADLMIDI's seeks do the same).
- **End of song:** at the End-of-Track frame (not the last note: a held note or a written ending rest is kept), send
  sustain off and All Notes Off on every channel. Once they have gone through, render until the output (after the DC
  blocker) stays under −80 dB in every 10 ms stereo window for 0.5 s, at most 4 s, then put the end marker. Fixed
  windows, independent of block sizes, and reset for each session: renders with 128- and 4096-frame blocks must end
  on the same frame. Tested with a late End-of-Track and a last buffer only partly filled.
- **DC blocker:** a one-pole high-pass at about 5 Hz, in C next to the speakers filter (`Sources/CSpeakers`, compiled
  with `-ffp-contract=off`, shared with the web). Its state is primed with the device's settled offset (0.015625) when
  a device is prepared, so it does not make a transient of its own.
- **Rate:** `emu88_set_stereo_output_samplerate(44100)`; phase 1 checks that rendered frame counts and note timing
  match (the getter just returns what was set).

### Boot and readiness

A state of its own, independent of any song: **no ROMs → booting → ready**, or **failed**, with a ROM generation.

- Booting starts at launch when the Sound Canvas is the saved choice, when it is chosen (with or without a song
  loaded), and after ROMs are located.
- Choosing it while it boots: a song that is playing keeps playing on the previous hardware until the Sound Canvas is
  ready; a new song waits silently. The status line says "Starting the Sound Canvas...". When it is ready, the service
  checks that the Sound Canvas is still chosen (and the ROMs unchanged) and starts at the **latest** position, playing
  or paused as the listener left it.
- If it fails during a switch, the previous hardware keeps playing and the selection goes back to it, with the error
  shown. Opening another file, pausing, stopping and switching away during the boot are all tested.

### Level: one fixed gain, no pre-pass

- **A profile policy:** `Profile.level` is `.measured` (the three Windows modes, as now) or `.fixed(gain)` (the Sound
  Canvas). It is checked everywhere a level is measured today: `rebuild`'s wait (`Player.swift:233-246`), the
  background measurement of the other hardware (`Player.swift:289-293`), export (`Player.swift:441-447`), the CLI's
  `--render` and `--level` (`main.swift:152-156, 244-252`), and on the web `model.ts`'s level and FM seek-limit probes
  and `export.ts`. With `.fixed` there is no `LevelScanner` job, no "Checking the song's level...", no "Volume
  lowered" notice, and `SongLevel.measurePeak` is never called.
- **Choosing the gain:** the GP chip saturates at 20 bits, but its nominal full scale is 2^18, so the output can reach
  about twice full scale: nothing guarantees a bound. So: render the sample songs, the test fixtures and a loud GS
  arrangement on the Sound Canvas, measure peaks after the DC blocker and before `Renderer`'s clamp (with and without
  the speakers), count the samples that would clip at each candidate gain, compare loudness with the other modes,
  propose a value, and the user decides by ear. `Renderer`'s clamp to ±1 stays as the last guard.

### Exports and the command line

- **Export WAV** on the Sound Canvas uses a **private** context, never the live device: `Profile.makeEngine` gets an
  explicit live/offline flag, and the offline Sound Canvas engine boots its own device and runs the same sequencer
  synchronously. About a boot plus 12-31 s for a 3-minute song at sfumato's speeds (to be re-measured). The status
  line says it is exporting. Two exports at once, while the Sound Canvas plays, must produce the same samples as each
  export alone.
- `--render sc` (offline, fixed gain, no peak measurement), `--snapshot --profile sc`, `--info` (Auto picks the full
  arrangement as for Windows 95/98: `.all`, or `.extended` for dual-authored files), `--level` skips the Sound Canvas,
  and `--roms <folder>`, like `--sf2`.

### GUI

- A fourth radio button and **Synth** menu item, key **4**. Its labels say "Roland Sound Canvas": the radio label, the
  hardware line in the graphic and the short name (export file names: "... (Roland Sound Canvas).wav"). The voice line
  says "Original Roland ROMs (emulated)". Can be changed after the snapshot review.
- The group box grows by one row. The window is shared with the web's pixel tests, so this happens in the phase that
  does both (see Phases). Until then the radio buttons and menu list the three Windows modes explicitly, and the Sound
  Canvas is reachable from the command line and key 4 only.

### Tests

- **Always, without ROMs:** sequencer tests on the bytes it would send (CLI `--test-sequencer`): SysEx in wire format
  (split SysEx, and escaped `F7` events carrying a SysEx and carrying short messages), the merge order, tempo-map
  timing, and the chase's output for constructed songs: programs, banks pending and used, RPN/NRPN values, CC121, a
  reset in the file, a GS part-volume SysEx followed by CC7, CC7 then CC121 before the target, a Data Entry on the
  target's frame, and events at the target played once. With ROMs, the CC7 → CC121 → seek → note case is also
  checked by level. A new GS fixture with SysEx, RPNs and NRPNs goes into its own folder, `tests/fixtures/gs/`: the
  web parity test expects golden renders for every `.mid` directly in `tests/fixtures/`.
- **With ROMs** (`RETROMIDI_SC55_ROMS`, or the installed copy), in `tests/smoke.sh` and `--selftest`:
  - review 1's five demonstrations (phase 1's acceptance, below);
  - `--render sc` makes sound, twice identically, and leaves no DC offset;
  - live: the active session's generation, the time from the command to the first audible SC-55 PCM (after the DC
    blocker; measured on a fixture whose first note is at time 0, or with the note's scheduled time subtracted:
    `snare.mid`'s opening 250 ms rest is for the bleed test only), callback intervals, render time including the lock, and underruns, over a ten-minute run and through
    rapid switching, seeking, stopping and new songs;
  - failures exit non-zero (today's `--selftest` prints them and exits 0).
- **Without ROMs the ROM tests say they were skipped** (locally). The release workflow downloads the zip from
  `ROLAND_SOURCE` (already a repo secret), checks the five files, and runs them; with the secret set, failing to get or
  check the ROMs fails the release, before any test could report a skip.
- **Source for the GPL:** the release notes and README say where the exact sources of a release are: the tagged commit,
  whose `scripts/fetch-deps.sh` pins every dependency (gearmulator from the user's fork), and `docs/DEVELOPMENT.md`'s
  build instructions.
- **No ROM ships:** the release workflow checks the app bundle, and the deploy workflow the site, for any file with
  one of the five hashes, any `.zip`, and any file named like a ROM.

## Design (web)

The web version runs the same C code compiled to WebAssembly, and its unit tests require byte-for-byte parity with
the Mac app's renders. Whether the Sound Canvas is fast enough in a browser has not been measured, so the web half
starts with a spike and a go/no-go, **before** the shared window changes.

### W0: feasibility spike

- Compile 88lib with Emscripten (the pinned `emsdk` image, the same non-Release flags, no threads, `CHIPS_FORCE_NO_JIT`)
  into its **own** module, `sc55.{mjs,wasm}`, loaded only when the Sound Canvas is chosen.
- **Live emulation runs in dedicated Workers, one device each.** A boot blocks its thread (`emu88_open_synth` runs
  the firmware's start-up), so one Worker cannot boot a spare while it renders: its 46 ms of queued audio would run
  out. So there are two Workers, each with its own WASM instance and its own copy of the ROM files: one renders the live
  session ahead, the other boots the spare; a new session switches which one produces audio. Blocks are posted to the
  audio worklet over a MessagePort (no SharedArrayBuffer, so no cross-origin isolation headers), paced by credits from
  the worklet, so a paused or suspended worklet also bounds what is in flight. The worklet's protocol
  (`audio/protocol.ts`) gains PCM blocks with generations, credits, stale blocks dropped, pause, seek, underrun as
  silence, and the end marker. Booting in the worklet is out: it would stall whatever is playing. Exports keep using the
  existing pool workers with a private context; the live Workers never share their lifecycle (pool workers can be
  terminated on cancel).
- **Measure** in Chrome, Safari and the installed Firefox (`docs/PLAN-web.md`), on this Mac: real-time factor,
  boot time, WASM size, memory (two live Workers plus an export), and **sustained** delivery to the worklet
  (underruns) while the level scan and an export run at the same time, including a spare's boot during playback and a
  second seek during that boot; and whether renders match the Mac's byte for byte.
- **Gate:** at least 3× real time in the Worker in all three browsers, a boot under 3 s, and no underruns in a
  ten-minute run under that load. Otherwise the web keeps three modes, and the plan records why.

### W0 results — 18 December 2026

**No-go for the web.** Keep the browser's three Windows modes. The four-block buffer ran dry
in Safari and Firefox. W1 and W2 are conditional on passing this test and are deferred.

The spike linked the 88lib static archives with Emscripten 4.0.23, native WASM exceptions,
no threads or JIT, the Mac floating-point flags and memory growth. The module was 1,527,497 bytes.
One worker used a 17,039,360-byte WASM heap (about 49 MiB for three, excluding browser overhead).
A loop of 900 blocks of 512 frames with eight channels of note traffic gave these results.

| Browser | Boot | Render speed |
|---|---:|---:|
| Chrome | 652 ms | 6.37× |
| Installed Firefox | 915 ms | 4.85× |
| Playwright WebKit | 511 ms | 7.97× |

The separate delivery test used a muted 44.1 kHz AudioWorklet. Four credits bounded the queue,
with 512-frame buffers transferred over a MessagePort. During playback a second worker booted
and took over, followed by a second port change 100 ms later while its replacement booted.
Two more workers rendered in parallel to simulate offline jobs. Safari 26.6.1 first starved
at 2.76 s and Firefox at 28.26 s. With a Windows 95 render scanning the peak of Final Showdown
and a separate full-speed SC-55 render, Safari starved at 31.11 s and Firefox at 0.23 s.
These are first failures under load, not isolated throughput measurements. The test stopped
on starvation. Chrome ran for 600 seconds without a gap. Browser PCM parity and full export integration remain unverified.

### W1: the ROMs on the web

- `ROLAND_SOURCE` (one URL per line, best first): `vite.config.ts` writes the list into the page; `pnpm dev` reads
  `.env.development.local`; the deploy passes the secret.
- The page fetches a source, unpacks the zip (zip parsing plus `DecompressionStream('deflate-raw')`), and accepts the
  source only if all five files are there with the right SHA-256s; otherwise it moves to the next source. The files are
  kept in IndexedDB, like the sound font. Progress and fallback reuse `FontDownload`'s logic.
- **File > Locate Sound Canvas ROMs...** on the web takes the zip or the five files.
- The deploy gains a "Check Sound Canvas ROM sources" step like the GM.SF2 one (CORS, `connect-src`, the five hashes),
  which also gives the unit tests the ROMs.

### W2: the engine and parity

- A TypeScript port of the sequencer and `SoundCanvasEngine` against the Worker; `Profile` gains the Sound Canvas (the
  persisted profile is clamped to 0-2 today in `model.ts`, and `core/engines.ts` sends every non-Windows-98 profile to
  libADLMIDI: both change); the same fixed gain.
- **Export in the browser:** an export can land on any pool worker, and today the only file a pool worker is given is
  GM.SF2. A Sound Canvas export request carries the checked ROM set (3.4 MB, transferred), and the worker loads the
  `sc55` module and installs the ROMs into its own file system before opening its private context. Tested with a
  browser export right after ROM import, on a fresh pool worker.
- **Parity:** the Sound Canvas's golden renders go in their own file (`tests/fixtures/golden-sc55.json`), so the
  existing three-profile parity tests and `make-golden.sh` are untouched. If byte-for-byte parity cannot be had (the
  emulator's resampler computes its filter with runtime `sin`/`cos`), the comparison falls back to a tolerance, which
  needs reference PCM, not hashes; the existing engines keep exact comparisons.
- Browser tests: choosing it without ROMs asks for them; with them, it plays, switches mid-song and seeks. The deploy
  runs only the unit tests today, so these browser tests are a required run (locally and in a CI job) before the
  fourth option is offered on the site.

## Phases

Each phase ends with a review and a commit on `sc55`. After two follow-ups, further reviews focus on real bugs.

1. **Build, sequencer and offline rendering.** The deterministic build (flags checked) and its speed; the licence
   audit; `SoundCanvasROMs` and `--roms`; the sequencer (SysEx, merge, chase, tail) with its byte tests and the GS
   fixture; `Profile.soundCanvas` with the `.fixed` level policy enforced in every path; the offline engine;
   `--render sc`. Measure boot, speed, the pre-roll an in-place reset needs, two contexts on two threads, and the
   sample songs' peaks. *Done when* review 1's demonstrations that need no live playback pass:
   1. GS SysEx delivered correctly, and sequencing deterministic (identical renders, 128- and 4096-frame blocks);
   2. a clean song change: `scale.mid` → `snare.mid`'s opening rest is silent on a spare, and within an agreed level
      on the in-place fallback;
   3. a correct backward seek with `default-program.mid`, and a seek into a sustained chord behaving as specified.
2. **Live playback.** `SoundCanvasService` (live and spare devices, render-ahead, generations), `SoundCanvasEngine`,
   boot and readiness, mid-song switching, seek, stop, end of song, exports alongside live playback; the gain proposed
   and decided by ear; the `--selftest` measurements. *Done when* review 1's last two demonstrations pass:
   4. one live owner survives rapid switches and seeks while two private exports run, the exports matching isolated ones;
   5. playback starts at once with no level scan, measured from the command to SC-55 audio, and the ten-minute run has
      no underruns or late callbacks.
3. **W0: the web spike.** Go/no-go reported to the user.
4. **W1-W2: the web's ROMs and engine**, after a "go", not yet offered in the window: the ROM download and storage,
   the Workers, the TypeScript sequencer and engine, `golden-sc55.json`, unit and browser tests driven directly.
5. **The ROM import and GUI, on both at once** (or on the Mac alone after a no-go, with the web's pixel tests given
   their own three-mode baseline): File > Locate Sound Canvas ROMs..., the radio button, menu, key 4, the labels, the
   shared snapshot fixtures, About box, README, `DEVELOPMENT.md`, the release workflow's ROM tests and no-ROM checks,
   the deploy's ROM source check and no-ROM check. The web's controls appear only here, when its engine exists.
   *Done when* a fresh user account can locate the zip and play on the Mac, a fresh browser profile gets the ROMs
   from `ROLAND_SOURCE` and plays if W0 passes. Release verification runs locally at the owner’s request.

## Risks and open questions

- **Two devices** (live and spare) double the emulator's memory and add a boot in the background after every restart.
  If that costs too much, the spare is kept only for new songs and seeks fall back to the in-place reset.
- **The in-place fallback might miss its 250 ms budget** (queued MIDI it cannot drop, effects that ring long). Then the
  fork's C interface gets a call to drop queued MIDI (88emu's transport discontinuity), kept as a patch like
  `scripts/adlmidi.patch`. The SysEx the sequencer sends would then have to be marked as cancellable too (the C path
  leaves that flag clear), and a message already on the wire still finishes.
- **A long SysEx list in the chase** (bulk dumps) could take seconds at MIDI speed; the GS fixture and any real GS songs
  show how common that is.
- **Dense songs saturate inside the device:** authentic, but possibly harsh. A listening check.
- **Web audio delivery** failed the W0 gate. See the browser results above.

## Changes from review 1

Review 1 (`gpt-6.3-astra`, xhigh) reproduced its two
main findings against the emulator with the same ROMs. What changed:

| Finding | Change |
|---|---|
| Rendering in the Core Audio callback allocates every block, and a reset's pre-roll costs 5-6 ms | One owner thread renders ahead; the callback only copies PCM |
| All Sound Off + GS Reset leaves the old song's effects audible; MIDI is queued at MIDI speed | New sessions start on a spare, freshly booted device; in-place reset only as a fallback, with a measured pre-roll |
| The chase can't restore defaults; RPN/NRPN and bank handling wrong; sfumato's test didn't cover it | Clean device per session, reset-aware chase of parameter values, events at the target played, held notes not retriggered; backward-seek and sustained-chord tests |
| `MIDIFile` keeps the SMF length in SysEx events | Conversion to wire format, split and escaped `F7`, byte tests, a GS fixture |
| Boot readiness can't reuse the level-scan wait | Its own state, independent of songs, latest position and intent, revert on failure |
| The no-pre-pass rule must be enforced in five paths | `Profile.level` policy, checked in each |
| Exports and the live device both use `makeEngine`; ROM paths are process-wide | Live/offline flag, private export contexts, ROM path set once, coordinated replacement |
| "About 1 dB headroom" unsupported: the chip can reach about twice full scale | Calibration by measured pre-clamp peaks and clip counts |
| Tail detector and DC filter underspecified; the −61 dB idle noise was startup | Fixed windows, primed filter, sustain released, block-size-independent end |
| The empty build type still built `-Ofast -flto` (confirmed in the generated flags) | Explicit non-Release type, flags checked by `build.sh`, `CHIPS_FORCE_NO_JIT`; speed to be re-measured |
| W0 must test the real pipeline; worklet booting can't work | Dedicated Worker, protocol extended, sustained delivery under load, installed Firefox |
| Changing the shared window or golden file first breaks the web's tests | W0 before the GUI phase; separate `golden-sc55.json`; tolerance needs PCM |
| Release CI never tests the new engine; licence list incomplete | ROMs from `ROLAND_SOURCE` in CI, no-ROM artifact checks, a full licence audit |
| `--selftest` can pass while the old hardware plays, and always exits 0 | Generation, first-audible-PCM and underrun measurements, non-zero exit |
| Export estimate, render-ahead latency, mapper reparse, per-event tempo search | Corrected; parsed tracks and `route` used directly; one tempo walk |

## Changes from review 2

Review 2 (`gpt-6.2-sol`, high) found that the rest of
review 1's changes hold. What changed:

| Finding | Change |
|---|---|
| Building an engine started a session, but `makeRenderer` builds and seeks before `swap`: two sessions per switch, the spare wasted, the old renderer starved | Engines are inert until published by `swap` as playing; `seek` only records the target, shown at once and added up; each engine takes only its own generation's blocks |
| Stop and the end of a song rebuild at 0 and would spend the spare; old MIDI stays queued inside 88emu on the fallback | Sessions start only on Play; requests merged; the fallback drains everything queued, has a 250 ms budget, and is tested with a third restart; a C-interface addition is the next step if it can't meet it; memory of two devices measured |
| The chase loses ordering between SysEx and controllers (part volume by SysEx, then CC7), drops defaults wrongly, mishandles CC121, the pending bank and the RPN selector at the target, and ignores the 50 ms after a reset | Ordered replay of state messages since the last reset, dropping only overwritten ones; CC121, pending bank and the selector handled; the reset's 50 ms counted; tests for each |
| A GS fixture in `tests/fixtures/` breaks the web parity test | It goes in `tests/fixtures/gs/` |
| The tail started at the last event, and the end was signalled by the producer | It starts at End-of-Track after the release messages; the end marker follows the last block, and `takeFinished` fires when the callback reaches it |
| One web Worker can't boot a spare while it renders | Two Workers, one device each, switching which produces audio; credits bound what is in flight; W0 tests a boot during playback |
| The web's controls would appear before its engine existed | The web engine (W1-W2) comes before the GUI phase, which adds the controls to both at once |
| ROM replacement didn't cover dispatched exports and boots; `--roms` could load a different dump than the one checked | An admission gate, the wait off the main thread; `--roms` stages exactly the five checked files |
| The release could still skip the new tests; web browser tests not run by the deploy; where to get the sources | A configured source that fails fails the release; browser tests required before the option is offered; release notes and README name the sources |
| An escaped `F7` can carry short messages, which `emu88_play_sysex` won't take | Escapes go to `emu88_parse_stream` as raw bytes |

## Changes from review 3

Review 3 (`gpt-6.2-sol`, high, the second and last follow-up)
found that review 2's changes hold, and two real bugs. Under the review rule, later reviews of this plan look for real
bugs only.

| Finding | Change |
|---|---|
| Play after Stop, after the end of a song or after a paused switch never `swap`s, so an engine published as stopped never starts | `SynthEngine.setPlaying`, called by `AudioOut` whenever the playing state changes; Pause → Play resumes the same session; a seek while paused only records the target |
| CC121 doesn't reset volume or pan on the SC-55 (measured: 12 dB louder when an earlier CC7 was dropped) | CC121 replayed in order, making nothing earlier redundant; a CC7 → CC121 → seek test |
| A new seek waits for an obsolete chase to finish | Drains, chases and pre-rolls run in bounded chunks with a check for newer requests; budgets measured from the last key press |
| Browser export has no way to get the ROMs onto a pool worker | The export request carries the ROM set; the worker loads the module and installs them; tested on a fresh worker |
| The latency test counted `snare.mid`'s opening rest as delay | Measured on a time-zero note or with the scheduled onset subtracted; the rest is for the bleed test |
