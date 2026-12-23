import Foundation

enum MIDIError: Error, CustomStringConvertible {
    case notMIDI
    case badEvent(offset: Int)

    var description: String {
        switch self {
        case .notMIDI: return "not a Standard MIDI File"
        case .badEvent(let o): return "unreadable MIDI data at byte \(o)"
        }
    }
}

/// Which channels to send to the synth, like Windows' MIDI Mapper did.
///
/// Microsoft's MPC authoring guidelines had composers write each song twice in one file: a full
/// "extended" arrangement on channels 1-10 (drums on 10) and a cut-down "base-level" one on
/// channels 13-16 (drums on 16) for cheap FM cards.
enum MapperMode: Int, CaseIterable {
    case auto, base, extended, all

    var menuTitle: String {
        switch self {
        case .auto: return "Auto (like Windows did)"
        case .base: return "Base-level only (ch 13-16)"
        case .extended: return "Extended only (ch 1-10)"
        case .all: return "All 16 channels"
        }
    }

    var shortTitle: String {
        switch self {
        case .auto: return "Auto"
        case .base: return "Base-level ch 13-16"
        case .extended: return "Extended ch 1-10"
        case .all: return "All channels"
        }
    }

    /// Maps a 0-based input channel to its output channel, or nil to drop it.
    func route(_ ch: Int) -> Int? {
        switch self {
        case .auto, .all: return ch
        case .extended: return ch <= 9 ? ch : nil
        case .base:
            if ch == 15 { return 9 }            // base-level drums (16) -> GM drums (10)
            if (12...14).contains(ch) { return ch }
            return nil
        }
    }
}

struct MIDIFile {
    struct Event {
        var tick: Int
        var bytes: [UInt8]   // complete event including its status byte
    }

    let format: UInt16
    let division: UInt16
    let tracks: [[Event]]
    let smf: Data                      // the plain SMF bytes (unwrapped from RIFF RMID if needed)
    private(set) var noteCounts = [Int](repeating: 0, count: 16)
    private(set) var tempos: [(tick: Int, usPerQuarter: Double)] = []
    private(set) var lastTick = 0

    init(data raw: Data) throws {
        var d = [UInt8](raw)
        // Windows .RMI files wrap a MIDI file in a RIFF container.
        if d.count >= 12, Array(d[0..<4]) == Array("RIFF".utf8), Array(d[8..<12]) == Array("RMID".utf8) {
            var p = 12
            var found: [UInt8]?
            while p + 8 <= d.count {
                let len = Int(d[p+4]) | Int(d[p+5]) << 8 | Int(d[p+6]) << 16 | Int(d[p+7]) << 24
                if Array(d[p..<p+4]) == Array("data".utf8) {
                    found = Array(d[(p+8)..<min(p+8+len, d.count)])
                    break
                }
                p += 8 + len + (len & 1)
            }
            guard let f = found else { throw MIDIError.notMIDI }
            d = f
        }
        guard d.count >= 14, Array(d[0..<4]) == Array("MThd".utf8) else { throw MIDIError.notMIDI }
        smf = Data(d)
        func be32(_ p: Int) -> Int { Int(d[p]) << 24 | Int(d[p+1]) << 16 | Int(d[p+2]) << 8 | Int(d[p+3]) }
        let hdrLen = be32(4)
        format = UInt16(d[8]) << 8 | UInt16(d[9])
        let ntrks = Int(d[10]) << 8 | Int(d[11])
        division = UInt16(d[12]) << 8 | UInt16(d[13])

        var counts = [Int](repeating: 0, count: 16)
        var tempoList: [(tick: Int, usPerQuarter: Double)] = []
        var maxTick = 0
        var parsed: [[Event]] = []
        var p = 8 + hdrLen
        while p + 8 <= d.count && parsed.count < ntrks {
            let len = be32(p + 4)
            let isTrack = Array(d[p..<p+4]) == Array("MTrk".utf8)
            let start = p + 8
            let end = min(start + len, d.count)
            p = start + len
            guard isTrack else { continue }

            var events: [Event] = []
            var q = start
            var tick = 0
            var running: UInt8 = 0
            func vlq() -> Int? {
                var v = 0
                for _ in 0..<4 {
                    guard q < end else { return nil }
                    let b = d[q]; q += 1
                    v = (v << 7) | Int(b & 0x7F)
                    if b < 0x80 { return v }
                }
                return v
            }
            trackLoop: while q < end {
                guard let delta = vlq() else { break }
                tick += delta
                guard q < end else { break }
                let s = d[q]
                let evStart = q
                var bytes: [UInt8]
                if s == 0xFF {
                    guard q + 1 < end else { break }
                    let type = d[q+1]
                    q += 2
                    guard let l = vlq() else { break }
                    let stop = min(q + l, end)
                    bytes = Array(d[evStart..<stop])
                    if type == 0x51 && stop - q == 3 {
                        let us = Int(d[q]) << 16 | Int(d[q+1]) << 8 | Int(d[q+2])
                        if us > 0 { tempoList.append((tick, Double(us))) }
                    }
                    q = stop
                    events.append(Event(tick: tick, bytes: bytes))
                    if type == 0x2F { break trackLoop }
                    continue
                } else if s == 0xF0 || s == 0xF7 {
                    q += 1
                    guard let l = vlq() else { break }
                    let stop = min(q + l, end)
                    bytes = Array(d[evStart..<stop])
                    q = stop
                    running = 0
                } else {
                    if s & 0x80 != 0 {
                        guard s < 0xF0 else { throw MIDIError.badEvent(offset: q) }
                        running = s
                        q += 1
                    } else if running == 0 {
                        throw MIDIError.badEvent(offset: q)
                    }
                    let kind = running & 0xF0
                    let n = (kind == 0xC0 || kind == 0xD0) ? 1 : 2
                    guard q + n <= end else { break }
                    bytes = [running] + Array(d[q..<q+n])
                    q += n
                    if kind == 0x90 && bytes[2] > 0 { counts[Int(running & 0x0F)] += 1 }
                }
                events.append(Event(tick: tick, bytes: bytes))
            }
            maxTick = max(maxTick, tick)
            parsed.append(events)
        }
        guard !parsed.isEmpty else { throw MIDIError.notMIDI }
        tracks = parsed
        noteCounts = counts
        tempos = tempoList.sorted { $0.tick < $1.tick }
        lastTick = maxTick
    }

