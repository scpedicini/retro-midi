// swift-tools-version:5.10
import PackageDescription
import Foundation

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().path

let package = Package(
    name: "RetroMIDI",
    platforms: [.macOS(.v14)],
    targets: [
        // libADLMIDI, FluidSynth and 88emu (gearmulator), fetched and built as static libraries by build.sh into ThirdParty/.
        .systemLibrary(name: "CEngines", path: "Sources/CEngines"),
        // The cheap-speakers filter, shared with the web version. No fused multiply-adds, so both
        // builds produce the same samples.
        .target(name: "CSpeakers", path: "Sources/CSpeakers", exclude: ["LICENSE-musl.txt"],
                cSettings: [.unsafeFlags(["-ffp-contract=off"])]),
        .executableTarget(
            name: "RetroMIDI",
            dependencies: ["CEngines", "CSpeakers"],
            path: "Sources/RetroMIDI",
            linkerSettings: [
                .unsafeFlags(["-L\(root)/ThirdParty/libADLMIDI/build", "-L\(root)/ThirdParty/fluidsynth/build/src",
                              "-L\(root)/ThirdParty/gearmulator/build-mac/source/ronaldo/88emu/88lib"]),
                .linkedLibrary("ADLMIDI"),
                .linkedLibrary("fluidsynth"),
                .linkedLibrary("88emu"),
                .linkedLibrary("c++"),
            ]
        ),
    ]
)
