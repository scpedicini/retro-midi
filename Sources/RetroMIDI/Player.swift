import AVFoundation
import CryptoKit

/// Pulls audio from the current Renderer on Core Audio's thread.
final class AudioOut {
    static let sampleRate: Double = 44100

    /// Everything the audio thread touches. The render block owns it strongly, so a render that is
    /// still running while AudioOut is freed never reaches freed memory (an `unowned self` capture
    /// aborted the process in exactly that case).
    private final class Shared {
        let lock = NSLock()
        var renderer: Renderer?
        var playing = false
        var finished = false
        var cheap = false
        var lastCallback: UInt64 = 0
        var longestInterval = 0.0
        var longestRender = 0.0
        var lateCallbacks = 0
        var measure = false
    }

    private let engine = AVAudioEngine()
    private var node: AVAudioSourceNode!
    private let shared = Shared()
    private var started = false
    private var configObserver: NSObjectProtocol?

    init() {
        let fmt = AVAudioFormat(standardFormatWithSampleRate: Self.sampleRate, channels: 2)!
        let st = shared
        node = AVAudioSourceNode(format: fmt) { isSilence, _, frameCount, abl -> OSStatus in
            let bufs = UnsafeMutableAudioBufferListPointer(abl)
            let n = Int(frameCount)
            guard bufs.count >= 2,
                  let l = bufs[0].mData?.assumingMemoryBound(to: Float.self),
                  let r = bufs[1].mData?.assumingMemoryBound(to: Float.self) else { return noErr }
            let begin = DispatchTime.now().uptimeNanoseconds
            st.lock.lock()
            if st.measure {
                let elapsed = Double(begin - st.lastCallback) / 1e9
                if st.lastCallback > 0 {
                    st.longestInterval = max(st.longestInterval, elapsed)
                    if elapsed > 2 * Double(n) / AudioOut.sampleRate { st.lateCallbacks += 1 }
                }
                st.lastCallback = begin
            }
            if st.playing, let rd = st.renderer {
                rd.cheapSpeakers = st.cheap
                if rd.render(l, r, frames: n) == 0 {
                    st.playing = false
                    st.finished = true
                }
            } else {
                l.update(repeating: 0, count: n)
                r.update(repeating: 0, count: n)
                isSilence.pointee = true
            }
            if st.measure { st.longestRender = max(st.longestRender, Double(DispatchTime.now().uptimeNanoseconds - begin) / 1e9) }
            st.lock.unlock()
            return noErr
        }
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: fmt)
        configObserver = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange,
                                                                object: engine, queue: .main) { [weak self] _ in
            guard let self, self.started else { return }
            try? self.engine.start()   // output device changed (headphones etc.)
        }
    }

    deinit {
        if let o = configObserver { NotificationCenter.default.removeObserver(o) }
        engine.stop()
    }

    func setMuted(_ muted: Bool) {
        engine.mainMixerNode.outputVolume = muted ? 0 : 1
        shared.lock.lock()
        shared.measure = muted
        shared.lock.unlock()
    }

    func reportTiming() -> Int {
        shared.lock.lock()
        let stats = (shared.longestInterval, shared.longestRender, shared.lateCallbacks)
        shared.lock.unlock()
        print("Longest callback interval", stats.0, "render including lock", stats.1, "late callbacks", stats.2)
        return stats.2
    }

    func start() throws {
        if !started {
            try engine.start()
            started = true
        }
    }

    func swap(_ r: Renderer?, playing p: Bool) {
        shared.lock.lock()
        let old = shared.renderer
        shared.renderer = r
        shared.playing = p && r != nil
        r?.engine.setPlaying(shared.playing)
        shared.finished = false
        shared.lock.unlock()
        _ = old   // released here, off the audio thread
    }

    var hasRenderer: Bool { shared.lock.lock(); defer { shared.lock.unlock() }; return shared.renderer != nil }

    func setPlaying(_ p: Bool) {
        shared.lock.lock()
        defer { shared.lock.unlock() }
        shared.playing = p && shared.renderer != nil
        shared.renderer?.engine.setPlaying(shared.playing)
    }
    func setCheapSpeakers(_ on: Bool) { shared.lock.lock(); shared.cheap = on; shared.lock.unlock() }

    func withRenderer<T>(_ body: (Renderer?) -> T) -> T {
        shared.lock.lock(); defer { shared.lock.unlock() }
        return body(shared.renderer)
    }

    /// Seeks under the lock. If the song had just finished, the seek wins: the flag is cleared
    /// and playback resumes when the user was playing.
    func seek(to seconds: Double, resume: Bool) {
        shared.lock.lock(); defer { shared.lock.unlock() }
        guard let r = shared.renderer else { return }
        r.engine.seek(to: seconds)
        shared.finished = false
        if resume {
            shared.playing = true
            r.engine.setPlaying(true)
        }
    }

    func takeFinished() -> Bool {
        shared.lock.lock(); defer { shared.lock.unlock() }
        let f = shared.finished
        shared.finished = false
        return f
    }
}

