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

# 1. libADLMIDI (OPL2/OPL3 emulators + Windows FM driver banks), fetched at a pinned commit and built once.
ADL_COMMIT=117a2d7506ec379e0f26732f010082908bb83965
if [[ ! -d $ADL ]]; then
    git init -q $ADL
    git -C $ADL remote add origin https://github.com/Wohlstand/libADLMIDI.git
    git -C $ADL fetch -q --depth 1 origin $ADL_COMMIT
    git -C $ADL checkout -q FETCH_HEAD
fi
if [[ ! -f $ADL/build/libADLMIDI.a ]]; then
    cmake -S $ADL -B $ADL/build -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0 \
        -DlibADLMIDI_STATIC=ON -DlibADLMIDI_SHARED=OFF \
        -DUSE_NUKED_EMULATOR=ON -DUSE_MAME_EMULATOR=ON -DUSE_YMFM_EMULATOR=ON
    cmake --build $ADL/build -j8 --target ADLMIDI_static
fi

# 2. FluidSynth (the Windows 98 engine), fetched at a pinned release and built once as a static
#    library with only the synth: no audio or MIDI drivers, no glib, nothing outside macOS itself.
FS=ThirdParty/fluidsynth
FS_COMMIT=3ede3f7c8ffc5d16e5d28f416cbfd71f3ad2b814   # v2.5.7
if [[ ! -d $FS ]]; then
    git init -q $FS
    git -C $FS remote add origin https://github.com/FluidSynth/fluidsynth.git
    git -C $FS fetch -q --depth 1 origin $FS_COMMIT
    git -C $FS checkout -q FETCH_HEAD
fi
if [[ ! -f $FS/build/src/libfluidsynth.a ]]; then
    cmake -S $FS -B $FS/build -DCMAKE_BUILD_TYPE=Release -DCMAKE_OSX_DEPLOYMENT_TARGET=14.0 \
        -DBUILD_SHARED_LIBS=OFF -Dosal=cpp11 -Denable-framework=OFF -Denable-threads=ON \
        -Denable-native-dls=ON -Denable-libinstpatch=OFF -Denable-libsndfile=OFF -Denable-aufile=OFF \
        -Denable-coreaudio=OFF -Denable-coremidi=OFF -Denable-portaudio=OFF -Denable-sdl3=OFF \
        -Denable-jack=OFF -Denable-pulseaudio=OFF -Denable-pipewire=OFF -Denable-alsa=OFF -Denable-oss=OFF \
        -Denable-midishare=OFF -Denable-dbus=OFF -Denable-readline=OFF -Denable-ladspa=OFF \
        -Denable-network=OFF -Denable-ipv6=OFF -Denable-openmp=OFF -Denable-systemd=OFF
    cmake --build $FS/build -j8 --target libfluidsynth
    # The generated fluidsynth.h includes "fluidsynth/*.h" next to itself; put the public headers there.
    cp $FS/include/fluidsynth/*.h $FS/build/include/fluidsynth/
fi

# 3. Swift build.
swift build -c release
BIN=.build/release/RetroMIDI

# 4. Bundle.
APP=build/RetroMIDI.app
rm -rf $APP
mkdir -p $APP/Contents/MacOS $APP/Contents/Resources
cp $BIN $APP/Contents/MacOS/RetroMIDI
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

# 5. Sign ad-hoc with a stable requirement (no certificate needed; see knowledge-base
#    docs/macos-apps-without-xcode.md).
xattr -cr $APP
codesign --force --sign - --timestamp=none \
    --requirements "=designated => identifier \"$APP_ID\"" $APP
codesign --verify --strict $APP
print "Built $APP (version $VERSION, build $BUILD_NUMBER)"

# 6. Release packages.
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

# 7. Optional install.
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
