#!/bin/zsh
# Builds RetroMIDI.app. Usage: ./build.sh [--install | --release]
#   --install  copies the app to ~/Applications
#   --release  also packages dist/RetroMIDI-<version>.dmg and .zip plus SHA256SUMS.txt
# The version is $RETROMIDI_VERSION if set, else the vX.Y.Z tag on HEAD, else 0.0.0 (a development build).
set -euo pipefail
cd "${0:A:h}"

APP_ID="io.github.scpedicini.retromidi"
MODE="${1:-}"
if [[ -n $MODE && $MODE != --install && $MODE != --release ]]; then
    print -u2 "Usage: ./build.sh [--install | --release]"; exit 1
fi

VERSION="${RETROMIDI_VERSION:-}"
if [[ -z $VERSION ]]; then
    VERSION=$(git describe --tags --exact-match --match 'v[0-9]*' HEAD 2>/dev/null || echo v0.0.0)
fi
VERSION="${VERSION#v}"
if [[ ! $VERSION =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]]; then
    print -u2 "Version must look like 1.2.3 (got '$VERSION')"; exit 1
fi
ADL=ThirdParty/libADLMIDI

# 0. Prerequisites (see README "Build on a fresh Mac").
missing=()
for tool in git cmake swift; do
    command -v $tool >/dev/null || missing+=$tool
