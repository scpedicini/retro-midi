# Plan: IBM PC speaker mode

22 December 2026 · branch `pc-speaker`

A fifth hardware choice, **IBM PC Speaker**: the song played by the one square
wave the IBM PC's timer chip can make, through a model of the 5150's drive circuit and its
2.25-inch speaker. It needs no ROMs or sound bank and works the same on Mac and the web.

Both players implement it. The engine is C in `Sources/CSpeakers/pcspeaker.c`, compiled into the
Mac app and the WebAssembly module, and the two produce the same bytes (the parity tests check
all four fixtures, with the speaker effect off and on).

## What it has to do

1. Turn any MIDI file into something a PC speaker could have played, and have it sound good,
   as on Shiru's album [System Beeps](https://hackaday.com/2019/02/23/the-pc-speaker-lives-on-as-a-new-album/).
2. Sound like the real speaker, with every filter traceable to the hardware instead of a
   guessed EQ curve.
3. Start at once, like the other modes, with no level scan.

## Research

Two research passes, one on how the music is made and one on the hardware. Each fact is marked
**read** (from the source, schematic or data sheet itself), **reported** (a forum post or
summary) or **estimated**.

### How PC speaker music is made

- **System Beeps uses one timer square wave and nothing else**: no pulse-width tricks and no
  samples. The player rewrites the timer divisor **120 times a second** from a table of
  `{frames, divisor}`, divisor 0 meaning speaker off (`and 61h,0FCh`). It doesn't rewrite the
  timer's control word, so the wave carries on in phase from note to note. Read from the
  player's source (`sb.asm` in `system_beeps_src.zip`) and
  [Shiru's write-up](https://habr.com/en/post/439192/).
- **Chords are arpeggios**, up to the full 120 Hz, the fastest with two notes. Louder parts
  briefly silence the others, which is the only dynamics there are. Read (write-up).
- **Drums are pitch slides.** Shiru's PCSPE plugin ships these presets: a kick is three frames
  starting at E4 and falling eight semitones a frame; a snare is a slide with a gap straight
  after the attack (`on on on off on off`); a tom is a slower, longer slide from a higher note.
  **Hi-hats are left out**, because the timer can't make noise at this update rate. Read
  (`pcspe.cpp`).
- **The usable range is about 100 to 2000 Hz.** Above it the divisor is too coarse to stay in
  tune. Below it a period outlasts a frame. Read (write-up).
- Older games did less: Sierra played one flagged channel, newest note wins, at 60 Hz; LucasArts
  let the highest-priority channel win; MONOTONE and Pianoman rotated up to four channels, one
  per 60 Hz tick. Read from ScummVM's drivers and MONOTONE's source.

### The timer

- The 8253's channel 2 is clocked at 1,193,182 Hz and runs in mode 3: output high for
  ceil(n/2) clocks, low for floor(n/2). Reported (Wikipedia, consistent with the data sheet).
- **A new divisor takes effect at the end of the current half-cycle.** Read (Intel 8254 data
  sheet). One DOSBox-X developer suspects real chips restart the half-cycle on a write, which
  is unsettled; this follows the data sheet.
- With the gate low the count stops and the output is forced high. Reported.

### The drive circuit

From the IBM Technical Reference schematics (5150 sheet 8 of 10, APR84; 5160 sheet 8 of 11;
5170 sheets 16 and 15), all read:

- 5150: speaker data (8255 PB1) and timer OUT2 meet in a **74LS38 NAND**, then an **SN75477**
  driver (itself a NAND), a 0.01 µF capacitor to ground, and **R10, 33 Ω**, to the speaker
  connector. The speaker's other terminal is +5 V. It is a switch to ground: current flows one
  way only.
- **There is no audio filter on the board.** The capacitor with R10 turns over at 482 kHz. IBM's
  block diagram calls it a "low pass filter", which is probably where the 4.8 to 6 kHz filters
  in emulators come from. DOSBox Staging uses 4.3 or 4.8 kHz, PCem 6 kHz (commented
  "arbitrary"), 86Box 8 kHz, and MAME none. Any roll-off is the speaker's own.
- **The 5150 is inverted compared with the XT and AT**, which use an AND gate. By the logic
  (derived from the schematic and the 75477's function table, not measured on a machine), a
  silent 5150 speaker carries steady current and a tone interrupts it. This is consistent with
  R10 being the board's only half-watt resistor.
- The current is (5 − 0.25) / (33 + 7.2) = **118 mA**, about 0.85 V across the coil and some
  26 mW of audio. IBM's "about 1/2 watt" is what the circuit can drive, not what it delivers.
  Estimated from the data sheet's saturation voltage and a 7.2 Ω coil.
- The driver's clamp diode lets the coil current die away in about 9 µs at turn-off, and the
  turn-on time constant is about 5 µs. Both inaudible. Estimated.

### The speaker

- IBM says only "small, permanent magnet, 57.15 mm (2-1/4 in.)". Owners report 8 Ω and a 0.2 W
  label. **No published measurement of a real 5150 speaker turned up**: no frequency sweep, no
  impulse response. Shiru's album used impulse responses of other small speakers.
- So the numbers come from data sheets of the same kind of part, all read: the Shogyo GC0571X
  (57 mm paper cone, 8 Ω, resonance 380 ± 76 Hz), CUI CLS0571M (530 Hz), PUI AS05708MR-R
  (450 Hz), and Visaton FRS 5 for the coil (7.2 Ω, 0.2 mH) and mechanical Q (3.19).
- The Shogyo paper cone's curve: a dip of 5 to 8 dB near 1 kHz, flat from 1.2 to 2.5 kHz, a
  notch near 3 kHz, a sharp peak of 3 to 4 dB at 4 kHz, 8 to 12 dB down by 5 to 6 kHz and 15 to
  20 dB down at 10 kHz.
- **Those curves are measured with an amplifier, which damps the cone. The PC doesn't.** Behind
  33 Ω the driver is close to a current source, so the motor's braking is weakened by
  (33 + 7.2) / 7.2 = 5.6 times. With a mechanical Q of 4 and an electrical Q of 3, the resonance
  has a Q of 3.2 while the driver conducts and 4 while it doesn't (the coil is then open). That
  is a **peak of about 10 dB at the resonance**, much more than a data-sheet curve shows.
  Derived from the standard loudspeaker model; the Q values are estimates.
- With no baffle to speak of, sound from the back of the cone leaks round and cancels the front
  below about c/6D (Linkwitz). For a path of a quarter of a metre that is about 220 Hz.
  Estimated.
- The static push of 118 mA moves the cone about 45 µm, against a travel of 0.5 to 1 mm, so
  suspension and motor distortion is 1 to 3 percent at most. Estimated.

## Design

### 1. The arranger

`pcspeaker.c` reads the MIDI file itself (after the mapper has dropped channels) and decides, for
each 120 Hz tick, the one divisor the timer gets. It writes what a System Beeps-style player
would have been given.

The first version rotated the melody, the bass and two more notes, changing note every tick.
It was unlistenable: see [what went wrong](#the-first-arranger). The rule now is that **one note
holds the speaker and every other note is heard only where it starts**.

- **Which notes count.** A note's weight is velocity × channel volume × expression. Instruments
  that die away (pianos, guitars, plucked and struck things) lose weight over a lifetime taken
  from their General MIDI family, then drop out. Sound effects (programs 120 to 127) are ignored.
- **The foreground** is the channel with the strongest claim: each channel's likelihood of
  carrying the tune, times the note's weight. A channel is scored once per song: loud, mostly
  one note at a time, busy while it plays, near the octave above middle C, on a melodic
  instrument. A note loses half its claim over two seconds, so a line that moves can take over
  from one that only holds, and the channel in front keeps its place unless beaten by 15
  percent. On the bundled album the highest scores go to the tracks named "lead" in Final
  Showdown and Vascular Reactor and to the flute in Crysanthem.
- **The foreground's top note holds the speaker**, unbroken. A new one has three ticks to
  itself first. A note that repeats the pitch already sounding is preceded by one silent tick.
- **Every other new note interrupts** for three ticks, or five below G3, where a cycle takes
  longer. That is at least three cycles of its pitch. The lowest goes first, so a bass note
  comes before the chord above it and a chord is rolled upwards. A run of interruptions takes
  at most eight ticks, what doesn't fit is left out, and the foreground then gets as long again
  before the next. A note doubling the foreground's pitch is skipped.
- **A rest in the foreground is silent.** A much less likely channel (under half the score)
  comes forward only after a tenth of a second of rest. Until then it is heard as interruptions.
- **Drums** take over the timer for their length: kick (three ticks), snare and clap (six, with
  the gap), side stick (two), toms (six). Woodblock, taiko, melodic tom and synth drum programs
  on melody channels become short tom slides from their own pitch. Hi-hats and cymbals are left
  out. A hit within a fifth of a second of the last one is cut to two ticks, and one within a
  twentieth is dropped, so a snare roll doesn't take the speaker for itself.
- **Range.** Each channel is moved by whole octaves so that nearly all of it lies between D2
  and C7, which keeps a bass line's shape; stray notes are folded in one at a time.
- Pitch bend (with the bend range from RPN 0), the sustain pedal and a 5.5 Hz vibrato from the
  modulation wheel are followed. Everything lands on the 120 Hz grid, as it would on the
  machine.

#### The first arranger

Reported by the user on Fell in a Wishing Well: "a constant noise", nothing legible, in most of
the album.

- **Changing note every tick doesn't work.** A tick is 8.3 ms. A 131 Hz note gets one cycle
  before the next note cuts in, and the timer only changes pitch at a half-cycle boundary, so
  nothing lasts long enough to be heard as a pitch. System Beeps does use 120 Hz arpeggios, but
  as an ornament on two high notes, not as the whole texture. The album spent 44 to 93 percent
  of its ticks in four-note rotation.
- **A held pad took over.** In that song's opening the string pad's chord filled the melody,
  bass and middle slots, and the piano figure, which is the music there, got one tick in eight.

Measured on the album, excluding drum hits: the timer changed pitch about 115 times a second
before and 12 to 24 times a second now, and 42 to 72 percent of the time is spent in notes of
six ticks (50 ms) or more, against almost none. Spectrograms of the opening went from
continuous smeared bands to a stepped line.

### 2. The timer

Counted in integers at 1,193,182 Hz. Divisors are rounded to the nearest count. A new divisor
waits for the end of the half-cycle. Turning the speaker on starts a fresh cycle; turning it off
stops the count.

### 3. Circuit and cone

`scripts/pcspeaker-model.py` holds the parameters and writes `pcspeaker_model.h`. Run it after
changing one (`--response` prints the modelled frequency response).

| Stage | Model | From |
|---|---|---|
| Driver | The coil conducts unless speaker data and OUT2 are both high (5150 polarity). Idle means steady current. | Schematic |
| Coil | One pole at (33 + 7.2 Ω) / 0.2 mH = 32 kHz | Schematic, FRS 5 data sheet |
| Cone | Mass on a spring at 400 Hz, pushed by the current; damping Q 4 from the suspension plus the motor's braking (Q 16.8) only while the driver conducts. Pressure follows acceleration. | Loudspeaker model, data sheets, estimates |
| Open back | First-order high-pass at 220 Hz | Estimate |
| Break-up | −5 dB at 1 kHz, −4 dB at 3 kHz, +3 dB at 4 kHz, then a third-order low-pass (4.8 and 5.5 kHz) | Shogyo curve |

The result: 12 dB per octave below the resonance and 18 below 220 Hz, +9.6 dB at 400 Hz, −3.7 dB
at 1 kHz, flat to 2.5 kHz, +2.9 dB at 4 kHz, −12 dB at 8 kHz and −18 dB at 10 kHz.

All of this runs at 176.4 kHz, four times the output rate, and a 72-tap filter brings it down to
44.1 kHz. The timer's edges are placed exactly: each subsample is the fraction of its time the
coil conducted. Aliasing measured below −72 dB on single notes up to C7.

The motor braking only while the driver conducts is a small real nonlinearity. It puts the second
harmonic of a 440 Hz tone at −38 dB.

### 4. Level

The mode plays at a fixed gain, like the Sound Canvas: one bit has one loudness, so there is
nothing to measure and a dropped file starts at once. The gain was set so the bundled album
sits near the other modes' loudness; see the measurements below.

### 5. The players

- A fifth radio button, key **5**, `--render spk` on the Mac command line and `"hardware":
  "speaker"` in a web album's `samples.json`. The window is 16 pixels taller.
- **Auto mapper** gives the PC speaker the base-level arrangement of a dual-authored file, as
  for Windows 3.1: four parts suit one square wave better than ten.
- The output is mono. **Cheap speakers** still works on top, though it models desktop speakers
  the PC speaker never played through.

## Measurements

- **Loudness.** The eight bundled songs measure −18.2 to −20.3 LUFS with a peak of −9.9 dBFS.
  Final Showdown is −18.2 LUFS here, −19.8 on Windows 95 and −21.1 on Windows 3.1. A square wave
  that never stops is loud for its peak, so the peak is well under the other modes'.
- **Level by note.** With the resonance at 400 Hz, a held A4 peaks 7 to 9 dB above a held A6
  or a held A2. Real speakers of this kind are uneven in the same way.
- **Speed.** A 102-second song renders in 0.6 s on the Mac (about 170 times real time).
- **Parity.** The four fixtures match byte for byte between the Mac app and the WebAssembly
  build, with the speaker effect off and on (`tests/fixtures/golden.json`).
- **Aliasing** is below −72 dB on single held notes from A2 to C7.

## Deferred

- **The speaker parameters are estimates around data sheets of similar parts.** A recording of a
  real 5150 speaker playing a sweep or a known tune would settle the resonance, its Q and the
  break-up peaks. They are all in `scripts/pcspeaker-model.py`.
- **The 5150's idle current is derived, not measured.** Measuring the voltage across R10 on a
  silent machine would confirm it. Only the direction of the thump at note on and off depends
  on it.
- **The case isn't modelled** beyond the open back: its air resonances (estimated near 340, 430
  and 550 Hz) and the cavity behind the bezel are guesses without a measurement.
- **Suspension distortion** (estimated at 1 to 3 percent) is left out.
- **The arrangement rules were tuned from the user's report, tick logs and spectrograms, not by
  ear.** The channel scoring, the interruption lengths (three and five ticks), the eight-tick
  limit and the note lifetimes are the places to adjust after listening.
- **Harmony is thin.** Under a held melody note a chord is only its roll. A slow arpeggio (three
  or more ticks a note) of the notes under a long melody note would add it back, at the cost of
  the warble this version removed.
- **Other machines and tricks**: the XT and AT polarity, a piezo beeper, and RealSound-style pulse-width playback (about 6 bits at 18.6 kHz) would each be
  a variant of this mode.
- Format-2 files play with their tracks merged as if format 1.
- A seek starts the foreground and any drum hit afresh, so the samples after a seek differ a
  little from playing through.
