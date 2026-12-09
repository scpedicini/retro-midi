// swift-tools-version:5.10
import PackageDescription
import Foundation

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().path

let package = Package(
    name: "RetroMIDI",
    platforms: [.macOS(.v14)],
    targets: [
        // libADLMIDI and FluidSynth, both fetched and built as static libraries by build.sh into ThirdParty/.
        .systemLibrary(name: "CEngines", path: "Sources/CEngines"),
        .executableTarget(
            name: "RetroMIDI",
            dependencies: ["CEngines"],
            path: "Sources/RetroMIDI",
            linkerSettings: [
                .unsafeFlags(["-L\(root)/ThirdParty/libADLMIDI/build", "-L\(root)/ThirdParty/fluidsynth/build/src"]),
                .linkedLibrary("ADLMIDI"),
                .linkedLibrary("fluidsynth"),
                .linkedLibrary("c++"),
            ]
        ),
    ]
)