done
if (( $#missing )); then
    print -u2 "Missing: $missing. Run: xcode-select --install; brew install cmake swiftly"; exit 1
fi

# 1. libADLMIDI (OPL2/OPL3 emulators + Windows FM driver banks), built once per pinned commit.
scripts/fetch-deps.sh   # both libraries, at the commits pinned there
source scripts/adlmidi-source.sh
ADL_OPTS=(-DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0
    -DlibADLMIDI_STATIC=ON -DlibADLMIDI_SHARED=OFF
    -DUSE_NUKED_EMULATOR=ON -DUSE_MAME_EMULATOR=ON -DUSE_YMFM_EMULATOR=ON)
ADL_ID="$ADL_ID ${ADL_OPTS[*]}"
# A library is rebuilt from scratch when its sources or options change (recorded in build/config).
stale() { [[ ! -f $2 || "$(cat $1/config 2>/dev/null)" != "$3" ]]; }
if stale $ADL/build $ADL/build/libADLMIDI.a "$ADL_ID"; then
    rm -rf $ADL/build
    prepare_adlmidi_source $ADL/build/patched
    cmake -S $ADL/build/patched -B $ADL/build "${ADL_OPTS[@]}"
    cmake --build $ADL/build -j8 --target ADLMIDI_static
    print -r -- "$ADL_ID" > $ADL/build/config
fi

# 2. FluidSynth (the Windows 98 engine), built once per pinned release as a static library with
#    only the synth: no audio or MIDI drivers, no glib, nothing outside macOS itself.
FS=ThirdParty/fluidsynth
FS_COMMIT=$(git -C $FS rev-parse HEAD)
# -ffp-contract=off: no fused multiply-adds, so the output matches the web build (WebAssembly has
# none) bit for bit. With them the two sound the same but drift apart numerically.
FS_OPTS=(-DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0
    -DCMAKE_C_FLAGS=-ffp-contract=off -DCMAKE_CXX_FLAGS=-ffp-contract=off
    -DBUILD_SHARED_LIBS=OFF -Dosal=cpp11 -Denable-framework=OFF -Denable-threads=ON
    -Denable-native-dls=ON -Denable-libinstpatch=OFF -Denable-libsndfile=OFF -Denable-aufile=OFF
    -Denable-coreaudio=OFF -Denable-coremidi=OFF -Denable-portaudio=OFF -Denable-sdl3=OFF
    -Denable-jack=OFF -Denable-pulseaudio=OFF -Denable-pipewire=OFF -Denable-alsa=OFF -Denable-oss=OFF
    -Denable-midishare=OFF -Denable-dbus=OFF -Denable-readline=OFF -Denable-ladspa=OFF
    -Denable-network=OFF -Denable-ipv6=OFF -Denable-openmp=OFF -Denable-systemd=OFF)
if stale $FS/build $FS/build/src/libfluidsynth.a "$FS_COMMIT ${FS_OPTS[*]}"; then
    rm -rf $FS/build
    cmake -S $FS -B $FS/build "${FS_OPTS[@]}"
    cmake --build $FS/build -j8 --target libfluidsynth
    # The generated fluidsynth.h includes "fluidsynth/*.h" next to itself; put the public headers there.
    cp $FS/include/fluidsynth/*.h $FS/build/include/fluidsynth/
    print -r -- "$FS_COMMIT ${FS_OPTS[*]}" > $FS/build/config
fi

# 3. 88emu (the Roland Sound Canvas mode), from gearmulator, as one static library (lib88emu.a)
#    behind its C interface. Every other gearmulator synth is off, and so are its plugins.
#    Custom build type: gearmulator's Release adds -Ofast (fast math) and -flto, which would make the
#    output depend on the compiler's choices and keep the web build from matching it. With plain
#    -O3 it renders the SC-55 about 7x faster than real time on an M1 Max.
GM=ThirdParty/gearmulator
GM_COMMIT=$(git -C $GM rev-parse HEAD)
GM_FLAGS="-O3 -DNDEBUG -ffp-contract=off"
GM_OPTS=(-G "Unix Makefiles" -DCMAKE_BUILD_TYPE=Deterministic -DCHIPS_FORCE_NO_JIT=ON -DCMAKE_EXPORT_COMPILE_COMMANDS=ON -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0
    "-DCMAKE_C_FLAGS=$GM_FLAGS" "-DCMAKE_CXX_FLAGS=$GM_FLAGS" -DBUILD_TESTING=OFF
    -Dgearmulator_BUILD_JUCEPLUGIN=OFF -Dgearmulator_BUILD_JUCEPLUGIN_CLAP=OFF -Dgearmulator_BUILD_INSTALLER=OFF
    -Dgearmulator_SYNTH_88EMU=ON -Dgearmulator_SYNTH_OSIRUS=OFF -Dgearmulator_SYNTH_OSTIRUS=OFF
    -Dgearmulator_SYNTH_VAVRA=OFF -Dgearmulator_SYNTH_XENIA=OFF -Dgearmulator_SYNTH_NODALRED2X=OFF
    -Dgearmulator_SYNTH_JE8086=OFF -Dgearmulator_SYNTH_SXX330=OFF -Dgearmulator_SYNTH_OL3S=OFF
    -Dgearmulator_SYNTH_CANDYVERB=OFF -Dgearmulator_SYNTH_DIGISPACE=OFF -Dgearmulator_SYNTH_JADE=OFF
    -Dgearmulator_COMPONENT_DSPBRIDGE=OFF)
GM_LIB=$GM/build-mac/source/ronaldo/88emu/88lib/lib88emu.a
# Rebuilt from scratch when the commit, a submodule's commit or the options change.
GM_ID="$GM_COMMIT $(git -C $GM submodule status --recursive | shasum | cut -c1-12) ${GM_OPTS[*]}"
if stale $GM/build-mac $GM_LIB "$GM_ID"; then
    rm -rf $GM/build-mac
    cmake -S $GM -B $GM/build-mac "${GM_OPTS[@]}" > $GM/configure-mac.log
    if grep -Eq -- '-Ofast|-ffast-math|-flto' $GM/build-mac/compile_commands.json; then
        print -u2 "Unexpected floating-point or link optimizations in 88emu"
        exit 1
    fi
    # libtool warns about object files with the same name in two of the merged archives; it keeps both.
    cmake --build $GM/build-mac -j8 --target 88emu_bundle  > $GM/build-mac/build.log
    [[ -f $GM_LIB ]] || { print -u2 "Building lib88emu.a failed"; exit 1 }
    print -r -- "$GM_ID" > $GM/build-mac/config
fi

# 4. Swift build.
# SwiftPM doesn't notice when a library above changes, so always relink (about a second).
rm -f .build/release/RetroMIDI
swift build -c release
BIN=.build/release/RetroMIDI

# 5. Bundle.
APP=build/RetroMIDI.app
rm -rf $APP
mkdir -p $APP/Contents/MacOS $APP/Contents/Resources
cp $BIN $APP/Contents/MacOS/RetroMIDI
cp assets/glyphs.txt $APP/Contents/Resources/glyphs.txt   # the bitmap font (see GlyphAtlas)
rm -rf build/RetroMIDI.iconset
$BIN --iconset build/RetroMIDI.iconset >/dev/null
iconutil -c icns build/RetroMIDI.iconset -o $APP/Contents/Resources/AppIcon.icns
BUILD_NUMBER=$(git rev-list --count HEAD 2>/dev/null || echo 1)
cat > $APP/Contents/Info.plist <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleExecutable</key><string>RetroMIDI</string>
    <key>CFBundleIdentifier</key><string>$APP_ID</string>
    <key>CFBundleName</key><string>RetroMIDI</string>
    <key>CFBundleDisplayName</key><string>RetroMIDI</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>$VERSION</string>
    <key>CFBundleVersion</key><string>$BUILD_NUMBER</string>
    <key>CFBundleIconFile</key><string>AppIcon</string>
    <key>LSMinimumSystemVersion</key><string>14.0</string>
    <key>NSHighResolutionCapable</key><true/>
    <key>CFBundleDocumentTypes</key>
    <array>
        <dict>
            <key>CFBundleTypeName</key><string>MIDI File</string>
            <key>CFBundleTypeRole</key><string>Viewer</string>
            <key>LSHandlerRank</key><string>Alternate</string>
            <key>LSItemContentTypes</key><array><string>public.midi-audio</string></array>
            <key>CFBundleTypeExtensions</key><array><string>mid</string><string>midi</string><string>rmi</string><string>kar</string></array>
        </dict>
    </array>
</dict>
</plist>
PLIST
plutil -lint $APP/Contents/Info.plist >/dev/null

# Licenses of everything compiled in (GPL/LGPL/MIT/BSD all require the notices to travel with the binary).
LIC=$APP/Contents/Resources/Licenses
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

# 6. Sign ad-hoc with a stable requirement (no certificate needed; see knowledge-base
#    docs/macos-apps-without-xcode.md).
xattr -cr $APP
codesign --force --sign - --timestamp=none \
    --requirements "=designated => identifier \"$APP_ID\"" $APP
codesign --verify --strict $APP
print "Built $APP (version $VERSION, build $BUILD_NUMBER)"

# 7. Release packages.
if [[ $MODE == --release ]]; then
    DIST=dist
    rm -rf $DIST build/dmg
    mkdir -p $DIST build/dmg
    ditto $APP build/dmg/RetroMIDI.app
    ln -s /Applications build/dmg/Applications
    # hdiutil sometimes fails with "Resource busy" on CI machines; a retry clears it.
    for attempt in 1 2 3; do
        hdiutil create -quiet -volname "RetroMIDI $VERSION" -srcfolder build/dmg -ov -format UDZO \
            $DIST/RetroMIDI-$VERSION.dmg && break
        (( attempt == 3 )) && { print -u2 "hdiutil failed"; exit 1 }
        sleep 5
    done
    ditto -c -k --keepParent $APP $DIST/RetroMIDI-$VERSION.zip
    (cd $DIST && shasum -a 256 RetroMIDI-$VERSION.dmg RetroMIDI-$VERSION.zip > SHA256SUMS.txt)
    rm -rf build/dmg
    print "Packaged:"; ls -la $DIST
fi

# 8. Optional install.
if [[ $MODE == --install ]]; then
    DEST=~/Applications/RetroMIDI.app
    mkdir -p ~/Applications
    osascript -e "tell application id \"$APP_ID\" to quit" 2>/dev/null || true
    rm -rf ~/Applications/.RetroMIDI.app.installing
    ditto $APP ~/Applications/.RetroMIDI.app.installing
    [[ -d $DEST ]] && mv $DEST ~/Applications/.RetroMIDI.app.previous
    if mv ~/Applications/.RetroMIDI.app.installing $DEST; then
        rm -rf ~/Applications/.RetroMIDI.app.previous
    else
        [[ -d ~/Applications/.RetroMIDI.app.previous ]] && mv ~/Applications/.RetroMIDI.app.previous $DEST
        print -u2 "Install failed"; exit 1
    fi
    /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f $DEST
    print "Installed $DEST"
fi
