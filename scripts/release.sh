#!/bin/zsh
# Publishes a new Mac release: scripts/release.sh 1.2.0
#
# Checks that main is clean and matches GitHub, that the version is newer than the last release,
# and that the app builds and passes tests/smoke.sh. Then it tags the commit vX.Y.Z and pushes the
# tag, and GitHub Actions builds and publishes the release (.github/workflows/release.yml).
# Pass -y to skip the final confirmation.
set -euo pipefail
cd "${0:A:h}/.."

die() { print -u2 "release: $*"; exit 1 }

yes=false
args=()
for a in "$@"; do [[ $a == -y ]] && yes=true || args+=$a; done
VERSION=${args[1]:-}
[[ $VERSION =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || die "usage: scripts/release.sh [-y] X.Y.Z (e.g. 1.2.0)"
TAG=v$VERSION

[[ $(git branch --show-current) == main ]] || die "switch to main first"
git diff --quiet && git diff --cached --quiet || die "commit or stash your changes first"
git fetch -q origin main --tags
[[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || die "main differs from GitHub; push or pull first"
git rev-parse -q --verify "refs/tags/$TAG" >/dev/null && die "$TAG already exists"

last=$(git tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname | head -1)
if [[ -n $last ]]; then
    newest=$(printf '%s\n%s\n' ${last#v} $VERSION | sort -V | tail -1)
    [[ $newest == $VERSION ]] || die "$VERSION isn't newer than the last release ($last)"
    print "Changes since $last:"
    git log --format='  %h %s' $last..HEAD
    [[ -n $(git log --format=%h $last..HEAD) ]] || die "nothing has changed since $last"
fi

./build.sh
tests/smoke.sh

if ! $yes; then
    read -q "?Release $TAG from $(git log -1 --format='%h %s')? [y/N] " || { print; die "cancelled" }
    print
fi
git tag -a $TAG -m "RetroMIDI $VERSION"
git push -q origin $TAG
print "Pushed $TAG. GitHub is building the release:"
print "  https://github.com/scpedicini/retro-midi/actions"
print "  https://github.com/scpedicini/retro-midi/releases/tag/$TAG"
