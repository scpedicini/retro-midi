#!/bin/zsh
# Builds RetroMIDI.app. Usage: ./build.sh [--install]   (--install copies it to ~/Applications)
set -euo pipefail
cd "${0:A:h}"

APP_ID="local.retromidi.app"
ADL=ThirdParty/libADLMIDI

# 0. Prerequisites (see README "Build on a fresh Mac").
missing=()
for tool in git cmake pkg-config swift; do
    command -v $tool >/dev/null || missing+=$tool
done
if (( $#missing )); then
    print -u2 "Missing: $missing. Run: xcode-select --install; brew install cmake pkgconf fluid-synth"; exit 1
fi
if ! pkg-config --exists fluidsynth; then
    print -u2 "FluidSynth is missing: brew install fluid-synth"; exit 1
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
VERSION=$(git rev-list --count HEAD 2>/dev/null || echo 1)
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
    <key>CFBundleShortVersionString</key><string>1.0</string>
    <key>CFBundleVersion</key><string>$VERSION</string>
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

# 5. Sign ad-hoc with a stable requirement (no certificate needed; see knowledge-base
#    docs/macos-apps-without-xcode.md). No hardened runtime: the app links Homebrew's FluidSynth.
xattr -cr $APP
codesign --force --sign - --timestamp=none \
    --requirements "=designated => identifier \"$APP_ID\"" $APP
codesign --verify --strict $APP
print "Built $APP"

# 6. Optional install.
if [[ "${1:-}" == "--install" ]]; then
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
