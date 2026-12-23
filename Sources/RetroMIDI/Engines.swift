import Foundation
import CEngines
import CSpeakers

enum EngineError: Error, CustomStringConvertible {
    case failed(String)
    var description: String {
        switch self { case .failed(let s): return s }
    }
}

/// The sound setups. Each one names the real hardware and driver data it reproduces.
enum Profile: Int, CaseIterable {
    case win31 = 0, win95, win98, soundCanvas, pcSpeaker

    enum Level: Equatable { case measured, fixed(Float) }
    /// A speaker driven by one bit has a single loudness, so it needs no measuring either.
    var level: Level { self == .soundCanvas || self == .pcSpeaker ? .fixed(maxGain) : .measured }

    var radioLabel: String {
        switch self {
        case .win31: return "Windows 3.1 - Sound Blaster (OPL2 FM)"
        case .win95: return "Windows 95 - Sound Blaster 16 (OPL3 FM)"
        case .win98: return "Windows 98/XP - GS Wavetable SW Synth"
        case .soundCanvas: return "Roland Sound Canvas"
        case .pcSpeaker: return "IBM PC Speaker"
        }
    }

    var shortName: String {
        switch self {
        case .win31: return "Win31 OPL2"
        case .win95: return "Win95 OPL3"
        case .win98: return "Win98 GS"
        case .soundCanvas: return "Roland Sound Canvas"
        case .pcSpeaker: return "PC Speaker"
        }
    }

    var hardwareLine: String {
        switch self {
        case .win31: return "Sound Blaster 2.0 / Yamaha YM3812 (OPL2)"
        case .win95: return "Sound Blaster 16 / Yamaha YMF262 (OPL3)"
        case .win98: return "Microsoft GS Wavetable SW Synth"
        case .soundCanvas: return "Roland Sound Canvas"
        case .pcSpeaker: return "IBM PC speaker / Intel 8253 timer"
        }
    }

    var voiceLine: String {
        switch self {
        case .win31: return "MSADLIB.DRV patches, mono"
        case .win95: return "Win9x FM driver patches (Fat Man)"
        case .win98: return "Roland GS samples (GM.DLS)"
        case .soundCanvas: return "Original Roland ROMs (emulated)"
        case .pcSpeaker: return "Single-voice square wave, mono"
        }
    }

    /// The loudest this profile plays, chosen so sparse songs are similar in loudness on all three.
    /// A dense song would clip at this gain, so SongLevel turns it down.
    var maxGain: Float {
        switch self {
        case .win31: return 6.0
        case .win95: return 2.2
        case .win98: return 1.1
        case .soundCanvas: return 1.8
        case .pcSpeaker: return 1.0
        }
    }

    var mono: Bool { self == .win31 || self == .pcSpeaker }

    /// Engines are also built off the main thread (level scan, export), several at a time. The
    /// emulators set up shared tables the first time one is created, so each profile's first
    /// engine is built alone.
    private static let setupLock = NSLock()
    private static var warmedUp: Set<Profile> = []

    func makeEngine(midi: MIDIFile, smf: @autoclosure () -> Data, sampleRate: Double,
                    mapper: MapperMode = .auto, live: Bool = false) throws -> SynthEngine {
        if self == .soundCanvas {
            let score = try CanvasScore(midi, mapper: midi.resolve(mapper, for: self))
            if live { return SoundCanvasEngine(score: score) }
            return try CanvasRenderer(score: score, device: CanvasDevice())
        }
        let smf = smf()
        if self == .pcSpeaker { return try PCSpeakerEngine(smf: smf) }
        Self.setupLock.lock()
        if Self.warmedUp.contains(self) {
            Self.setupLock.unlock()
            return try buildEngine(midi: midi, smf: smf, sampleRate: sampleRate)
        }
        defer { Self.setupLock.unlock() }
        let engine = try buildEngine(midi: midi, smf: smf, sampleRate: sampleRate)
        Self.warmedUp.insert(self)
        return engine
    }

    private func buildEngine(midi: MIDIFile, smf: Data, sampleRate: Double) throws -> SynthEngine {
        switch self {
        case .soundCanvas, .pcSpeaker: preconditionFailure("Uses its own device")
        case .win31, .win95:
            return try ADLEngine(smf: smf, win31: self == .win31, sampleRate: sampleRate)
        case .win98:
            guard let sf = SoundFontLocator.path else {
                throw EngineError.failed("Windows 98 mode needs GM.SF2: use File > Locate GM.SF2...")
            }
            return try FluidEngine(midi: midi, smf: smf, soundFont: sf, sampleRate: sampleRate)
        }
    }
}

enum SoundFontLocator {
    static let defaultsKey = "gmSoundFontPath"
    /// Microsoft's gm.dls converted to gm.sf2 (SHA-256 c6d6d1d9...; the same file the app was tuned with).
    static let downloadPage = URL(string: "https://musical-artifacts.com/artifacts/713")!

