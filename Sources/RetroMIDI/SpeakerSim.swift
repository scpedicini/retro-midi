import Foundation

/// RBJ-cookbook biquad, transposed direct form II.
struct Biquad {
    var b0: Float = 1, b1: Float = 0, b2: Float = 0, a1: Float = 0, a2: Float = 0
    var z1: Float = 0, z2: Float = 0

    @inline(__always) mutating func process(_ x: Float) -> Float {
        let y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        return y
    }

    private static func make(_ b0: Float, _ b1: Float, _ b2: Float, _ a0: Float, _ a1: Float, _ a2: Float) -> Biquad {
        Biquad(b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0)
    }

    static func lowpass(_ f: Float, q: Float, sr: Float) -> Biquad {
        let w = 2 * Float.pi * f / sr, c = cos(w), alpha = sin(w) / (2 * q)
        return make((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + alpha, -2 * c, 1 - alpha)
    }

    static func highpass(_ f: Float, q: Float, sr: Float) -> Biquad {
        let w = 2 * Float.pi * f / sr, c = cos(w), alpha = sin(w) / (2 * q)
        return make((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + alpha, -2 * c, 1 - alpha)
    }

    static func peaking(_ f: Float, q: Float, gainDB: Float, sr: Float) -> Biquad {
        let a = pow(10, gainDB / 40), w = 2 * Float.pi * f / sr, c = cos(w), alpha = sin(w) / (2 * q)
        return make(1 + alpha * a, -2 * c, 1 - alpha * a, 1 + alpha / a, -2 * c, 1 - alpha / a)
    }
}

/// A pair of cheap mid-90s plastic desktop speakers: no bass, no top end, a honky midrange,
/// a boxy cabinet resonance, a narrow stereo image, and a little distortion when pushed.
struct SpeakerSim {
    private var left: [Biquad]
    private var right: [Biquad]
    private let width: Float = 0.35
    private let drive: Float = 1.8
    private let makeup: Float = 1.0

    init(sampleRate sr: Float) {
        let chain = [
            Biquad.highpass(170, q: 0.707, sr: sr),
            Biquad.highpass(170, q: 0.707, sr: sr),
            Biquad.peaking(380, q: 1.4, gainDB: 3, sr: sr),     // cabinet box resonance
            Biquad.peaking(1900, q: 1.0, gainDB: 5, sr: sr),    // cone break-up honk
            Biquad.lowpass(6800, q: 0.707, sr: sr),
            Biquad.lowpass(6800, q: 0.707, sr: sr),
        ]
        left = chain
        right = chain
    }

    mutating func process(_ l: UnsafeMutablePointer<Float>, _ r: UnsafeMutablePointer<Float>, frames: Int) {
        for i in 0..<frames {
            let mid = (l[i] + r[i]) * 0.5
            let side = (l[i] - r[i]) * 0.5 * width
            var a = mid + side, b = mid - side
            for k in 0..<left.count {
                a = left[k].process(a)
                b = right[k].process(b)
            }
            l[i] = tanh(a * makeup * drive) / drive
            r[i] = tanh(b * makeup * drive) / drive
        }
    }
}
