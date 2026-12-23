#!/usr/bin/env python3
"""Writes Sources/CSpeakers/pcspeaker_model.h: the PC speaker's drive circuit, cone and case as
numbers the C code can use without a maths library (so the Mac and WebAssembly builds agree to
the last bit). Run it after changing a parameter below, then rebuild and refresh the goldens.

    python3 -I scripts/pcspeaker-model.py            # rewrite the header
    python3 -I scripts/pcspeaker-model.py --response # print the modelled frequency response

docs/PLAN-pc-speaker.md says where each number comes from.
"""
import cmath
import math
import os
import sys

RATE = 44100
OVERSAMPLE = 4
FS = RATE * OVERSAMPLE

# ---- The hardware ----

# IBM 5150 system board, sheet 8: +5 V -> speaker -> R10 33 ohm -> SN75477 driver -> ground.
# (C9, 0.01 uF across the driver, turns over at 482 kHz with R10 and is left out.)
SUPPLY = 5.0             # volts
DRIVER_SATURATION = 0.25 # volts across the 75477's output transistor at this current
SERIES_R = 33.0          # ohms, R10
COIL_R = 7.2             # ohms, the DC resistance of a nominal 8 ohm voice coil
COIL_L = 0.2e-3          # henries

# The speaker: a 57 mm (2.25 inch) 8 ohm paper cone with a small magnet. IBM published no
# figures, so these are from data sheets of the same kind of part (Shogyo GC0571X paper cone,
# 380 Hz; Visaton FRS 5 for the coil and the mechanical Q).
F_RESONANCE = 400.0      # Hz, in free air
Q_MECHANICAL = 4.0       # the suspension's own losses
Q_ELECTRICAL = 3.0       # the motor's braking if the coil were shorted

# What the cone and its mounting do to the sound, as (type, Hz, Q, dB).
ACOUSTIC = [
    # No baffle to speak of: sound from the back of the cone leaks round through the case and
    # cancels the front below about c/6D, for a path D of a quarter of a metre.
    ("highpass1", 220.0, 0, 0),
    # Cone break-up, after the published curve of a 57 mm paper cone: a dip near 1 kHz, a notch
    # near 3 kHz, a sharp peak at 4 kHz, then 15 to 20 dB down by 10 kHz.
    ("peak", 1000.0, 2.0, -5.0),
    ("peak", 3000.0, 4.0, -4.0),
    ("peak", 4000.0, 5.0, 3.0),
    ("lowpass", 4800.0, 1.2, 0),
    ("lowpass1", 5500.0, 0, 0),
]

LEVEL = 0.12             # scales the output; see the plan for how it was set
TAIL_SECONDS = 0.1       # ring-out rendered after the song

# ---- Derived ----

def driven_q_electrical():
    """The driver is a switch to ground behind 33 ohms, close to a current source, so the
    motor brakes the cone far less than it would on an amplifier."""
    return Q_ELECTRICAL * (COIL_R + SERIES_R) / COIL_R


def total_q(closed=0.5):
    """The resonance's Q when the driver conducts for this fraction of the time. With the
    driver off the coil is open and only the suspension damps the cone."""
    return 1 / (1 / Q_MECHANICAL + closed / driven_q_electrical())


def biquad(kind, hz, q, db):
    """RBJ cookbook filters at the oversampled rate, normalized by a0: (b0, b1, b2, a1, a2)."""
    w = 2 * math.pi * hz / FS
    if kind == "highpass1":
        k = math.tan(w / 2)
        return (1 / (1 + k), -1 / (1 + k), 0.0, (k - 1) / (k + 1), 0.0)
    if kind == "lowpass1":
        k = math.tan(w / 2)
        return (k / (1 + k), k / (1 + k), 0.0, (k - 1) / (k + 1), 0.0)
    alpha = math.sin(w) / (2 * q)
    cos = math.cos(w)
    if kind == "peak":
        a = 10 ** (db / 40)
        b = (1 + alpha * a, -2 * cos, 1 - alpha * a)
        den = (1 + alpha / a, -2 * cos, 1 - alpha / a)
    elif kind == "lowpass":
        b = ((1 - cos) / 2, 1 - cos, (1 - cos) / 2)
        den = (1 + alpha, -2 * cos, 1 - alpha)
    elif kind == "highpass":
        b = ((1 + cos) / 2, -(1 + cos), (1 + cos) / 2)
        den = (1 + alpha, -2 * cos, 1 - alpha)
    else:
        raise ValueError(kind)
    return (b[0] / den[0], b[1] / den[0], b[2] / den[0], den[1] / den[0], den[2] / den[0])


def stages():
    # The coil's inductance against all the resistance in the loop.
    corner = (COIL_R + SERIES_R) / (2 * math.pi * COIL_L)
    out = [biquad("lowpass1", corner, 0, 0)] if corner < FS / 2 else []
    return out + [biquad(*stage) for stage in ACOUSTIC]


def bessel_i0(x):
    total = term = 1.0
    for k in range(1, 60):
        term *= (x / (2 * k)) ** 2
        total += term
    return total


TAPS = 72