/// App state: the loaded file, the chosen hardware, and transport.
final class PlayerModel {
    enum State { case empty, stopped, playing, paused }

    private(set) var state: State = .empty
    private(set) var midi: MIDIFile?
    private(set) var fileURL: URL?
    private(set) var profile: Profile
    private(set) var mapper: MapperMode
    private(set) var cheapSpeakers: Bool
    private(set) var flashText: String?
    private var flashUntil = Date.distantPast
    private lazy var out = AudioOut()

    /// A song's level depends on which hardware plays it and which channels the mapper keeps.
    private struct LevelKey: Hashable { let profile: Profile; let mapper: MapperMode }
    private let scanner = LevelScanner()
    private var peaks: [LevelKey: Float] = [:]              // measured for the loaded file
    private var scans: [LevelKey: LevelScanner.Job] = [:]   // measurements still running
    private var unmeasurable: Set<LevelKey> = []            // failed in the background; retried when wanted
    private var fileDigest: String?
    private var announced: LevelKey?                        // the turned-down notice was shown for this
    /// Levels are remembered between launches; --selftest turns this off to exercise measuring.
    var remembersLevels = true
    var savesSettings = true
    private static let scanningText = "Checking the song's level..."
    private static let loweredText = "Volume lowered"

    private var waitingForCanvas = false
    private var previousProfile: Profile = .win31
    private static let starting = "Starting the Sound Canvas..."

    var canvasSession: CanvasSession? {
        out.withRenderer { ($0?.engine as? SoundCanvasEngine)?.session }
    }

    func warmCanvas() {
        guard profile == .soundCanvas, !SoundCanvasService.shared.ready, !waitingForCanvas else { return }
        waitingForCanvas = true
        flash(Self.starting, seconds: 600)
        SoundCanvasService.shared.warm { [weak self] error in
            guard let self else { return }
            self.waitingForCanvas = false
            guard self.profile == .soundCanvas else { return }
            if let error {
                self.profile = self.previousProfile
                if self.savesSettings { UserDefaults.standard.set(self.profile.rawValue, forKey: "profile") }
                if !self.out.hasRenderer { self.reloadKeepingPosition() }
                self.flash(String(describing: error), seconds: 8)
            } else {
                self.flashUntil = .distantPast
                self.reloadKeepingPosition()
            }
        }
    }

    init() {
        let d = UserDefaults.standard
        profile = Profile(rawValue: d.integer(forKey: "profile")) ?? .win31
        mapper = MapperMode(rawValue: d.integer(forKey: "mapper")) ?? .auto
        cheapSpeakers = d.bool(forKey: "cheapSpeakers")
    }

    var fileName: String? { fileURL?.lastPathComponent.uppercased() }
    var duration: Double {
        guard midi != nil else { return 0 }
        return out.withRenderer { $0?.engine.duration } ?? midi?.duration ?? 0
    }
    var position: Double {
        guard midi != nil else { return 0 }
        return out.withRenderer { $0?.engine.position } ?? pausedAt
    }
    private var pausedAt: Double = 0

    var resolvedMapper: MapperMode? { midi?.resolve(mapper, for: profile) }

    var statusText: String? { Date() < flashUntil ? flashText : nil }

    func flash(_ text: String, seconds: Double = 4) {
        flashText = text
        flashUntil = Date().addingTimeInterval(seconds)
    }

