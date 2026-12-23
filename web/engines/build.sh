#!/usr/bin/env bash
# Compiles libADLMIDI, FluidSynth and 88emu (the same pinned commits as the Mac app, see
# scripts/fetch-deps.sh) plus shim.c into web/engines/dist/, using Emscripten in
# Docker. Needs git and Docker; runs on macOS and Linux.
set -euo pipefail
cd "$(dirname "$0")/../.."
EMSDK_IMAGE=emscripten/emsdk:4.0.23
ADL=ThirdParty/libADLMIDI
FS=ThirdParty/fluidsynth
OUT=web/engines/dist

docker info >/dev/null 2>&1 || { echo "Docker isn't running." >&2; exit 1; }
scripts/fetch-deps.sh

emrun() { docker run --rm -u "$(id -u):$(id -g)" -v "$PWD:/src" -w /src "$EMSDK_IMAGE" "$@"; }

# FluidSynth's DLS loader catches C++ exceptions, so everything is built with WebAssembly's native
# exception handling (all current browsers support it).
CFLAGS="-fwasm-exceptions"
# A library is rebuilt from scratch when its source, options or the SDK change (recorded in build-wasm/config).
stale() { [[ ! -f $2 || "$(cat "$1/config" 2>/dev/null)" != "$3" ]]; }

ADL_OPTS=(-DCMAKE_BUILD_TYPE=Release "-DCMAKE_C_FLAGS=$CFLAGS" "-DCMAKE_CXX_FLAGS=$CFLAGS"
    -DlibADLMIDI_STATIC=ON -DlibADLMIDI_SHARED=OFF -DWITH_MIDIPLAY=OFF -DWITH_VLC_PLUGIN=OFF
    -DUSE_NUKED_EMULATOR=ON -DUSE_MAME_EMULATOR=ON -DUSE_YMFM_EMULATOR=ON)
source scripts/adlmidi-source.sh
ADL_ID="$EMSDK_IMAGE $ADL_ID ${ADL_OPTS[*]}"
if stale $ADL/build-wasm $ADL/build-wasm/libADLMIDI.a "$ADL_ID"; then
    rm -rf $ADL/build-wasm
    prepare_adlmidi_source $ADL/build-wasm/patched
    emrun emcmake cmake -S $ADL/build-wasm/patched -B $ADL/build-wasm "${ADL_OPTS[@]}"
    emrun cmake --build $ADL/build-wasm -j8 --target ADLMIDI_static
    echo "$ADL_ID" > $ADL/build-wasm/config
fi

FS_OPTS=(-DCMAKE_BUILD_TYPE=Release "-DCMAKE_C_FLAGS=$CFLAGS" "-DCMAKE_CXX_FLAGS=$CFLAGS"
    -DBUILD_SHARED_LIBS=OFF -Dosal=cpp11 -Denable-threads=OFF
    -Denable-native-dls=ON -Denable-libinstpatch=OFF -Denable-libsndfile=OFF -Denable-aufile=OFF
    -Denable-portaudio=OFF -Denable-sdl3=OFF -Denable-jack=OFF -Denable-pulseaudio=OFF
    -Denable-pipewire=OFF -Denable-alsa=OFF -Denable-oss=OFF -Denable-midishare=OFF -Denable-dbus=OFF
    -Denable-readline=OFF -Denable-ladspa=OFF -Denable-network=OFF -Denable-ipv6=OFF
    -Denable-openmp=OFF -Denable-systemd=OFF)
FS_ID="$EMSDK_IMAGE $(git -C $FS rev-parse HEAD) ${FS_OPTS[*]}"
if stale $FS/build-wasm $FS/build-wasm/src/libfluidsynth.a "$FS_ID"; then
    rm -rf $FS/build-wasm
    emrun emcmake cmake -S $FS -B $FS/build-wasm "${FS_OPTS[@]}"
    emrun cmake --build $FS/build-wasm -j8 --target libfluidsynth
    cp $FS/include/fluidsynth/*.h $FS/build-wasm/include/fluidsynth/
    echo "$FS_ID" > $FS/build-wasm/config
fi

EXPORTS=(malloc free
    adl_openData adl_errorInfo adl_totalTimeLength adl_positionSeek adl_positionTell adl_positionRewind
    adl_reset adl_close adl_panic adl_atEnd adl_setLoopEnabled adl_init
    fluid_player_get_current_tick fluid_player_seek fluid_synth_all_sounds_off
    fluid_synth_get_active_voice_count delete_fluid_synth delete_fluid_settings
    rm_pcspk_new rm_pcspk_free rm_pcspk_duration rm_pcspk_position rm_pcspk_seek rm_pcspk_render rm_pcspk_divisor)
mkdir -p $OUT
rm -f $OUT/engines.js
# One module for browsers (audio worklet, workers) and Node (tests). The caller always passes the
# .wasm bytes, so the glue never fetches or reads files itself.
emrun emcc -O3 $CFLAGS -ffp-contract=off web/engines/shim.c Sources/CSpeakers/speakers.c Sources/CSpeakers/pcspeaker.c \
    -I$ADL/include -I$FS/build-wasm/include -ISources/CSpeakers/include \
    $ADL/build-wasm/libADLMIDI.a $FS/build-wasm/src/libfluidsynth.a \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createEngines -sENVIRONMENT=shell \
    -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=16MB -sFILESYSTEM=1 -sDYNAMIC_EXECUTION=0 \
    "-sEXPORTED_FUNCTIONS=$(printf '_%s,' "${EXPORTS[@]}" | sed 's/,$//')" \
    -sEXPORTED_RUNTIME_METHODS=FS,HEAPU8,HEAPF32,UTF8ToString,stringToNewUTF8 \
    -o $OUT/engines.mjs
cp web/engines/engines.d.mts $OUT/engines.d.mts
emrun bash web/engines/sc55.sh
GM=ThirdParty/gearmulator
LIC=$OUT/licenses
source scripts/engine-licenses.sh
ls -l $OUT
