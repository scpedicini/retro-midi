import Foundation

enum CanvasChecks {
    static func check(_ condition: Bool, _ message: String) throws {
        if !condition { throw EngineError.failed("Sound Canvas test failed: " + message) }
    }

    static func sequencer() throws {
        let first: [UInt8] = [
            0, 0xf0, 3, 0x41, 0x10, 0x42, 0, 0xf7, 7, 0x12, 0x40, 0, 0x7f, 0, 0x41, 0xf7,
            0, 0xf7, 3, 0xc1, 10, 0xf8, 0, 0xf7, 4, 0xf0, 1, 2, 0xf7,
            0, 0xb0, 0, 1, 0, 0xc0, 10, 0, 0xb0, 0, 2,
            0, 0xb0, 7, 50, 0, 0xb0, 121, 0,
            0, 0xb0, 99, 1, 0, 0xb0, 98, 2, 0, 0xb0, 6, 3,
            0, 0xb0, 101, 0, 0, 0xb0, 100, 0, 0, 0x90, 64, 100,
            96, 0xff, 81, 3, 0x0f, 0x42, 0x40, 96, 0xb0, 6, 2, 96, 0xff, 47, 0]
        var data: [UInt8] = Array("MThd".utf8) + [0,0,0,6,0,1,0,2,0,96]
        for track in [first, [0, 0xc1, 1, 0, 0xff, 47, 0]] {
            data += Array("MTrk".utf8) + [0,0,0,UInt8(track.count)] + track
        }
        let score = try CanvasScore(MIDIFile(data: Data(data)), mapper: .all)
        let expected: [[UInt8]] = [
            CanvasScore.reset, [0xf7, 0xc1, 10, 0xf8], [0xf7, 0xf0, 1, 2, 0xf7],
            [0xb0,0,1], [0xc0,10], [0xb0,0,2], [0xb0,7,50], [0xb0,121,0],
            [0xb0,99,1], [0xb0,98,2], [0xb0,6,3], [0xb0,101,0], [0xb0,100,0], [0xc1,1]]
        try check(score.chase(before: score.events.count - 1).map(\.bytes) == expected, "chase or wire order")
        try check(score.events.last?.frame == 66150 && score.end == 110250, "tempo map and EOT")
        try check(score.events.last?.bytes == [0xb0, 6, 2], "target data entry")
        // Repeated mixer snapshots on section boundaries must not queue ahead of drums.
        // A changed value, a different channel or a reset must still reach the synth.
        let mixer: [UInt8] = [
            0, 0xb0, 7, 90, 0, 0xb1, 7, 90, 96, 0xb0, 7, 90, 0, 0xb1, 7, 90,
            0, 0x99, 49, 112, 0, 0xb0, 7, 80, 0, 0xb0, 121, 0, 0, 0xb0, 7, 80,
            0, 0xff, 47, 0]
        var header: [UInt8] = Array("MThd".utf8) + [0,0,0,6,0,0,0,1,0,96]
        header += Array("MTrk".utf8) + [0,0,0,UInt8(mixer.count)] + mixer
        let burst = try CanvasScore(MIDIFile(data: Data(header)), mapper: .all)
        try check(burst.events.filter { $0.frame == 22050 }.map(\.bytes) == [
            [0x99, 49, 112], [0xb0, 7, 80], [0xb0, 121, 0], [0xb0, 7, 80]
        ] && burst.events.count == 6, "mixer snapshot before crash")
        print("Sound Canvas sequencing passed")
    }

    static func samples(_ renderer: CanvasRenderer, block: Int, limit: Int = 441000) -> [Float] {
        var left = [Float](repeating: 0, count: block), right = left
        var result: [Float] = []
        while result.count < limit * 2 {
            let n = renderer.render(&left, &right, frames: min(block, limit - result.count / 2))
            if n == 0 { break }
            for i in 0..<n {
                result.append(left[i])
                result.append(right[i])
            }
        }
        return result
    }

