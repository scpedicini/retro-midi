#!/bin/zsh
# Renders the test fixtures with the Mac app and records SHA-256s of the audio in
# tests/fixtures/golden.json. The web version's tests (web/tests/unit/parity.test.ts) must produce
# the same bytes. Run after a change that's meant to change the sound, and commit the result.
# Usage: tests/make-golden.sh [gm.sf2]
# With a sound font, Windows 98 is rendered with it too. Without one, the Windows 98 entries
# already in golden.json are kept as they are.
set -euo pipefail
cd "${0:A:h}/.."
APP=build/RetroMIDI.app/Contents/MacOS/RetroMIDI
GOLDEN=tests/fixtures/golden.json
SF2=${1:-}
[[ -x $APP ]] || { print -u2 "Build the app first (./build.sh)."; exit 1; }
[[ -z $SF2 || -r $SF2 ]] || { print -u2 "Can't read $SF2"; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf $tmp' EXIT

# PCM bytes only: AVAudioFile's header layout isn't something to compare.
pcm_sha() { python3 -I -c '
import hashlib, struct, sys
d = open(sys.argv[1], "rb").read(); p = 12
while p + 8 <= len(d):
    n = struct.unpack("<I", d[p+4:p+8])[0]
    if d[p:p+4] == b"data": print(hashlib.sha256(d[p+8:p+8+n]).hexdigest()); break
    p += 8 + n + (n & 1)' $1; }

profiles=(31 95 spk)
sf2_sha=""
if [[ -n $SF2 ]]; then
    sf2_sha=$(shasum -a 256 $SF2 | cut -d' ' -f1)
    profiles+=98
fi
: > $tmp/renders
for f in tests/fixtures/*.mid; do
    for p in $profiles; do
        for speakers in "" --speakers; do
            $APP --render $p $speakers --mapper auto ${SF2:+--sf2} ${SF2:+$SF2} $f $tmp/out.wav >/dev/null
            print -r -- "${f:t}|$p|${speakers:+speakers} $(pcm_sha $tmp/out.wav)" >> $tmp/renders
        done
    done
done

python3 -I - $GOLDEN $tmp/renders "$sf2_sha" <<'PY'
import json, os, sys
golden, renders, sf2 = sys.argv[1], sys.argv[2], sys.argv[3] or None
old = json.load(open(golden)) if os.path.exists(golden) else {}
out = dict(line.rsplit(" ", 1) for line in open(renders).read().splitlines())
if sf2 is None:  # keep the Windows 98 entries (and their font) from last time
    sf2 = old.get("sf2")
    out.update({k: v for k, v in old.get("renders", {}).items()
                if k.split("|")[1] == "98" and os.path.exists("tests/fixtures/" + k.split("|")[0])})
json.dump({
    "note": "SHA-256 of the PCM data of RetroMIDI --render <profile> [--speakers] --mapper auto [--sf2 <sf2>] <file>. Made by tests/make-golden.sh.",
    "sf2": sf2,
    "renders": dict(sorted(out.items())),
}, open(golden, "w"), indent=2)
open(golden, "a").write("\n")
print(f"Wrote {golden} ({len(out)} renders)")
PY