    // MARK: Timing

    var smpteSecondsPerTick: Double? {
        guard division & 0x8000 != 0 else { return nil }
        let fps = Double(-Int(Int8(bitPattern: UInt8(division >> 8))))
        let tpf = Double(division & 0xFF)
        return fps > 0 && tpf > 0 ? 1.0 / (fps * tpf) : 1.0 / 1000
    }

    var ticksPerQuarter: Double { Double(max(1, Int(division & 0x7FFF))) }

    func seconds(atTick t: Int) -> Double {
        if let spt = smpteSecondsPerTick { return Double(t) * spt }
        var sec = 0.0, lastT = 0, us = 500_000.0
        for tp in tempos {
            if tp.tick >= t { break }
            sec += Double(tp.tick - lastT) * us / 1e6 / ticksPerQuarter
            lastT = tp.tick
            us = tp.usPerQuarter
        }
        return sec + Double(t - lastT) * us / 1e6 / ticksPerQuarter
    }

    func tick(atSeconds s: Double) -> Int {
        if let spt = smpteSecondsPerTick { return Int(s / spt) }
        var sec = 0.0, lastT = 0, us = 500_000.0
        for tp in tempos {
            let segment = Double(tp.tick - lastT) * us / 1e6 / ticksPerQuarter
            if sec + segment > s { break }
            sec += segment
            lastT = tp.tick
            us = tp.usPerQuarter
        }
        return lastT + Int((s - sec) * 1e6 / us * ticksPerQuarter)
    }

    var duration: Double { seconds(atTick: lastTick) }

    // MARK: MIDI Mapper

    /// True when the file follows Microsoft's dual-arrangement layout: notes on 1-10 and on 13-16,
    /// with 11-12 left empty.
    var isDualAuthored: Bool {
        noteCounts[0...9].contains { $0 > 0 }
            && noteCounts[12...15].contains { $0 > 0 }
            && noteCounts[10] == 0 && noteCounts[11] == 0
    }

    /// Auto picks what the Windows MIDI Mapper would have played: the base-level arrangement on a
    /// Windows 3.1 FM card, the extended one on General MIDI setups. Ordinary files play untouched.
    /// The PC speaker gets the base-level one too: four parts suit one square wave better than ten.
    func resolve(_ mode: MapperMode, for profile: Profile) -> MapperMode {
        guard mode == .auto else { return mode }
        guard isDualAuthored else { return .all }
        return profile == .win31 || profile == .pcSpeaker ? .base : .extended
    }

    /// The SMF bytes with channels dropped or moved for the given mapper mode.
    func smfData(for mode: MapperMode) -> Data {
        if mode == .all || mode == .auto { return smf }
        var out: [UInt8] = Array("MThd".utf8) + [0, 0, 0, 6,
                                                 UInt8(format >> 8), UInt8(format & 0xFF),
                                                 UInt8(tracks.count >> 8), UInt8(tracks.count & 0xFF),
                                                 UInt8(division >> 8), UInt8(division & 0xFF)]
        for track in tracks {
            var tb: [UInt8] = []
            var last = 0
            var ended = false
            for e in track {
                var b = e.bytes
                if b[0] < 0xF0 {
                    guard let ch = mode.route(Int(b[0] & 0x0F)) else { continue }
                    b[0] = (b[0] & 0xF0) | UInt8(ch)
                }
                tb += Self.vlq(e.tick - last)
                last = e.tick
                tb += b
                if b.count >= 2 && b[0] == 0xFF && b[1] == 0x2F { ended = true; break }
            }
            if !ended { tb += [0, 0xFF, 0x2F, 0] }
            let n = tb.count
            out += Array("MTrk".utf8) + [UInt8(n >> 24 & 0xFF), UInt8(n >> 16 & 0xFF), UInt8(n >> 8 & 0xFF), UInt8(n & 0xFF)]
            out += tb
        }
        return Data(out)
    }

    private static func vlq(_ value: Int) -> [UInt8] {
        var v = max(0, value)
        var out = [UInt8(v & 0x7F)]
        v >>= 7
        while v > 0 {
            out.insert(UInt8(v & 0x7F) | 0x80, at: 0)
            v >>= 7
        }
        return out
    }
}
