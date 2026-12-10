#!/usr/bin/env bash
# Checks out libADLMIDI and FluidSynth into ThirdParty/ at the commits both the Mac and web builds
# use, fetching them if needed. Refuses to touch a checkout with local changes. Needs only git.
set -euo pipefail
cd "$(dirname "$0")/.."

ADL_COMMIT=117a2d7506ec379e0f26732f010082908bb83965   # libADLMIDI
FS_COMMIT=3ede3f7c8ffc5d16e5d28f416cbfd71f3ad2b814    # FluidSynth v2.5.7

fetch_pinned() {
    local dir=$1 url=$2 commit=$3
    if [[ ! -e $dir ]]; then
        git init -q "$dir"
        git -C "$dir" remote add origin "$url"
    elif [[ "$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null)" != "$(cd "$dir" && pwd -P)" ]]; then
        echo "$dir exists but isn't a git checkout of its own. Move it aside and run again." >&2
        exit 1
    fi
    [[ "$(git -C "$dir" rev-parse HEAD 2>/dev/null)" == "$commit" ]] && return
    if [[ -n "$(git -C "$dir" status --porcelain --untracked-files=no)" ]]; then
        echo "$dir has local changes and isn't at the pinned commit $commit. Commit or discard them first." >&2
        exit 1
    fi
    git -C "$dir" fetch -q --depth 1 origin "$commit"
    git -C "$dir" checkout -q FETCH_HEAD
}

fetch_pinned ThirdParty/libADLMIDI https://github.com/Wohlstand/libADLMIDI.git $ADL_COMMIT
fetch_pinned ThirdParty/fluidsynth https://github.com/FluidSynth/fluidsynth.git $FS_COMMIT
