import Foundation

/// Wire messages in stable tick, track, event order. A leading F7 tags an SMF
/// escape internally and is removed before passing the payload to the stream parser.
struct CanvasScore {
    static let rate = 44100
    static let reset: [UInt8] = [0xf0, 0x41, 0x10, 0x42, 0x12, 0x40, 0, 0x7f, 0, 0x41, 0xf7]
    struct Event {
        let frame: Int
        let bytes: [UInt8]
        var resets: Bool {
            let packet = bytes.dropFirst(bytes.first == 0xf7 ? 1 : 0)
            return packet.elementsEqual(CanvasScore.reset) ||
                (packet.count == 6 && packet.starts(with: [0xf0, 0x7e]) && packet.suffix(3).elementsEqual([9, 1, 0xf7]))
        }
    }
    let events: [Event]
    let end: Int

    init(_ midi: MIDIFile, mapper: MapperMode) throws {
        guard midi.format != 2 else { throw EngineError.failed("Sound Canvas can't play format-2 MIDI files") }
        var merged: [MIDIFile.Event] = []
        for track in midi.tracks {
            var packet: [UInt8] = []
            for event in track {
                var bytes = event.bytes
                switch bytes[0] {
                case 0xff: continue
                case 0xf0, 0xf7:
                    var offset = 1
                    while bytes[offset] & 128 != 0 { offset += 1 }
                    let payload = bytes.dropFirst(offset + 1)
                    if bytes[0] == 0xf0 { packet = [0xf0] }
                    if packet.isEmpty {
                        bytes = [0xf7] + payload
                    } else {
                        packet += payload
                        guard packet.last == 0xf7 else { continue }
                        bytes = packet
                        packet = []
                    }
                default:
                    guard let channel = mapper.route(Int(bytes[0] & 15)) else { continue }
                    bytes[0] = bytes[0] & 0xf0 | UInt8(channel)
                }
                merged.append(.init(tick: event.tick, bytes: bytes))
            }
        }
        merged.sort { $0.tick < $1.tick }
        var tempoIndex = 0, tick = 0
        var seconds = 0.0, us = 500000.0
        func frame(_ target: Int) -> Int {
            if let step = midi.smpteSecondsPerTick {
                return Int((Double(target) * step * Double(Self.rate)).rounded())
            }
            while tempoIndex < midi.tempos.count && midi.tempos[tempoIndex].tick < target {
                let change = midi.tempos[tempoIndex]
                seconds += Double(change.tick - tick) * us / 1e6 / midi.ticksPerQuarter
                tick = change.tick
                us = change.usPerQuarter
                tempoIndex += 1
            }
            let time = seconds + Double(target - tick) * us / 1e6 / midi.ticksPerQuarter
            return Int((time * Double(Self.rate)).rounded())
        }
        // The emulated MIDI port serializes even simultaneous messages. Skip
        // unchanged absolute controls in wire order so repeated mixer snapshots
        // don't delay the notes behind them. Keep in sync with web/src/core/canvas.ts.
        var controls = Array(repeating: [UInt8: UInt8](), count: 16)
        events = merged.compactMap { event -> Event? in
            let bytes = event.bytes
            let channel = Int(bytes[0] & 15)
            switch bytes[0] & 0xf0 {
            case 0xf0: // SysEx or escaped stream can change any part.
                controls = Array(repeating: [:], count: 16)
            case 0xc0:
                controls[channel].removeAll(keepingCapacity: true)
            case 0xb0:
                let cc = bytes[1], value = bytes[2]
                if [1, 7, 10, 11, 74, 91, 93].contains(cc) && !(cc == 10 && value == 0) {
                    if controls[channel][cc] == value { return nil }
                    controls[channel][cc] = value
                } else {
                    // Preserve bank, parameter, fine-control and reset transactions.
                    controls[channel].removeAll(keepingCapacity: true)
                }
            default: break
            }
            return Event(frame: frame(event.tick), bytes: bytes)
        }
        end = frame(midi.lastTick)
    }

    /// Preserve program/bank and parameter transactions verbatim. Thin continuous
    /// automation only between barriers that could observe or change a setting.
    func chase(before index: Int) -> [Event] {
        var kept: [Event] = []
        var seen = Set<Int>()
        for event in events[..<index].reversed() {
            let b = event.bytes
            let kind = b[0] & 0xf0
            switch kind {
            case 0x80, 0x90, 0xa0: continue
            case 0xe0, 0xd0:
                guard seen.insert(Int(b[0])).inserted else { continue }
            case 0xb0 where [1, 7, 10, 11, 64, 91, 93].contains(b[1]):
                guard seen.insert(Int(b[0]) * 256 + Int(b[1])).inserted else { continue }
            case 0xf0:
                // A standalone escape can also contain raw note events.
                if b[0] == 0xf7 && b.count > 1 && (0x80...0x9f).contains(b[1]) && b.count == 4 {
                    continue
                }
                seen.removeAll(keepingCapacity: true)
            default: seen.removeAll(keepingCapacity: true)
            }
            kept.append(event)
            if event.resets { break }
        }
        return kept.reversed()
    }
}