    // MARK: Loading

    func open(_ url: URL) {
        do {
            let data = try Data(contentsOf: url)
            let m = try MIDIFile(data: data)
            midi = m
            fileURL = url
            fileDigest = SHA256.hash(data: data).prefix(12).map { String(format: "%02x", $0) }.joined()
            announced = nil
            forgetLevels { _ in true }
            rebuild(at: 0, then: .playing)
        } catch {
            flash("Can't open \(url.lastPathComponent): \(error)")
        }
    }

    /// Silences output but keeps the render callback running (for --selftest).
    func reportTiming() -> Int { out.reportTiming() }
    func muteForTest() { out.setMuted(true) }

    /// Sets what the window shows without saving it as the user's settings (used for UI snapshots).
    func previewSettings(profile: Profile?, mapper: MapperMode?, cheapSpeakers: Bool) {
        if let profile { self.profile = profile }
        if let mapper { self.mapper = mapper }
        self.cheapSpeakers = cheapSpeakers
    }

    /// Parses a file without touching audio (used for UI snapshots).
    func loadForPreview(_ url: URL) throws {
        midi = try MIDIFile(data: Data(contentsOf: url))
        fileURL = url
        state = .stopped
    }

    private func levelKey(_ m: MIDIFile) -> LevelKey {
        LevelKey(profile: profile, mapper: m.resolve(mapper, for: profile))
    }

    /// Where this song's level is kept between launches. The Windows 98 level also depends on
    /// which sound font is installed.
    private func storeID(_ key: LevelKey) -> String? {
        guard remembersLevels, let digest = fileDigest else { return nil }
        let id = "\(digest)|\(key.profile.rawValue)|\(key.mapper.rawValue)"
        if key.profile == .win31 { return id + "|opl2-v3" }
        guard key.profile == .win98 else { return id }
        return SoundFontLocator.identity.map { id + "|" + $0 }
    }

    private func knownPeak(_ key: LevelKey) -> Float? {
        if let peak = peaks[key] { return peak }
        guard let id = storeID(key), let peak = LevelStore.peak(for: id) else { return nil }
        peaks[key] = peak
        return peak
    }

    private func makeRenderer(at pos: Double, peak: Float) throws -> Renderer {
        guard let m = midi else { throw EngineError.failed("No file loaded") }
        let mode = m.resolve(mapper, for: profile)
        let engine = try profile.makeEngine(midi: m, smf: m.smfData(for: mode), sampleRate: AudioOut.sampleRate, mapper: mode, live: true)
        if pos > 0.05 || (profile == .soundCanvas && pos > 0) { engine.seek(to: pos) }
        return Renderer(engine: engine, profile: profile, gain: SongLevel.gain(for: profile, peak: peak),
                        sampleRate: AudioOut.sampleRate)
    }

    /// Builds the renderer for the current settings. A song's level is measured in the
    /// background before it first plays on a given hardware/mapper combination, and the other
    /// hardware is measured right behind it so a switch finds its level ready. If the level
    /// isn't known yet, the rebuild happens when it arrives; meanwhile `keepingAudio` leaves
    /// the current sound playing (a hardware switch mid-song), otherwise output is silent.
    private func rebuild(at pos: Double, then next: State, keepingAudio: Bool = false) {
        guard let m = midi else { return }
        if profile == .soundCanvas && m.format == 2 {
            if keepingAudio {
                profile = previousProfile
                if savesSettings { UserDefaults.standard.set(profile.rawValue, forKey: "profile") }
            } else {
                out.swap(nil, playing: false)
                state = .stopped
                pausedAt = 0
            }
            flash("Sound Canvas can't play format-2 MIDI files")
            return
        }
        if profile == .soundCanvas && !SoundCanvasService.shared.ready {
            if !keepingAudio || !out.hasRenderer {
                out.swap(nil, playing: false)
                pausedAt = pos
                state = next
            }
            warmCanvas()
            return
        }
        defer { measureOtherHardware(m) }
        let key = levelKey(m)
        guard let peak = profile.level == .measured ? knownPeak(key) : 0 else {
            if !(keepingAudio && out.hasRenderer) {
                out.swap(nil, playing: false)
                pausedAt = pos
                state = next
            }
            measureLevel(of: m, for: key, urgent: true)
            flash(Self.scanningText, seconds: 600)
            return
        }
        do {
            let r = try makeRenderer(at: pos, peak: peak)
            try out.start()
            out.setCheapSpeakers(cheapSpeakers)
            out.swap(r, playing: next == .playing)
            pausedAt = pos
            state = next
            if flashText == Self.scanningText { flashUntil = .distantPast }
            if announced != key {
                announced = key
                if r.gain < profile.maxGain {
                    flash(String(format: Self.loweredText + " %.0f dB: this song would clip", 20 * log10(profile.maxGain / r.gain)))
                } else if flashText?.hasPrefix(Self.loweredText) == true {
                    flashUntil = .distantPast   // that notice was about the previous hardware
                }
            }
        } catch {
            out.swap(nil, playing: false)
            pausedAt = pos
            state = .stopped
            flash("\(error)", seconds: 8)
        }
    }

