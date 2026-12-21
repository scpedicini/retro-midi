#!/bin/bash
set -euo pipefail
cd /src
GM=ThirdParty/gearmulator
GM_FLAGS="-O3 -DNDEBUG -ffp-contract=off -fwasm-exceptions"
GM_OPTS=(-G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Deterministic -DCHIPS_FORCE_NO_JIT=ON -DCMAKE_EXPORT_COMPILE_COMMANDS=ON
    "-DCMAKE_C_FLAGS=$GM_FLAGS" "-DCMAKE_CXX_FLAGS=$GM_FLAGS" -DBUILD_TESTING=OFF
    -Dgearmulator_BUILD_JUCEPLUGIN=OFF -Dgearmulator_BUILD_JUCEPLUGIN_CLAP=OFF -Dgearmulator_BUILD_INSTALLER=OFF
    -Dgearmulator_SYNTH_88EMU=ON -Dgearmulator_SYNTH_OSIRUS=OFF -Dgearmulator_SYNTH_OSTIRUS=OFF
    -Dgearmulator_SYNTH_VAVRA=OFF -Dgearmulator_SYNTH_XENIA=OFF -Dgearmulator_SYNTH_NODALRED2X=OFF
    -Dgearmulator_SYNTH_JE8086=OFF -Dgearmulator_SYNTH_SXX330=OFF -Dgearmulator_SYNTH_OL3S=OFF
    -Dgearmulator_SYNTH_CANDYVERB=OFF -Dgearmulator_SYNTH_DIGISPACE=OFF -Dgearmulator_SYNTH_JADE=OFF
    -Dgearmulator_COMPONENT_DSPBRIDGE=OFF)
emcmake cmake -S $GM -B $GM/build-wasm "${GM_OPTS[@]}"
cmake --build $GM/build-wasm -j6 --target 88lib
if grep -Eq -- '-Ofast|-ffast-math|-flto' "$GM/build-wasm/compile_commands.json"; then
    echo 'Unexpected optimization flags in 88emu' >&2
    exit 1
fi
exports=(malloc free rm_dc_filter emu88_set_rom_path emu88_create_context emu88_select_device
    emu88_set_stereo_output_samplerate emu88_open_synth emu88_render_float emu88_play_msg
    emu88_play_sysex emu88_parse_stream emu88_free_context)
out=web/engines/dist
emcc -O3 -ffp-contract=off -fwasm-exceptions -ISources/CSpeakers/include -c Sources/CSpeakers/canvas.c -o /tmp/canvas.o
mapfile -d '' -t archives < <(find "$GM/build-wasm" -name '*.a' -print0 | sort -z)
em++ -O3 -fwasm-exceptions -sALLOW_MEMORY_GROWTH -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=shell \
    -sDYNAMIC_EXECUTION=0 -sEXPORTED_RUNTIME_METHODS=FS,HEAPF32,HEAPU8,stringToNewUTF8 \
    "-sEXPORTED_FUNCTIONS=$(printf '_%s,' "${exports[@]}" | sed 's/,$//')" \
    -o "$out/sc55.mjs" /tmp/canvas.o -Wl,--start-group "${archives[@]}" -Wl,--end-group
