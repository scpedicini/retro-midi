import Foundation

/// A queue belongs to exactly one generation. The producer never holds its
/// lock while rendering, and the consumer never waits for a producer.
final class CanvasSession {
    let score: CanvasScore
    let start: Int
    private let condition = NSCondition()
    private var cancelled = false
    private var ended = false
    // Only 23 ms of audio is required to begin. Once running, build up
    // a larger reserve for firmware work and scheduling stalls. The queue
    // is discarded on seek, and never contributes to reported position.
    private static let capacity = 44100
    private static let startup = 1024
    private var left = [Float](repeating: 0, count: CanvasSession.capacity)
    private var right = [Float](repeating: 0, count: CanvasSession.capacity)
    private var head = 0, count = 0
    private(set) var consumed = 0
    private var gaps = 0
    private var delay: Double?
    var underruns: Int { condition.withLock { gaps } }
    var audibleDelay: Double? { condition.withLock { delay } }
    private let requested = ProcessInfo.processInfo.systemUptime

    init(_ score: CanvasScore, start: Int) {
        self.score = score
        self.start = start
    }

    func cancel() {
        condition.lock()
        cancelled = true
        condition.signal()
        condition.unlock()
    }

    var obsolete: Bool {
        condition.lock()
        defer { condition.unlock() }
        return cancelled
    }

    func produce(on device: CanvasDevice) {
        let renderer = CanvasRenderer(score: score, device: device, start: start, cancelled: { self.obsolete })
        var l = [Float](repeating: 0, count: 512), r = l
        while !obsolete {
            let n = renderer.render(&l, &r, frames: l.count)
            condition.lock()
            defer { condition.unlock() }
            if n == 0 {
                ended = true
                return
            }
            while !cancelled && Self.capacity - count < n { condition.wait() }
            if cancelled { return }
            for i in 0..<n {
                let index = (head + count + i) % Self.capacity
                left[index] = l[i]
                right[index] = r[i]
            }
            count += n
            if n < l.count {
                ended = true
                return
            }
        }
    }

    func read(_ l: UnsafeMutablePointer<Float>, _ r: UnsafeMutablePointer<Float>, frames: Int) -> Int {
        condition.lock()
        defer { condition.unlock() }
        if consumed == 0 && !ended && count < max(Self.startup, min(frames, Self.capacity)) {
            l.update(repeating: 0, count: frames)
            r.update(repeating: 0, count: frames)
            return frames
        }
        let n = min(count, frames)
        for i in 0..<n {
            l[i] = left[head]
            r[i] = right[head]
            if delay == nil && max(abs(l[i]), abs(r[i])) > 0.001 {
                delay = ProcessInfo.processInfo.systemUptime - requested + Double(i) / 44100
            }
            head = (head + 1) % Self.capacity
        }
        count -= n
        consumed += n
        condition.signal()
        if ended { return n }
        if n < frames {
            if consumed > 0 { gaps += 1 }
            (l + n).update(repeating: 0, count: frames - n)
            (r + n).update(repeating: 0, count: frames - n)
        }
        return frames
    }
}

final class SoundCanvasService {
    static let shared = SoundCanvasService()
    private let owner = DispatchQueue(label: "Sound Canvas", qos: .userInteractive)
    private let lock = NSLock()
    private var live: CanvasDevice?
    private var spare: CanvasDevice?
    private var booting = false
    private var callbacks: [(Error?) -> Void] = []
    private(set) var ready = false // main thread

    func warm(_ completion: @escaping (Error?) -> Void) {
        if ready { completion(nil); return }
        callbacks.append(completion)
        boot()
    }

    private func boot() {
        lock.lock()
        defer { lock.unlock() }
        guard !booting && spare == nil else { return }
        booting = true
        DispatchQueue.global(qos: .userInitiated).async {
            let result = Result { try CanvasDevice() }
            self.lock.lock()
            self.spare = try? result.get()
            self.booting = false
            self.lock.unlock()
            DispatchQueue.main.async {
                let pending = self.callbacks
                self.callbacks.removeAll()
                switch result {
                case .success:
                    self.ready = true
                    pending.forEach { $0(nil) }
                case .failure(let error):
                    pending.forEach { $0(error) }
                }
            }
        }
    }

    private weak var active: CanvasSession?
    func submit(_ session: CanvasSession) {
        active?.cancel()
        active = session
        owner.async {
            guard !session.obsolete else { return }
            self.lock.lock()
            let fresh = self.spare
            self.spare = nil
            self.lock.unlock()
            if let fresh { self.live = fresh }
            self.boot()
            if let device = self.live { session.produce(on: device) }
        }
    }
}

final class SoundCanvasEngine: SynthEngine {
    let score: CanvasScore
    private(set) var session: CanvasSession?
    private var activity: NSObjectProtocol?
    private var playing = false
    private var target = 0
    init(score: CanvasScore) { self.score = score }
    deinit {
        session?.cancel()
        if let activity { ProcessInfo.processInfo.endActivity(activity) }
    }
    var duration: Double { Double(score.end) / 44100 }
    var position: Double { min(duration, Double(target + (session?.consumed ?? 0)) / 44100) }

    func setPlaying(_ value: Bool) {
        // The producer sleeps whenever the queue fills. Avoid background
        // throttling during playback, and release the activity on Pause.
        if value != playing {
            let process = ProcessInfo.processInfo
            if value {
                activity = process.beginActivity(options: [.userInitiatedAllowingIdleSystemSleep, .latencyCritical],
                                                 reason: "Rendering Roland Sound Canvas audio")
            } else if let activity {
                process.endActivity(activity)
                self.activity = nil
            }
        }
        playing = value
        if value && session == nil {
            let request = CanvasSession(score, start: target)
            session = request
            SoundCanvasService.shared.submit(request)
        }
    }

    func seek(to seconds: Double) {
        target = min(score.end, max(0, Int((seconds * 44100).rounded())))
        session?.cancel()
        session = nil
        setPlaying(playing)
    }

    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, frames: Int) -> Int {
        session?.read(left, right, frames: frames) ?? 0
    }
}