    // MARK: Song level

    /// Starts measuring, or re-ranks a measurement already running. Whatever the listener is
    /// waiting for goes first; switching back and forth only reorders the queue.
    private func measureLevel(of m: MIDIFile, for key: LevelKey, urgent: Bool) {
        if urgent {
            for (other, job) in scans where other != key && job.urgent { job.urgent = false }
        }
        if let job = scans[key] {
            if urgent && !job.urgent { job.urgent = true }
            return
        }
        scans[key] = scanner.measure(midi: m, profile: key.profile, mapper: key.mapper,
                                     sampleRate: AudioOut.sampleRate, urgent: urgent) { [weak self] job, result in
            self?.levelMeasured(result, for: key, job: job)
        }
    }

    private func measureOtherHardware(_ m: MIDIFile) {
        for p in Profile.allCases where p != profile && p.level == .measured {
            let key = LevelKey(profile: p, mapper: m.resolve(mapper, for: p))
            if knownPeak(key) == nil && !unmeasurable.contains(key) { measureLevel(of: m, for: key, urgent: false) }
        }
    }

    private func levelMeasured(_ result: Result<Float, Error>, for key: LevelKey, job: LevelScanner.Job) {
        guard scans[key] === job, let m = midi else { return }   // else: the file changed meanwhile
        scans[key] = nil
        let wanted = key == levelKey(m)
        if wanted && flashText == Self.scanningText { flashUntil = .distantPast }
        switch result {
        case .success(let peak):
            peaks[key] = peak
            unmeasurable.remove(key)
            if let id = storeID(key) { LevelStore.save(peak, for: id) }
            if wanted { reloadKeepingPosition() }
        case .failure(let error):
            guard wanted else { unmeasurable.insert(key); return }
            let pos = position
            out.swap(nil, playing: false)
            pausedAt = pos
            state = .stopped
            flash("\(error)", seconds: 8)
        }
    }

    /// Drops measured levels (and stops running measurements) for the matching hardware.
    private func forgetLevels(where match: (Profile) -> Bool) {
        for (key, job) in scans where match(key.profile) {
            job.cancel()
            scans[key] = nil
        }
        peaks = peaks.filter { !match($0.key.profile) }
        unmeasurable = unmeasurable.filter { !match($0.profile) }
        let waiting = midi.map { scans[levelKey($0)] != nil } ?? false
        if !waiting && flashText == Self.scanningText { flashUntil = .distantPast }
    }

    // MARK: Transport

    func play() {
        guard midi != nil else { return }
        if out.hasRenderer {
            try? out.start()
            out.setPlaying(true)
            state = .playing
        } else {
            rebuild(at: pausedAt, then: .playing)
        }
    }

    func pause() {
        guard state == .playing else { return }
        pausedAt = position
        out.setPlaying(false)
        state = .paused
    }

    func togglePlay() { state == .playing ? pause() : play() }

    func stop() {
        guard midi != nil else { return }
        rebuild(at: 0, then: .stopped)
    }

    func seek(to seconds: Double) {
        guard midi != nil else { return }
        let s = min(max(0, seconds), duration)
        pausedAt = s
        out.seek(to: s, resume: state == .playing)
        if state == .stopped { state = .paused }
    }