    /// Where a chosen sound font is copied, so moving or deleting the original doesn't break it.
    static var storeFolder: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("RetroMIDI", isDirectory: true)
    }

    /// Set by `--render --sf2 <file>`: use this file instead of the adopted one.
    static var override: String?

    static var path: String? {
        if let override { return override }
        var candidates: [String] = []
        if let saved = UserDefaults.standard.string(forKey: defaultsKey) { candidates.append(saved) }
        candidates.append(storeFolder.appendingPathComponent("gm.sf2").path)
        return candidates.first { FileManager.default.fileExists(atPath: $0) }
    }

    /// Copies the chosen file into `storeFolder` (replacing any earlier one) and remembers it.
    static func adopt(_ url: URL) throws {
        let fm = FileManager.default
        try fm.createDirectory(at: storeFolder, withIntermediateDirectories: true)
        let dest = storeFolder.appendingPathComponent("gm." + url.pathExtension.lowercased())
        if url.standardizedFileURL.path != dest.standardizedFileURL.path {
            let staging = storeFolder.appendingPathComponent(".incoming-" + dest.lastPathComponent)
            try? fm.removeItem(at: staging)
            try fm.copyItem(at: url, to: staging)
            if fm.fileExists(atPath: dest.path) {
                _ = try fm.replaceItemAt(dest, withItemAt: staging)
            } else {
                try fm.moveItem(at: staging, to: dest)
            }
        }
        UserDefaults.standard.set(dest.path, forKey: defaultsKey)
    }

    /// Changes when a different sound font is chosen or the file is replaced.
    static var identity: String? {
        guard let p = path, let attrs = try? FileManager.default.attributesOfItem(atPath: p) else { return nil }
        let size = (attrs[.size] as? NSNumber)?.intValue ?? 0
        let modified = (attrs[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0
        return "\(p)|\(size)|\(Int(modified))"
    }
}

protocol SynthEngine: AnyObject {
    var position: Double { get }
    /// Song length as this engine measures it (it can differ from the file's after channel mapping).
    var duration: Double { get }
    /// Renders up to `frames` frames into L and R. Returns how many frames were produced;
    /// 0 means the song (including its release tail) is over.
    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, frames: Int) -> Int
    func seek(to seconds: Double)
    func setPlaying(_ playing: Bool)
}

extension SynthEngine {
    func setPlaying(_ playing: Bool) {}
}

// MARK: - OPL FM through libADLMIDI

final class ADLEngine: SynthEngine {
    private let device: UnsafeMutablePointer<ADL_MIDIPlayer>
    private var format = ADLMIDI_AudioFormat(type: ADLMIDI_SampleType_F32, containerSize: 4, sampleOffset: 4)
    private var ended = false
    private var lastSeekable: Double = 0
    private var pendingSeek: Double?   // applied on the audio thread at the start of the next block

    private let win31: Bool
    private var filter: RMCardFilter

    init(smf: Data, win31: Bool, sampleRate: Double) throws {
        self.win31 = win31
        filter = rm_card_filter(Int32(sampleRate))
        guard let dev = rm_fm_new(Int32(sampleRate), win31 ? 1 : 0) else {
            throw EngineError.failed(win31 ? "Could not start Windows 3.1 OPL2 playback" : "Could not start Windows 95 FM playback")
        }
        let rc = smf.withUnsafeBytes { adl_openData(dev, $0.baseAddress, UInt($0.count)) }
        if rc != 0 {
            let msg = String(cString: adl_errorInfo(dev))
            adl_close(dev)
            throw EngineError.failed("libADLMIDI: \(msg)")
        }
        lastSeekable = Self.lastSeekablePoint(smf: smf, sampleRate: sampleRate) ?? adl_totalTimeLength(dev)
        device = dev
    }

    deinit { adl_close(device) }

    /// libADLMIDI wraps to 0:00 when asked to seek past the song's last event, which can sit a
    /// second or more before its reported length. Finds the furthest point that seeks correctly.
    /// It probes a separate device: seeking leaves channel state (programs) behind that rewinding
    /// doesn't clear, so probing the playing device gave the first notes the wrong instruments.
    private static func lastSeekablePoint(smf: Data, sampleRate: Double) -> Double? {
        guard let probe = adl_init(Int(sampleRate)) else { return nil }
        defer { adl_close(probe) }
        adl_setLoopEnabled(probe, 0)
        let rc = smf.withUnsafeBytes { adl_openData(probe, $0.baseAddress, UInt($0.count)) }
        if rc != 0 { return nil }
        var lo = 0.0, hi = adl_totalTimeLength(probe)
        for _ in 0..<14 {
            let mid = (lo + hi) / 2
            adl_positionSeek(probe, mid)
            if abs(adl_positionTell(probe) - mid) < 0.01 { lo = mid } else { hi = mid }
        }
        return lo
    }

