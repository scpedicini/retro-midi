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
        let gs = try score("gs/setup")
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
        print("Sound Canvas offline checks passed")
    }
}
