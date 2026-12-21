# Sourced from both builds with LIC, ADL, FS and GM set.
mkdir -p $LIC
cp LICENSE $LIC/RetroMIDI-GPL-3.0.txt
cp $ADL/LICENSE.txt $LIC/libADLMIDI-GPL-3.0.txt
cp $ADL/LICENSE.LGPL-2.1.txt $LIC/libADLMIDI-LGPL-2.1.txt
sed -n '/^# License/,/^## /p' $ADL/README.md | sed '$d' > $LIC/libADLMIDI-license-summary.md
cp $ADL/src/chips/ymfm/LICENSE $LIC/ymfm-BSD-3-Clause.txt
cp $ADL/fm_banks_new/LICENSE-TheFatMan.txt $LIC/TheFatMan-FM-patches-MIT.txt
cp $FS/LICENSE $LIC/FluidSynth-LGPL-2.1.txt
cp Sources/CSpeakers/LICENSE-musl.txt $LIC/musl-MIT.txt
# lib88emu.a: gearmulator and dsp56300 (GPL-3), the SC-55 sound chip from Nuked-SC55 (GPL-2.0 or
# later, credited in its source), libresample (LGPL-2.1 or BSD) and asmjit (zlib).
cp $GM/LICENSE.md $LIC/gearmulator-88emu-GPL-3.0.md
cp $GM/source/cpu/dsp56300/source/asmjit/LICENSE.md $LIC/asmjit-Zlib.md
cp $GM/source/3rdparty/libresample/LICENSE-LGPL.txt $LIC/libresample-LGPL-2.1.txt
cp $GM/source/3rdparty/libresample/LICENSE-BSD.txt $LIC/libresample-BSD.txt
sed -n '1,/\*\//p' $GM/source/ronaldo/custom_chips/gp/gp.cpp > $LIC/Nuked-SC55-notice.txt

sed -n '1,/\*\//p' $GM/source/ronaldo/custom_chips/la32/la32.cpp > $LIC/Nuked-MT32-notice.txt
sed -n '1,/\*\//p' $GM/source/ronaldo/custom_chips/mt32reverb/mt32reverb.cpp > $LIC/mt32reverb-notice.txt
sed -n '1,/\*\//p' $GM/source/framework/synthLib/midi/rcpDecoder.cpp > $LIC/rcm2smf-MIT.txt
# Same BSD-3 terms, with the resampler's copyright holder.
sed 's/2021, Aaron Giles/Olivier Galibert/' $ADL/src/chips/ymfm/LICENSE > $LIC/MAME-resampler-BSD-3-Clause.txt