    func setProfile(_ p: Profile) {
        guard p != profile else { return }
        if p == .soundCanvas { previousProfile = profile }
        if flashText == Self.starting { flashUntil = .distantPast }
        profile = p
        warmCanvas()
        if savesSettings { UserDefaults.standard.set(p.rawValue, forKey: "profile") }
        reloadKeepingPosition()
    }

    func setMapper(_ m: MapperMode) {
        guard m != mapper else { return }
        mapper = m
        UserDefaults.standard.set(m.rawValue, forKey: "mapper")
        reloadKeepingPosition()
    }

    func setCheapSpeakers(_ on: Bool) {
        cheapSpeakers = on
        UserDefaults.standard.set(on, forKey: "cheapSpeakers")
        out.setCheapSpeakers(on)
    }

    func soundFontChanged() {
        forgetLevels { $0 == .win98 }
        if profile == .win98 { reloadKeepingPosition() }
    }

    private func reloadKeepingPosition() {
        guard midi != nil else { return }
        let pos = position
        let next: State = state == .playing ? .playing : (state == .paused || pos > 0.05 ? .paused : .stopped)
        rebuild(at: pos, then: next, keepingAudio: true)
    }

    /// Called ~30 times a second from the UI timer.
    func tick() {
        if out.takeFinished() { stop() }
    }

    // MARK: Export

    func export(to url: URL, completion: @escaping (String) -> Void) {
        guard let m = midi else { return }
        let p = profile, mode = m.resolve(mapper, for: profile), cheap = cheapSpeakers
        let peak = knownPeak(levelKey(m))
        DispatchQueue.global(qos: .userInitiated).async {
            let message: String
            do {
                try Exporter.render(midi: m, profile: p, mapper: mode, cheapSpeakers: cheap, peak: peak, to: url)
                message = "Saved \(url.lastPathComponent)"
            } catch {
                message = "Export failed: \(error)"
            }
            DispatchQueue.main.async { completion(message) }
        }
    }
}

/// Measured song levels, kept between launches so a song played before starts at once.
enum LevelStore {
    private static let defaultsKey = "songLevels.v2"   // v2: fixed 8 slices (v1 used one per core)
    private static let limit = 5000

    static func peak(for id: String) -> Float? {
        (UserDefaults.standard.dictionary(forKey: defaultsKey)?[id] as? Double).map { Float($0) }
    }

    static func save(_ peak: Float, for id: String) {
        var all = UserDefaults.standard.dictionary(forKey: defaultsKey) ?? [:]
        if all.count >= limit { all.removeAll() }   // only a cache: start over rather than grow forever
        all[id] = Double(peak)
        UserDefaults.standard.set(all, forKey: defaultsKey)
    }
}

enum Exporter {
    /// `peak` is the song's measured level if already known; otherwise it is measured here.
    /// Returns the gain the song was rendered at.
    @discardableResult
    static func render(midi: MIDIFile, profile: Profile, mapper: MapperMode, cheapSpeakers: Bool,
                       peak known: Float? = nil, to url: URL) throws -> Float {
        let sr = AudioOut.sampleRate
        let peak = try profile.level == .measured ? known ?? SongLevel.measurePeak(midi: midi, profile: profile, mapper: mapper, sampleRate: sr) : 0
        let gain = SongLevel.gain(for: profile, peak: peak)
        let engine = try profile.makeEngine(midi: midi, smf: midi.smfData(for: mapper), sampleRate: sr, mapper: mapper)
        let renderer = Renderer(engine: engine, profile: profile, gain: gain, sampleRate: sr)
        renderer.cheapSpeakers = cheapSpeakers
        let fmt = AVAudioFormat(standardFormatWithSampleRate: sr, channels: 2)!
        let settings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sr,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        let chunk = 4096
        guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(chunk)),
              let ch = buf.floatChannelData else { throw EngineError.failed("audio buffer") }
        let maxFrames = Int((midi.duration + 15) * sr)
        var total = 0
        while total < maxFrames {
            let n = renderer.render(ch[0], ch[1], frames: chunk)
            if n == 0 { break }
            buf.frameLength = AVAudioFrameCount(n)
            try file.write(from: buf)
            total += n
        }
        return gain
    }
}
