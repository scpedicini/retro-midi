// swift-tools-version:5.10
import PackageDescription
import Foundation

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().path

let package = Package(
    name: "RetroMIDI",
    platforms: [.macOS(.v14)],
    targets: [
        // libADLMIDI (built by build.sh into ThirdParty/libADLMIDI/build) and Homebrew's FluidSynth.
        .systemLibrary(name: "CEngines", path: "Sources/CEngines", pkgConfig: "fluidsynth"),
        .executableTarget(
            name: "RetroMIDI",
            dependencies: ["CEngines"],
            path: "Sources/RetroMIDI",
            linkerSettings: [
                .unsafeFlags(["-L\(root)/ThirdParty/libADLMIDI/build"]),
                .linkedLibrary("ADLMIDI"),
                .linkedLibrary("c++"),
            ]
        ),
    ]
)
