import Foundation
import CEngines
import CSpeakers

/// One owner at a time. Never called from the Core Audio callback.
final class CanvasDevice {
    let handle: emu88_context
    private var filter = rm_dc()
    private(set) var backlog = 0
    private(set) var used = false
    static let block = 441
    var pcm = [Float](repeating: 0, count: block * 2)

    init() throws {
        try SoundCanvasROMs.prepare()
        guard let context = emu88_create_context() else { throw EngineError.failed("Cannot create Sound Canvas") }
        emu88_set_stereo_output_samplerate(context, Double(CanvasScore.rate))
        guard emu88_select_device(context, Int32(EMU88_DEVICE_SC55)) == EMU88_RC_OK,
              emu88_open_synth(context) == EMU88_RC_OK else {
            emu88_free_context(context)
            throw EngineError.failed("Sound Canvas failed to boot")
        }
        handle = context
        // Discard the resampler's initial zero padding before the DC blocker
        // sees the settled DAC offset. Paid once during boot.
        emu88_render_float(handle, &pcm, UInt32(Self.block))
    }

    deinit { emu88_free_context(handle) }

    func send(_ bytes: [UInt8]) {
        switch bytes[0] {
        case 0xf0: emu88_play_sysex(handle, bytes, UInt32(bytes.count))
        case 0xf7:
            bytes.withUnsafeBufferPointer { buffer in
                _ = emu88_parse_stream(handle, buffer.baseAddress! + 1, UInt32(buffer.count - 1))
            }
        default:
            var message = UInt32(bytes[0]) | UInt32(bytes[1]) << 8
            if bytes.count == 3 { message |= UInt32(bytes[2]) << 16 }
            emu88_play_msg(handle, message)
        }
        backlog += (bytes.count * CanvasScore.rate + 3124) / 3125
        if CanvasScore.Event(frame: 0, bytes: bytes).resets { backlog += 2205 }
    }

    func generate(_ frames: Int) {
        emu88_render_float(handle, &pcm, UInt32(frames))
        rm_dc_filter(&filter, &pcm, Int32(frames))
        backlog = max(0, backlog - frames)
    }

    func prepare(chase: [CanvasScore.Event], cancelled: () -> Bool) {
        let reuse = used
        used = true
        if reuse {
            for ch in UInt8(0)..<16 { send([0xb0 | ch, 120, 0]) }
            send(CanvasScore.reset)
        }
        for event in chase {
            if cancelled() { return }
            send(event.bytes)
        }
        guard reuse || !chase.isEmpty else { return }
        var remaining = backlog + (reuse ? 44100 : 2205)
        while remaining > 0 && !cancelled() {
            let frames = min(remaining, Self.block)
            generate(frames)
            remaining -= frames
        }
    }
}

final class CanvasRenderer: SynthEngine {
    let score: CanvasScore
    let device: CanvasDevice
    private var frame = 0, next = 0, cursor = 0, available = 0
    private var tail = 0, quiet = 0
    private var finished = false
    var position: Double { Double(min(frame - available, score.end)) / 44100 }
    var duration: Double { Double(score.end) / 44100 }

    init(score: CanvasScore, device: CanvasDevice, start: Int = 0, cancelled: () -> Bool = { false }) {
        self.score = score
        self.device = device
        startSession(start, cancelled: cancelled)
    }

    func seek(to seconds: Double) {
        startSession(Int((seconds * 44100).rounded()), cancelled: { false })
    }

    private func startSession(_ start: Int, cancelled: () -> Bool) {
        frame = max(0, min(start, score.end))
        next = score.events.firstIndex { $0.frame >= frame } ?? score.events.count
        available = 0
        tail = 0
        quiet = 0
        finished = false
        device.prepare(chase: score.chase(before: next), cancelled: cancelled)
    }

    // Always make the same emulator calls, regardless of the caller's buffer size.
    private func fill() {
        cursor = 0
        while next < score.events.count && score.events[next].frame == frame {
            device.send(score.events[next].bytes)
            next += 1
        }
        if frame < score.end {
            let boundary = next < score.events.count ? score.events[next].frame : score.end
            available = min(CanvasDevice.block, boundary - frame)
            device.generate(available)
        } else {
            if tail == 0 {
                for ch in UInt8(0)..<16 {
                    device.send([0xb0 | ch, 64, 0])
                    device.send([0xb0 | ch, 123, 0])
                }
            }
            available = CanvasDevice.block
            device.generate(available)
            let energy = device.pcm.reduce(Float(0)) { $0 + $1 * $1 }
            quiet = device.backlog == 0 && energy < Float(available * 2) * 1e-8 ? quiet + 1 : 0
            tail += 1
            finished = quiet >= 50 || tail >= 400
        }
        frame += available
    }

    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, frames: Int) -> Int {
        var written = 0
        while written < frames {
            if available == 0 {
                if finished { break }
                fill()
            }
            let count = min(available, frames - written)
            for i in 0..<count {
                left[written + i] = device.pcm[(cursor + i) * 2]
                right[written + i] = device.pcm[(cursor + i) * 2 + 1]
            }
            cursor += count
            written += count
            available -= count
        }
        return written
    }
}