def fir():
    """Kaiser-windowed low-pass for the 4:1 step down: flat to 16 kHz, 80 dB down from 28.1 kHz,
    where what folds back would land below 16 kHz."""
    beta = 0.1102 * (80 - 8.7)
    cutoff = (16000 + 28100) / 2 / FS
    middle = (TAPS - 1) / 2
    taps = []
    for i in range(TAPS):
        t = i - middle
        ideal = 2 * cutoff * (1.0 if t == 0 else math.sin(2 * math.pi * cutoff * t) / (2 * math.pi * cutoff * t))
        window = bessel_i0(beta * math.sqrt(1 - (t / middle) ** 2)) / bessel_i0(beta)
        taps.append(ideal * window)
    total = sum(taps)
    return [t / total for t in taps]


def cone_response(hz):
    """Pressure for coil current: the cone's acceleration, 1 well above the resonance."""
    s = 1j * hz / F_RESONANCE
    return s * s / (s * s + s / total_q() + 1)


def response(hz):
    z = cmath.exp(-2j * math.pi * hz / FS)
    h = cone_response(hz)
    for b0, b1, b2, a1, a2 in stages():
        h *= (b0 + b1 * z + b2 * z * z) / (1 + a1 * z + a2 * z * z)
    return h


def header():
    current = (SUPPLY - DRIVER_SATURATION) / (SERIES_R + COIL_R)
    w = 2 * math.pi * F_RESONANCE / FS
    lines = [
        "// Made by scripts/pcspeaker-model.py. Change the parameters there, not here.",
        "//",
        f"// Drive: {current * 1000:.0f} mA pulses ({SUPPLY:g} V through {SERIES_R:g} + {COIL_R:g} ohms).",
        f"// Cone: resonance {F_RESONANCE:g} Hz; Q {total_q(1):.2f} while the driver conducts, "
        f"{total_q(0):.2f} while it doesn't.",
        "#ifndef RETROMIDI_PCSPEAKER_MODEL_H",
        "#define RETROMIDI_PCSPEAKER_MODEL_H",
        "",
        f"#define RM_PCSPK_TAPS {TAPS}",
        f"#define RM_PCSPK_STAGES {len(stages())}",
        f"#define RM_PCSPK_TAIL_FRAMES {round(TAIL_SECONDS * RATE)}",
        "",
        "// The 4:1 low-pass from the oversampled rate.",
        "static const double rm_pcspk_fir[RM_PCSPK_TAPS] = {",
    ]
    taps = fir()
    for i in range(0, TAPS, 3):
        lines.append("    " + " ".join(f"{t!r}," for t in taps[i:i + 3]))
    lines += [
        "};",
        "",
        "// Coil inductance, the open back, then the cone's break-up: {b0, b1, b2, a1, a2}.",
        "static const double rm_pcspk_stage[RM_PCSPK_STAGES][5] = {",
    ]
    for stage in stages():
        lines.append("    {" + ", ".join(repr(c) for c in stage) + "},")
    lines += [
        "};",
        "",
        "typedef struct {",
        "    double x, v;                        // cone position and velocity, per subsample",
        "    double z[RM_PCSPK_STAGES][2];",
        "} rm_pcspk_cone;",
        "",
        "// The cone at rest with the given steady current (0...1) in the coil.",
        "static inline void rm_pcspk_cone_reset(rm_pcspk_cone *c, double current) {",
        "    rm_pcspk_cone rest = {current, 0, {{0}}};",
        "    *c = rest;",
        "}",
        "",
        "// One subsample. `current` is the fraction of it the driver conducted, 0...1. Returns sound",
        "// pressure. The cone is a mass on a spring, pushed by the coil current; the motor only",
        "// brakes it while the driver conducts. Pressure follows the cone's acceleration.",
        "static inline double rm_pcspk_cone_step(rm_pcspk_cone *c, double current) {",
        f"    const double spring = {w * w!r};     // (2 pi f0 / rate)^2",
        f"    const double loss = {w / Q_MECHANICAL!r};       // 2 pi f0 / rate / Qms",
        f"    const double brake = {w / driven_q_electrical()!r};     // the same for the motor, as driven",
        f"    const double level = {LEVEL / (w * w)!r};",
        "    double a = spring * (current - c->x) - (loss + current * brake) * c->v;",
        "    c->v += a;",
        "    c->x += c->v;",
        "    double y = a * level;",
        "    for (int i = 0; i < RM_PCSPK_STAGES; i++) {",
        "        const double *k = rm_pcspk_stage[i];",
        "        double out = k[0] * y + c->z[i][0];",
        "        c->z[i][0] = k[1] * y - k[3] * out + c->z[i][1];",
        "        c->z[i][1] = k[2] * y - k[4] * out;",
        "        y = out;",
        "    }",
        "    return y;",
        "}",
        "",
        "#endif",
        "",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    if "--response" in sys.argv:
        print(f"Q playing a tone: {total_q():.2f}")
        for hz in (50, 100, 200, 300, 400, 500, 700, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 8000, 10000, 16000):
            print(f"{hz:6d} Hz  {20 * math.log10(abs(response(hz))):6.1f} dB")
    else:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "Sources", "CSpeakers", "pcspeaker_model.h")
        open(path, "w").write(header())
        print("Wrote", os.path.normpath(path))
