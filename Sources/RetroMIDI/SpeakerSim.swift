import CSpeakers

/// A pair of cheap mid-90s plastic desktop speakers: no bass, no top end, a honky midrange,
/// a boxy cabinet resonance, a narrow stereo image, and a little distortion when pushed.
/// The filter itself is C (Sources/CSpeakers), shared with the web version so both sound identical.
struct SpeakerSim {
    private var state = rm_speakers()

    /// The filter is fixed at 44.1 kHz, the app's only rate.
    init(sampleRate: Float) {
        assert(sampleRate == 44100, "SpeakerSim only supports 44.1 kHz")
        rm_speakers_init(&state)
    }

    mutating func process(_ l: UnsafeMutablePointer<Float>, _ r: UnsafeMutablePointer<Float>, frames: Int) {
        rm_speakers_process(&state, l, r, Int32(frames))
    }
}
