#!/bin/zsh
# Quick checks on a built RetroMIDI.app: it links only macOS's own libraries, it draws, and the
# two FM engines and the PC speaker make sound. Run after ./build.sh; CI runs it before publishing a release.
set -euo pipefail
cd "${0:A:h}/.."
APP=${1:-build/RetroMIDI.app}
BIN=$APP/Contents/MacOS/RetroMIDI
OUT=$(mktemp -d)
trap 'rm -rf $OUT' EXIT

foreign=$(otool -L $BIN | tail -n +2 | awk '{print $1}' | grep -vE '^(/System/|/usr/lib/)' || true)
if [[ -n $foreign ]]; then print -u2 "Links libraries that won't exist on other Macs:\n$foreign"; exit 1; fi
print "ok   links only system libraries"

codesign --verify --strict $APP
print "ok   signature verifies"

$BIN --snapshot $OUT/window.png >/dev/null
[[ -s $OUT/window.png ]] || { print -u2 "snapshot is empty"; exit 1; }
print "ok   draws the window"

cmp -s $APP/Contents/Resources/glyphs.txt assets/glyphs.txt || { print -u2 "glyphs.txt missing from the app"; exit 1; }
print "ok   bundles the bitmap font"

for p in 31 95 spk; do
    $BIN --render $p tests/fixtures/scale.mid $OUT/scale_$p.wav >/dev/null
    python3 -I - $OUT/scale_$p.wav <<'PY'
import struct, sys
data = open(sys.argv[1], 'rb').read()
fmt = data.find(b'fmt ')
tag, ch, rate, _, _, bits = struct.unpack('<HHIIHH', data[fmt + 8:fmt + 24])
pos = data.find(b'data')
size = struct.unpack('<I', data[pos + 4:pos + 8])[0]
body = data[pos + 8:pos + 8 + size]
if tag in (3, 0xFFFE) and bits == 32:
    peak = max(abs(v) for v in struct.unpack('<%df' % (len(body) // 4), body))
elif bits == 16:
    peak = max(abs(v) for v in struct.unpack('<%dh' % (len(body) // 2), body)) / 32768
else:
    sys.exit(f'unexpected WAV format tag={tag} bits={bits}')
if peak < 0.01:
    sys.exit(f'render is silent (peak {peak:.4f})')
PY
    print "ok   --render $p makes sound"
done

# Two snare hits (key 38), the second joined by a closed hat (42) two ticks later.
# A stopped OPL2 noise clock puts a strong tone at 260 Hz alone and 521 Hz with the hat.
$BIN --render 31 --mapper all tests/fixtures/snare.mid $OUT/snare.wav >/dev/null
python3 -I - "$OUT/snare.wav" <<'PY'
import math, struct, sys, wave

with wave.open(sys.argv[1]) as wav:
    rate = wav.getframerate()
    for start in (0.25, 1.25):
        wav.setpos(round(start * rate))
        samples = [l / 32768 for l, r in struct.iter_unpack('<hh', wav.readframes(round(0.06 * rate)))]
        mean = sum(samples) / len(samples)
        x = [s - mean for s in samples]
        energy = sum(s*s for s in x)
        if energy < len(x) * 1e-6:
            sys.exit(f"missing snare at {start}s")
        for hz in (260, 521):
            step = 2 * math.pi * hz / rate
            re = sum(s * math.cos(i * step) for i, s in enumerate(x))
            im = sum(s * math.sin(i * step) for i, s in enumerate(x))
            fraction = 2 * (re*re + im*im) / (len(x) * energy)
            if fraction > 0.05:
                sys.exit(f"snare at {start}s has {fraction:.1%} of its energy at {hz} Hz")
PY
print "ok   Windows 3.1 snare noise with and without the hi-hat"

$BIN --test-sequencer
if [[ -n ${RETROMIDI_SC55_ROMS:-} || -d "$HOME/Library/Application Support/RetroMIDI/sc55" ]]; then
    $BIN --test-sc tests/fixtures
    for pass in 1 2; do
        $BIN --render sc tests/fixtures/gs/setup.mid $OUT/sc-$pass.wav
    done
    cmp $OUT/sc-1.wav $OUT/sc-2.wav
else
    print "skip Sound Canvas audio (set RETROMIDI_SC55_ROMS)"
fi
