import Foundation

/// Each song plays at one constant gain, like a volume knob set once before pressing play.
/// Nothing here follows the music (no limiter, no compressor), so the synth's own waveform
/// and dynamics reach the output unchanged.
///
/// A sparse song needs the profile's full gain to be heard, but a dense one at that gain runs
/// far past full scale: it hard-clips, and overdrives the cheap-speaker stage. So the song is
/// rendered once offline to find its peak, and its gain is lowered just enough to keep that
/// peak at `ceiling`. Songs that already fit play exactly as before.
enum SongLevel {
    static let ceiling: Float = 0.8   // about -2 dBFS

    static func gain(for profile: Profile, peak: Float) -> Float {
        if case let .fixed(gain) = profile.level { return gain }
        return peak * profile.maxGain > ceiling ? ceiling / peak : profile.maxGain
    }

    // The song is measured in slices, one per core. A slice starts its engine a little early
    // (the lead-in) so notes already sounding at the slice's start are there.

    struct Slice {
        let start: Double
        let end: Double?   // nil: to the end of the song, release tail included
    }

    static var leadIn = 6.0
    static var shortestSlice = 12.0
    /// Slices per song. Fixed rather than one per core, so every machine (and the web version)
    /// measures exactly the same level. They're still measured `workers` at a time.
    static let sliceCount = 8

    /// Performance cores; the scan is short, heavy work.
    static let workers: Int = {
        var n: Int32 = 0
        var size = MemoryLayout<Int32>.size
        if sysctlbyname("hw.perflevel0.logicalcpu", &n, &size, nil, 0) == 0, n > 0 { return Int(n) }
        return max(1, ProcessInfo.processInfo.activeProcessorCount)
    }()

    static func slices(duration: Double, atMost limit: Int = sliceCount) -> [Slice] {
        let count = max(1, min(limit, Int(duration / shortestSlice)))
        let length = duration / Double(count)
        return (0..<count).map { i in
            let end: Double? = i == count - 1 ? nil : length * Double(i + 1)
            return Slice(start: length * Double(i), end: end)
        }
    }

    /// The largest sample one slice produces before any gain. Returns nil if cancelled.
    static func measurePeak(midi: MIDIFile, smf: Data, profile: Profile, slice: Slice, sampleRate: Double,
                            isCancelled: () -> Bool = { false }) throws -> Float? {
        let engine = try profile.makeEngine(midi: midi, smf: smf, sampleRate: sampleRate)
        let from = max(0, slice.start - leadIn)
        if from > 0 { engine.seek(to: from) }
        var unmeasured = Int((slice.start - from) * sampleRate)
        let stop = slice.end ?? max(midi.duration, engine.duration) + 15
        var remaining = Int((stop - from) * sampleRate)
        let chunk = 4096
        let l = UnsafeMutablePointer<Float>.allocate(capacity: chunk)
        let r = UnsafeMutablePointer<Float>.allocate(capacity: chunk)
        defer { l.deallocate(); r.deallocate() }
        let mono = profile.mono
        var peak: Float = 0
        while remaining > 0 {
            if isCancelled() { return nil }
            let n = engine.render(l, r, frames: min(chunk, remaining))
            if n <= 0 { break }
            let first = min(unmeasured, n)
            unmeasured -= first
            for i in first..<n {
                peak = mono ? max(peak, abs((l[i] + r[i]) * 0.5)) : max(peak, abs(l[i]), abs(r[i]))
            }
            remaining -= n
        }
        return peak
    }

    /// Measures the whole song, blocking until done (export and the command line).
    static func measurePeak(midi: MIDIFile, profile: Profile, mapper: MapperMode, sampleRate: Double,
                            sliceLimit: Int = sliceCount) throws -> Float {
        let smf = midi.smfData(for: mapper)
        let parts = slices(duration: midi.duration, atMost: sliceLimit)
        let lock = NSLock()
        var peak: Float = 0
        var failure: Error?
        DispatchQueue.concurrentPerform(iterations: parts.count) { i in
            let result = Result { try measurePeak(midi: midi, smf: smf, profile: profile, slice: parts[i], sampleRate: sampleRate) }
            lock.lock()
            switch result {
            case .success(let p): peak = max(peak, p ?? 0)
            case .failure(let e): failure = failure ?? e
            }
            lock.unlock()
        }
        if let failure { throw failure }
        return peak
    }
}

/// Measures song levels in the background. Every measurement shares one queue as wide as the
/// machine's performance cores; the one the listener is waiting for goes to the front.
final class LevelScanner {
    final class Job {
        fileprivate var operations: [Operation] = []
        private let lock = NSLock()
        private var peak: Float = 0
        private var failure: Error?
        private var pending = 0

        var urgent: Bool {
            didSet { for op in operations { op.queuePriority = urgent ? .veryHigh : .veryLow } }
        }

        fileprivate init(urgent: Bool, slices: Int) {
            self.urgent = urgent
            pending = slices
        }

        func cancel() { operations.forEach { $0.cancel() } }

        /// Returns the song's result once every slice has reported. A cancelled slice never reports.
        fileprivate func report(_ result: Result<Float, Error>) -> Result<Float, Error>? {
            lock.lock(); defer { lock.unlock() }
            switch result {
            case .success(let p): peak = max(peak, p)
            case .failure(let e): failure = failure ?? e
            }
            pending -= 1
            guard pending == 0 else { return nil }
            return failure.map { .failure($0) } ?? .success(peak)
        }
    }

    private let queue: OperationQueue = {
        let q = OperationQueue()
        q.maxConcurrentOperationCount = SongLevel.workers
        q.qualityOfService = .userInitiated
        return q
    }()

    /// `completion` runs on the main thread, unless the job was cancelled or let go of.
    func measure(midi: MIDIFile, profile: Profile, mapper: MapperMode, sampleRate: Double, urgent: Bool,
                 completion: @escaping (Job, Result<Float, Error>) -> Void) -> Job {
        let smf = midi.smfData(for: mapper)
        let parts = SongLevel.slices(duration: midi.duration)
        let job = Job(urgent: urgent, slices: parts.count)
        for part in parts {
            let op = BlockOperation()
            op.queuePriority = urgent ? .veryHigh : .veryLow
            op.addExecutionBlock { [unowned op, weak job] in
                guard job != nil else { return }
                let result = Result {
                    try SongLevel.measurePeak(midi: midi, smf: smf, profile: profile, slice: part,
                                              sampleRate: sampleRate, isCancelled: { op.isCancelled })
                }
                let sliceResult: Result<Float, Error>
                switch result {
                case .success(nil): return
                case .success(let p?): sliceResult = .success(p)
                case .failure(let e): sliceResult = .failure(e)
                }
                if let job, let total = job.report(sliceResult) {
                    DispatchQueue.main.async { completion(job, total) }
                }
            }
            job.operations.append(op)
        }
        queue.addOperations(job.operations, waitUntilFinished: false)
        return job
    }
}