    var position: Double { pendingSeek ?? adl_positionTell(device) }
    var duration: Double { adl_totalTimeLength(device) }

    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, frames: Int) -> Int {
        if let target = pendingSeek {
            adl_panic(device)
            // Seeking replays events up to the target but keeps programs set later in the song,
            // so a seek back to the start would play its first notes with the wrong instruments.
            adl_reset(device)
            filter.left = 0
            filter.right = 0
            adl_positionSeek(device, target)
            pendingSeek = nil
        }
        if ended { return 0 }
        let samples = left.withMemoryRebound(to: UInt8.self, capacity: frames * 4) { l in
            right.withMemoryRebound(to: UInt8.self, capacity: frames * 4) { r in
                adl_playFormat(device, Int32(frames * 2), l, r, &format)
            }
        }
        let produced = max(0, Int(samples) / 2)
        if win31 { rm_card_process(&filter, left, right, Int32(produced)) }
        if produced < frames && adl_atEnd(device) != 0 { ended = produced == 0 }
        return produced
    }

    func seek(to seconds: Double) {
        pendingSeek = min(max(0, seconds), lastSeekable)
        ended = false
    }
}

// MARK: - The PC speaker (Sources/CSpeakers/pcspeaker.c, shared with the web version)

final class PCSpeakerEngine: SynthEngine {
    private let device: OpaquePointer
    private var pendingSeek: Double?   // applied on the audio thread at the start of the next block

    init(smf: Data) throws {
        let made = smf.withUnsafeBytes { rm_pcspk_new($0.bindMemory(to: UInt8.self).baseAddress, Int32($0.count)) }
        guard let made else { throw EngineError.failed("The PC speaker can't play this file") }
        device = made
    }

    deinit { rm_pcspk_free(device) }

    var position: Double { pendingSeek ?? rm_pcspk_position(device) }
    var duration: Double { rm_pcspk_duration(device) }

    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, frames: Int) -> Int {
        if let target = pendingSeek {
            rm_pcspk_seek(device, target)
            pendingSeek = nil
        }
        return Int(rm_pcspk_render(device, left, right, Int32(frames)))
    }

    func seek(to seconds: Double) { pendingSeek = seconds }
}

// MARK: - Sample playback through FluidSynth

final class FluidEngine: SynthEngine {
    private let settings: OpaquePointer
    private let synth: OpaquePointer
    private var player: OpaquePointer
    private let smf: Data
    private let midi: MIDIFile
    private let sampleRate: Double
    private var tailFrames: Int?      // reverb tail still to render after the last event
    private var ended = false
    private var pendingPosition: Double?   // shown until the pending seek has been rendered
    private var pendingSeekTick: Int?      // applied on the audio thread at the start of the next block
    private var loaded = false             // FluidSynth reads the file on the player's first block
    private let scratch = UnsafeMutablePointer<Float>.allocate(capacity: 128)

    private static let settingsLock = NSLock()

    private static let quietLogs: Void = {
        for level in [FLUID_DBG, FLUID_INFO, FLUID_WARN] {
            fluid_set_log_function(Int32(level.rawValue), nil, nil)
        }
    }()

    init(midi: MIDIFile, smf: Data, soundFont: String, sampleRate: Double) throws {
        _ = Self.quietLogs
        // FluidSynth's player rejects these while loading, which would otherwise just be silence.
        if midi.format == 2 { throw EngineError.failed("Win98 mode can't play format-2 MIDI files") }
        if midi.division & 0x8000 != 0 { throw EngineError.failed("Win98 mode can't play SMPTE-timed MIDI files") }
        self.midi = midi
        self.smf = smf
        self.sampleRate = sampleRate
        // Creating settings makes FluidSynth probe its audio drivers, which is not safe to do
        // from two threads at once (the level scan builds several engines together).
        Self.settingsLock.lock()
        let made = new_fluid_settings()
        Self.settingsLock.unlock()
        guard let s = made else { throw EngineError.failed("FluidSynth failed to start") }
        settings = s
        fluid_settings_setnum(s, "synth.sample-rate", sampleRate)
        fluid_settings_setnum(s, "synth.gain", 0.45)
        fluid_settings_setint(s, "synth.chorus.active", 0)
        fluid_settings_setint(s, "synth.reverb.active", 1)
        fluid_settings_setnum(s, "synth.reverb.room-size", 0.35)
        fluid_settings_setnum(s, "synth.reverb.damp", 0.4)
        fluid_settings_setnum(s, "synth.reverb.width", 0.6)
        fluid_settings_setnum(s, "synth.reverb.level", 0.3)
        fluid_settings_setstr(s, "player.timing-source", "sample")
        guard let sy = new_fluid_synth(s) else {
            delete_fluid_settings(s)
            throw EngineError.failed("FluidSynth failed to start")
        }
        synth = sy
        if fluid_synth_sfload(sy, soundFont, 1) == FLUID_FAILED {
            delete_fluid_synth(sy)
            delete_fluid_settings(s)
            throw EngineError.failed("Can't load \((soundFont as NSString).lastPathComponent)")
        }
        // Microsoft's software synth used simple interpolation; linear keeps a little of its grit.
        fluid_synth_set_interp_method(sy, -1, Int32(FLUID_INTERP_LINEAR.rawValue))
        player = Self.makePlayer(synth: sy, smf: smf)
    }