    static func offline(_ directory: URL) throws {
        func score(_ name: String) throws -> CanvasScore {
            let data = try Data(contentsOf: directory.appendingPathComponent(name + ".mid"))
            return try CanvasScore(MIDIFile(data: data), mapper: .all)
        }
        // Exercise the same install and replacement code as the file picker
        // without modifying the test user's Application Support directory.
        guard let source = SoundCanvasROMs.folder else { throw EngineError.failed(SoundCanvasROMs.missingMessage) }
        let installed = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: installed) }
        try SoundCanvasROMs.adopt([URL(fileURLWithPath: source)], into: installed)
        let installedFiles = try FileManager.default.contentsOfDirectory(at: installed, includingPropertiesForKeys: nil)
        try check(installedFiles.count == 5, "ROM staging")
        try SoundCanvasROMs.adopt(installedFiles, into: installed)
        SoundCanvasROMs.override = installed.path
        let gs = try score("gs/setup")
        let setup = gs.chase(before: gs.events.count).map(\.bytes)
        try check(setup.starts(with: [
            CanvasScore.reset,
            [0xf0,0x41,0x10,0x42,0x12,0x40,0x10,0x19,0x3c,0x5b,0xf7],
            [0xb0,7,100],
        ]), "part volume and CC7 order")
        let scale = try score("scale")
        let snare = try score("snare")
        let reference = try samples(CanvasRenderer(score: gs, device: CanvasDevice()), block: 128)
        try check(reference == samples(CanvasRenderer(score: gs, device: try CanvasDevice()), block: 4096), "block parity")
        try check(reference.contains { abs($0) > 0.01 }, "silent output")
        try check(abs(reference.reduce(0.0) { $0 + Double($1) } / Double(reference.count)) < 0.001, "DC offset")
        let silent = try samples(CanvasRenderer(score: snare, device: CanvasDevice()), block: 512, limit: 11025)
        try check(silent.allSatisfy { abs($0) < 0.001 }, "fresh device rest")
        let held = try samples(CanvasRenderer(score: gs, device: CanvasDevice(), start: 16000), block: 512, limit: 4096)
        try check(held.allSatisfy { abs($0) < 0.001 }, "held note retriggered")
        let device = try CanvasDevice()
        for _ in 0..<2 {
            _ = samples(CanvasRenderer(score: scale, device: device), block: 512, limit: 81585)
            let start = ProcessInfo.processInfo.systemUptime
            let next = CanvasRenderer(score: snare, device: device)
            let latency = ProcessInfo.processInfo.systemUptime - start
            let rest = samples(next, block: 512, limit: 11025)
            let peak = rest.map(abs).max() ?? 1
            print("Fallback", latency, "s, opening rest peak", peak)
            try check(peak < 0.001 && latency < 0.25, "restart")
        }
        let backward = try CanvasRenderer(score: score("default-program"), device: CanvasDevice())
        let attack = samples(backward, block: 512, limit: 11025)
        _ = samples(backward, block: 512)
        backward.seek(to: 0)
        let replay = samples(backward, block: 512, limit: 11025)
        func rms(_ samples: [Float]) -> Float {
            sqrt(samples.reduce(Float(0)) { $0 + $1 * $1 } / Float(samples.count))
        }
        try check(abs(20 * log10(rms(attack) / rms(replay))) < 1, "default program after seek")
        // Keep a volume write across Reset All Controllers. Compare with a
        // control take at the same seek point, with only CC121 omitted.
        func afterReset(_ reset: Bool) throws -> Float {
            var track: [UInt8] = [0, 0xb0, 7, 50]
            if reset { track += [0, 0xb0, 121, 0] }
            track += [96, 0x90, 60, 100, 96, 0xff, 47, 0]
            var data: [UInt8] = Array("MThd".utf8) + [0,0,0,6,0,0,0,1,0,96]
            data += Array("MTrk".utf8) + [0,0,0,UInt8(track.count)] + track
            let test = try CanvasScore(MIDIFile(data: Data(data)), mapper: .all)
            let renderer = try CanvasRenderer(score: test, device: CanvasDevice(), start: 22050)
            return rms(samples(renderer, block: 512, limit: 11025))
        }
        let ratio = try afterReset(true) / afterReset(false)
        try check(abs(20 * log10(ratio)) < 1, "CC121 lost volume")
        print("Sound Canvas offline checks passed")
    }

    static func measure(_ paths: [String]) throws {
        for path in paths {
            let midi = try MIDIFile(data: Data(contentsOf: URL(fileURLWithPath: path)))
            let score = try CanvasScore(midi, mapper: midi.resolve(.auto, for: .soundCanvas))
            let renderer = try CanvasRenderer(score: score, device: CanvasDevice())
            var l = [Float](repeating: 0, count: 4096), r = l
            var speakers = SpeakerSim(sampleRate: 44100)
            var peaks: [Float] = [0, 0]
            var clips = [0, 0]
            var energy = 0.0, count = 0
            while true {
                let n = renderer.render(&l, &r, frames: 4096)
                if n == 0 { break }
                count += n * 2
                for i in 0..<n {
                    l[i] *= Profile.soundCanvas.maxGain
                    r[i] *= Profile.soundCanvas.maxGain
                }
                for mode in 0...1 {
                    if mode == 1 { speakers.process(&l, &r, frames: n) }
                    for channel in [l, r] {
                        for value in channel.prefix(n) {
                            peaks[mode] = max(peaks[mode], abs(value))
                            if abs(value) > 1 { clips[mode] += 1 }
                            if mode == 0 { energy += Double(value * value) }
                        }
                    }
                }
            }
            print(path, "direct/speakers peaks", peaks, "clips", clips, "direct RMS", sqrt(energy / Double(count)))
        }
    }

    static func live(_ url: URL, seconds: Double) throws {
        let model = PlayerModel()
        model.savesSettings = false
        model.muteForTest()
        model.previewSettings(profile: .soundCanvas, mapper: .auto, cheapSpeakers: false)
        func wait(_ interval: Double) {
            let deadline = Date().addingTimeInterval(interval)
            while Date() < deadline {
                RunLoop.main.run(until: Date().addingTimeInterval(0.01))
                model.tick()
            }
        }
        func audible() throws -> CanvasSession {
            for _ in 0..<500 {
                if let session = model.canvasSession, session.audibleDelay != nil { return session }
                wait(0.01)
            }
            throw EngineError.failed(model.statusText ?? "No audible Sound Canvas playback")
        }
        model.warmCanvas()
        model.open(url)
        model.pause()
        model.seek(to: 0)
        wait(0.1)
        model.play()
        let initial = try audible()
        print("First audio after boot", initial.audibleDelay!)
        try check(initial.audibleDelay! < 0.05, "fresh start latency")
        model.pause()
        let frozen = model.position
        wait(0.1)
        try check(model.position == frozen, "pause")
        model.play()
        try check(model.canvasSession === initial, "resume")
        model.stop()
        model.play()
        let restarted = try audible()
        try check(restarted !== initial, "restart generation")
        print("Restart delay", restarted.audibleDelay!)
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let midi = try MIDIFile(data: Data(contentsOf: url))
        let paths = (0...2).map { folder.appendingPathComponent("export-\($0).wav") }
        func export(_ path: URL) throws {
            try Exporter.render(midi: midi, profile: .soundCanvas, mapper: midi.resolve(.auto, for: .soundCanvas),
                                cheapSpeakers: false, to: path)
        }
        try export(paths[0])
        let group = DispatchGroup()
        for path in paths.dropFirst() {
            DispatchQueue.global().async(group: group) { try? export(path) }
        }
        model.pause()
        model.setProfile(.win95)
        wait(0.1)
        model.setProfile(.soundCanvas)
        model.seek(to: 0)
        try check(model.canvasSession == nil, "paused switch spent a device")
        model.play()
        for i in 0..<10 {
            if i % 3 == 0 {
                model.setProfile(.win31)
                model.setProfile(.soundCanvas)
            }
            model.seek(to: Double(i % 3) * 0.25)
            wait(0.03)
        }
        model.open(url)
        let latest = try audible()
        try check(latest !== restarted, "new song")
        while group.wait(timeout: .now()) != .success { wait(0.02) }
        for path in paths.dropFirst() {
            try check(FileManager.default.contentsEqual(atPath: path.path, andPath: paths[0].path), "concurrent export")
        }
        print("Concurrent exports matched")
        model.open(url)
        var active = try audible()
        let end = Date().addingTimeInterval(seconds)
        var gaps = 0
        while Date() < end {
            wait(0.03)
            if model.state == .stopped {
                gaps += active.underruns
                model.play()
                active = try audible()
            }
        }
        gaps += active.underruns
        print("Playback", seconds, "seconds, underruns", gaps)
        let late = model.reportTiming()
        try check(gaps == 0 && late == 0, "audio delivery")
    }
}
