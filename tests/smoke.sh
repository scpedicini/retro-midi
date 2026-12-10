#!/bin/zsh
# Quick checks on a built RetroMIDI.app: it links only macOS's own libraries, it draws, and the
# two FM engines make sound. Run after ./build.sh; CI runs it before publishing a release.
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

for p in 31 95; do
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
