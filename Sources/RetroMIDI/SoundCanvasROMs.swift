import Foundation
import CryptoKit
import CEngines

/// The Roland SC-55 (firmware 1.21) ROM set the Sound Canvas mode runs. Like GM.SF2, the user locates
/// it once and RetroMIDI keeps its own copy. Files are recognised by their contents, never by name.
enum SoundCanvasROMs {
    struct ROM {
        let name: String     // 88emu's standard name, which the copy is saved under
        let size: Int
        let sha256: String
        let what: String
    }

    /// Every file matches 88emu's registry of known dumps (88lib/rom/romSignatures.h, by MD5).
    static let required: [ROM] = [
        ROM(name: "sc55mk1_internal.bin", size: 32_768,
            sha256: "7e1bacd1d7c62ed66e465ba05597dcd60dfc13fc23de0287fdbce6cf906c6544", what: "H8/532 mask ROM (R15199778)"),
        ROM(name: "sc55mk1_program.bin", size: 262_144,
            sha256: "effc6132d68f7e300aaef915ccdd08aba93606c22d23e580daf9ea6617913af1", what: "firmware 1.21 (R15209363)"),
        ROM(name: "sc55mk1_wave0.bin", size: 1_048_576,
            sha256: "5655509a531804f97ea2d7ef05b8fec20ebf46216b389a84c44169257a4d2007", what: "wave ROM A (R15209276)"),
        ROM(name: "sc55mk1_wave1.bin", size: 1_048_576,
            sha256: "c655b159792d999b90df9e4fa782cf56411ba1eaa0bb3ac2bdaf09e1391006b1", what: "wave ROM B (R15209277)"),
        ROM(name: "sc55mk1_wave2.bin", size: 1_048_576,
            sha256: "334b2d16be3c2362210fdbec1c866ad58badeb0f84fd9bf5d0ac599baf077cc2", what: "wave ROM C (R15209281)"),
    ]

    static let missingMessage = "Roland Sound Canvas needs its ROMs: use File > Locate Sound Canvas ROMs..."

    /// Where the adopted copy lives.
    static var storeFolder: URL {
        SoundFontLocator.storeFolder.appendingPathComponent("sc55", isDirectory: true)
    }

    /// Set by `--roms <folder>`: use this folder instead of the adopted copy.
    static var override: String?

    private static let lock = NSLock()
    private static var session: URL?

    // Every valid replacement has identical bytes. Give all contexts an immutable
    // snapshot, so installation never modifies the emulator's process-wide path.
    static func prepare() throws {
        lock.lock()
        defer { lock.unlock() }
        guard session == nil else { return }
        guard let folder else { throw EngineError.failed(missingMessage) }
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try adopt([URL(fileURLWithPath: folder)], into: path)
        guard emu88_set_rom_path(path.path) == EMU88_RC_OK else {
            try? FileManager.default.removeItem(at: path)
            throw EngineError.failed("Could not set the Sound Canvas ROM path")
        }
        session = path
        atexit { if let dir = SoundCanvasROMs.session { try? FileManager.default.removeItem(at: dir) } }
    }

    /// The folder holding all five files, or nil. Checks names and sizes only: the contents were
    /// checked when the files were adopted (prepare verifies all hashes before boot).
    static var folder: String? {
        let fm = FileManager.default
        if let override {
            return fm.fileExists(atPath: override) ? override : nil
        }
        let dir = storeFolder
        for rom in required {
            let path = dir.appendingPathComponent(rom.name).path
            guard let size = (try? fm.attributesOfItem(atPath: path))?[.size] as? NSNumber,
                  size.intValue == rom.size else { return nil }
        }
        return dir.path
    }

    static var installed: Bool { folder != nil }

    /// Finds the five ROMs among `urls` (zip files, folders searched with their subfolders, or the
    /// files themselves), checks them and copies them into `storeFolder`, replacing any earlier set.
    /// Throws, listing what is missing, if any of the five isn't there.
    static func adopt(_ urls: [URL], into storeFolder: URL = storeFolder) throws {
        let fm = FileManager.default
        let scratch = fm.temporaryDirectory.appendingPathComponent("RetroMIDI-roms-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: scratch) }

        var candidates: [URL] = []
        for (i, url) in urls.enumerated() {
            var isDir: ObjCBool = false
            guard fm.fileExists(atPath: url.path, isDirectory: &isDir) else { continue }
            if isDir.boolValue {
                candidates += files(in: url)
            } else if url.pathExtension.lowercased() == "zip" {
                let dest = scratch.appendingPathComponent("\(i)", isDirectory: true)
                try fm.createDirectory(at: dest, withIntermediateDirectories: true)
                try unzip(url, into: dest)
                candidates += files(in: dest)
            } else {
                candidates.append(url)
            }
        }

        var found: [String: Data] = [:]   // ROM name -> file
        let sizes = Set(required.map(\.size))
        for file in candidates where found.count < required.count {
            guard let size = (try? fm.attributesOfItem(atPath: file.path))?[.size] as? NSNumber,
                  sizes.contains(size.intValue),
                  let data = try? Data(contentsOf: file) else { continue }
            let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
            if let rom = required.first(where: { $0.sha256 == digest }), found[rom.name] == nil {
                found[rom.name] = data
            }
        }
        let missing = required.filter { found[$0.name] == nil }
        if !missing.isEmpty {
            let list = missing.map { "\($0.what), \($0.size / 1024) KB" }.joined(separator: "; ")
            throw EngineError.failed(missing.count == required.count
                ? "No Roland SC-55 v1.21 ROMs found there"
                : "Missing SC-55 v1.21 ROMs: \(list)")
        }

        // Copy into a staging folder beside the store, then swap it in, so a half-finished copy
        // is never what the emulator loads.
        let parent = storeFolder.deletingLastPathComponent()
        try fm.createDirectory(at: parent, withIntermediateDirectories: true)
        let staging = parent.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? fm.removeItem(at: staging) }
        try fm.createDirectory(at: staging, withIntermediateDirectories: true)
        for rom in required {
            try found[rom.name]!.write(to: staging.appendingPathComponent(rom.name))
        }
        if fm.fileExists(atPath: storeFolder.path) {
            _ = try fm.replaceItemAt(storeFolder, withItemAt: staging)
        } else {
            try fm.moveItem(at: staging, to: storeFolder)
        }
    }

    private static func files(in dir: URL) -> [URL] {
        guard let e = FileManager.default.enumerator(at: dir, includingPropertiesForKeys: [.isRegularFileKey]) else { return [] }
        return e.compactMap { $0 as? URL }.filter { (try? $0.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true }
    }

    private static func unzip(_ zip: URL, into dir: URL) throws {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
        p.arguments = ["-x", "-k", zip.path, dir.path]
        p.standardOutput = FileHandle.nullDevice
        p.standardError = FileHandle.nullDevice
        try p.run()
        p.waitUntilExit()
        if p.terminationStatus != 0 { throw EngineError.failed("Can't unpack \(zip.lastPathComponent)") }
    }
}
