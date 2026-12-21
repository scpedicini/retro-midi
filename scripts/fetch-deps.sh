#!/usr/bin/env bash
# Checks out libADLMIDI, FluidSynth and gearmulator (for its Sound Canvas emulator, 88emu) into
# ThirdParty/ at the commits both the Mac and web builds use, fetching them if needed. Refuses to touch a checkout with local changes. Needs only git.
set -euo pipefail
cd "$(dirname "$0")/.."

ADL_COMMIT=117a2d7506ec379e0f26732f010082908bb83965   # libADLMIDI
FS_COMMIT=3ede3f7c8ffc5d16e5d28f416cbfd71f3ad2b814    # FluidSynth v2.5.7
# gearmulator's main branch (dsp56300/gearmulator) as of 3 December 2026, through the scp-forks fork.
GM_COMMIT=d427eb3c06254af07737a1cbba23666eb9bac036
# The submodules its CMake project needs to configure with only 88emu switched on (JUCE and
# portmidi serve its plugins only).
GM_SUBMODULES=(source/cpu/dsp56300 source/cpu/mc68k source/3rdparty/cpp-terminal
    source/3rdparty/clap-juce-extensions source/3rdparty/RmlUi source/3rdparty/freetype source/3rdparty/lunasvg)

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
fetch_pinned ThirdParty/gearmulator https://github.com/scp-forks/gearmulator.git $GM_COMMIT
# The superproject pins each submodule's commit; this only fetches what is missing.
git -C ThirdParty/gearmulator submodule --quiet update --init --recursive --depth 1 "${GM_SUBMODULES[@]}"
