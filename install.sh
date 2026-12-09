#!/bin/sh
# Installs the latest RetroMIDI release:
#   curl -fsSL https://raw.githubusercontent.com/scpedicini/retro-midi/main/install.sh | sh
#
# What it does: finds the latest release on GitHub, downloads its zip and checksum file, checks the
# checksum, and copies RetroMIDI.app into /Applications (or ~/Applications if you can't write to
# /Applications). Files downloaded with curl aren't marked as quarantined, so macOS opens the app
# without the "Apple could not verify" warning.
set -eu

REPO=scpedicini/retro-midi
APP=RetroMIDI.app

fail() { echo "RetroMIDI install: $*" >&2; exit 1; }

[ "$(uname -s)" = Darwin ] || fail "this is a Mac app."
[ "$(uname -m)" = arm64 ] || fail "this release needs an Apple Silicon Mac (M1 or later)."
major=$(sw_vers -productVersion | cut -d. -f1)
[ "$major" -ge 14 ] || fail "needs macOS 14 or later (this Mac has $(sw_vers -productVersion))."

# github.com/<repo>/releases/latest redirects to .../releases/tag/vX.Y.Z
latest=$(curl -fsSLI -o /dev/null -w '%{url_effective}' --max-time 30 "https://github.com/$REPO/releases/latest")
tag=${latest##*/}
case $tag in
    v[0-9]*.[0-9]*.[0-9]*) ;;
    *) fail "couldn't find the latest release (got '$latest')." ;;
esac
version=${tag#v}
zip="RetroMIDI-$version.zip"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo "Downloading RetroMIDI $version..."
base="https://github.com/$REPO/releases/download/$tag"
curl -fsSL --max-time 300 -o "$tmp/$zip" "$base/$zip"
curl -fsSL --max-time 30 -o "$tmp/SHA256SUMS.txt" "$base/SHA256SUMS.txt"
(cd "$tmp" && grep " $zip\$" SHA256SUMS.txt | shasum -a 256 -c - >/dev/null) || fail "checksum doesn't match; not installing."

ditto -x -k "$tmp/$zip" "$tmp/unpacked"
[ -d "$tmp/unpacked/$APP" ] || fail "the download doesn't contain $APP."

if [ -w /Applications ]; then dest_dir=/Applications; else dest_dir="$HOME/Applications"; mkdir -p "$dest_dir"; fi
dest="$dest_dir/$APP"

osascript -e 'tell application id "io.github.scpedicini.retromidi" to quit' >/dev/null 2>&1 || true
rm -rf "$dest_dir/.RetroMIDI.app.installing"
ditto "$tmp/unpacked/$APP" "$dest_dir/.RetroMIDI.app.installing"
rm -rf "$dest"
mv "$dest_dir/.RetroMIDI.app.installing" "$dest"

echo "Installed RetroMIDI $version in $dest_dir."
open "$dest"