    private static func makePlayer(synth: OpaquePointer, smf: Data) -> OpaquePointer {
        let p = new_fluid_player(synth)!
        _ = smf.withUnsafeBytes { fluid_player_add_mem(p, $0.baseAddress, $0.count) }
        fluid_player_play(p)
        return p
    }

    deinit {
        fluid_player_stop(player)
        delete_fluid_player(player)
        delete_fluid_synth(synth)
        delete_fluid_settings(settings)
        scratch.deallocate()
    }

    var duration: Double { midi.duration }

    var position: Double {
        if let p = pendingPosition { return p }
        return min(midi.duration, midi.seconds(atTick: Int(fluid_player_get_current_tick(player))))
    }

    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, frames: Int) -> Int {
        if let tick = pendingSeekTick {
            if !loaded {
                // The player ignores seeks until it has loaded the file, which happens on its
                // first block. Spend one silent block on that; notes it starts are cut.
                fluid_synth_write_float(synth, 64, scratch, 0, 1, scratch + 64, 0, 1)
                fluid_synth_all_sounds_off(synth, -1)
                loaded = true
            }
            fluid_player_seek(player, Int32(tick))
            pendingSeekTick = nil
        }
        if ended { return 0 }
        fluid_synth_write_float(synth, Int32(frames), left, 0, 1, right, 0, 1)
        loaded = true
        pendingPosition = nil
        if tailFrames == nil {
            // Past the last event and every voice has finished (or 3 s have passed): let the reverb ring briefly.
            let tick = Int(fluid_player_get_current_tick(player))
            let done = fluid_player_get_status(player) == Int32(FLUID_PLAYER_DONE.rawValue)
            if done || tick >= midi.lastTick {
                let overrun = midi.seconds(atTick: tick) - midi.duration
                if done || fluid_synth_get_active_voice_count(synth) == 0 || overrun > 3 {
                    tailFrames = Int(sampleRate * 0.4)
                }
            }
        }
        if let t = tailFrames {
            tailFrames = t - frames
            if t - frames <= 0 { ended = true }
        }
        return frames
    }

    func seek(to seconds: Double) {
        fluid_synth_all_sounds_off(synth, -1)
        if ended || tailFrames != nil {
            fluid_player_stop(player)
            delete_fluid_player(player)
            player = Self.makePlayer(synth: synth, smf: smf)
            loaded = false
        }
        // Stored rather than sent now: FluidSynth refuses a seek while another is still pending.
        let target = min(max(0, seconds), max(0, midi.duration - 0.05))
        pendingSeekTick = midi.tick(atSeconds: target)
        pendingPosition = target
        ended = false
        tailFrames = nil
    }
}

// MARK: - Engine output -> song gain, mono, speakers

final class Renderer {
    let engine: SynthEngine
    let profile: Profile
    let gain: Float
    var cheapSpeakers = false
    private var speakers = SpeakerSim(sampleRate: 44100)

    init(engine: SynthEngine, profile: Profile, gain: Float, sampleRate: Double) {
        self.engine = engine
        self.profile = profile
        self.gain = gain
        self.speakers = SpeakerSim(sampleRate: Float(sampleRate))
    }

    func render(_ left: UnsafeMutablePointer<Float>, _ right: UnsafeMutablePointer<Float>, frames: Int) -> Int {
        var done = 0
        while done < frames {
            let n = engine.render(left + done, right + done, frames: frames - done)
            if n <= 0 { break }
            done += n
        }
        if done < frames {
            (left + done).update(repeating: 0, count: frames - done)
            (right + done).update(repeating: 0, count: frames - done)
        }
        let g = gain
        let mono = profile.mono
        for i in 0..<done {
            var l = left[i] * g, r = right[i] * g
            if mono { let m = (l + r) * 0.5; l = m; r = m }
            left[i] = l
            right[i] = r
        }
        if cheapSpeakers { speakers.process(left, right, frames: frames) }
        for i in 0..<frames {
            left[i] = min(1, max(-1, left[i]))
            right[i] = min(1, max(-1, right[i]))
        }
        return done
    }
}
