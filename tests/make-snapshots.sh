#!/bin/zsh
# Draws the UI states in tests/fixtures/snapshots/cases.json with the Mac app, at 1x, into
# tests/fixtures/snapshots/<name>.png. The web version's pixel tests must match them exactly.
# Run after changing how the window looks, and commit the result.
set -euo pipefail
cd "${0:A:h}/.."
APP=build/RetroMIDI.app/Contents/MacOS/RetroMIDI
[[ -x $APP ]] || { print -u2 "Build the app first (./build.sh)."; exit 1; }
tmp=$(mktemp -d); trap 'rm -rf $tmp' EXIT
python3 -I - $APP $tmp <<'PY'
import json, os, shutil, subprocess, sys
app, tmp = sys.argv[1], sys.argv[2]
d = "tests/fixtures/snapshots"
spec = json.load(open(f"{d}/cases.json"))
for c in spec["cases"]:
    args = [app, "--snapshot", f"{d}/{c['name']}.png", "--scale", "1"]
    if c.get("about"):
        args += ["--about", "--version-line", spec["version"]]
    else:
        if "menu" in c: args += ["--menu", c["menu"]]
        if "profile" in c: args += ["--profile", c["profile"]]
        if "mapper" in c: args += ["--mapper", c["mapper"]]
        if c.get("speakers"): args += ["--speakers"]
        if "file" in c:
            src = f"tests/fixtures/{c['file']}"
            if "as" in c:
                os.makedirs(f"{tmp}/{c['name']}")
                src = shutil.copy(src, f"{tmp}/{c['name']}/{c['as']}")
            args.append(src)
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)
print(f"Wrote {len(spec['cases'])} snapshots to {d}")
PY
