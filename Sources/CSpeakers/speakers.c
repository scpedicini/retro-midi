// A pair of cheap mid-90s plastic desktop speakers: no bass, no top end, a honky midrange,
// a boxy cabinet resonance, a narrow stereo image, and a little distortion when pushed.
//
// Written in C and compiled into both the Mac app and the web version (WebAssembly), so the two
// produce bit-identical output. That needs two things the platforms' maths libraries don't give:
// - fixed filter coefficients rather than ones computed with cosf/sinf/powf, whose last bit
//   differs between Apple's library and others;
// - musl's tanhf (below), which uses only + - * /. Built without fused multiply-adds
//   (-ffp-contract=off), it gives the same result everywhere.
#include <stdint.h>
#include "speakers.h"

// RBJ-cookbook biquads at 44.1 kHz, normalized by a0, as float bit patterns {b0, b1, b2, a1, a2}.
// These are exactly what the original Swift code computed (Biquad.highpass etc. in git history).
static const uint32_t coefficients[4][5] = {
    /* highpass 170 Hz, Q 0.707 */ {0x3f7ba6fa, 0xbffba6fa, 0x3f7ba6fa, 0xbffb9d87, 0x3f7760d9},
    /* peaking 380 Hz, Q 1.4, +3 dB (cabinet box resonance) */ {0x3f80d84f, 0xbffb88de, 0x3f761e1b, 0xbffb88de, 0x3f77ceb6},
    /* peaking 1900 Hz, Q 1.0, +5 dB (cone break-up honk) */ {0x3f891400, 0xbfe032b6, 0x3f3f2fb6, 0xbfe032b6, 0x3f5157b6},
    /* lowpass 6800 Hz, Q 0.707 */ {0x3e0c4bc5, 0x3e8c4bc5, 0x3e0c4bc5, 0xbf3728f8, 0x3e86e97c},
};
// The chain: highpass twice, the two peaks, lowpass twice.
static const int chain[6] = {0, 0, 1, 2, 3, 3};

static float from_bits(uint32_t i) { union { uint32_t i; float f; } u = {i}; return u.f; }

void rm_speakers_init(rm_speakers *s) {
    for (int k = 0; k < 6; k++) {
        const uint32_t *c = coefficients[chain[k]];
        rm_biquad b = {from_bits(c[0]), from_bits(c[1]), from_bits(c[2]), from_bits(c[3]), from_bits(c[4]), 0, 0};
        s->left[k] = b;
        s->right[k] = b;
    }
}

// Transposed direct form II.
static inline float biquad(rm_biquad *q, float x) {
    float y = q->b0 * x + q->z1;
    q->z1 = q->b1 * x - q->a1 * y + q->z2;
    q->z2 = q->b2 * x - q->a2 * y;
    return y;
}

// expm1f and tanhf from musl 1.2 (src/math), MIT licence; expm1f originally from FreeBSD,
// Copyright (C) 1993 by Sun Microsystems, Inc. (see LICENSE-musl.txt). Only renamed, with
// float_t written as float and the subnormal FORCE_EVALs removed (they only raise FP flags).
static const float
ln2_hi = 6.9313812256e-01f, /* 0x3f317180 */
ln2_lo = 9.0580006145e-06f, /* 0x3717f7d1 */
invln2 = 1.4426950216e+00f, /* 0x3fb8aa3b */
Q1 = -3.3333212137e-2f,     /* -0x888868.0p-28 */
Q2 = 1.5807170421e-3f;      /*  0xcf3010.0p-33 */

static float rm_expm1f(float x) {
    float y, hi, lo, c, t, e, hxs, hfx, r1, twopk;
    union { float f; uint32_t i; } u = {x};
    uint32_t hx = u.i & 0x7fffffff;
    int k, sign = u.i >> 31;

    /* filter out huge and non-finite argument */
    if (hx >= 0x4195b844) { /* if |x|>=27*ln2 */
        if (hx > 0x7f800000) /* NaN */
            return x;
        if (sign)
            return -1;
        if (hx > 0x42b17217) { /* x > log(FLT_MAX) */
            x *= 0x1p127f;
            return x;
        }
    }

    /* argument reduction */
    if (hx > 0x3eb17218) {     /* if  |x| > 0.5 ln2 */
        if (hx < 0x3F851592) { /* and |x| < 1.5 ln2 */
            if (!sign) {
                hi = x - ln2_hi;
                lo = ln2_lo;
                k = 1;
            } else {
                hi = x + ln2_hi;
                lo = -ln2_lo;
                k = -1;
            }
        } else {
            k = invln2 * x + (sign ? -0.5f : 0.5f);
            t = k;
            hi = x - t * ln2_hi; /* t*ln2_hi is exact here */
            lo = t * ln2_lo;
        }
        x = hi - lo;
        c = (hi - x) - lo;
    } else if (hx < 0x33000000) { /* when |x|<2**-25, return x */
        return x;
    } else
        k = 0;

    /* x is now in primary range */
    hfx = 0.5f * x;
    hxs = x * hfx;
    r1 = 1.0f + hxs * (Q1 + hxs * Q2);
    t = 3.0f - r1 * hfx;
    e = hxs * ((r1 - t) / (6.0f - x * t));
    if (k == 0) /* c is 0 */
        return x - (x * e - hxs);
    e = x * (e - c) - c;
    e -= hxs;
    /* exp(x) ~ 2^k (x_reduced - e + 1) */
    if (k == -1)
        return 0.5f * (x - e) - 0.5f;
    if (k == 1) {
        if (x < -0.25f)
            return -2.0f * (e - (x + 0.5f));
        return 1.0f + 2.0f * (x - e);
    }
    u.i = (0x7f + k) << 23; /* 2^k */
    twopk = u.f;
    if (k < 0 || k > 56) { /* suffice to return exp(x)-1 */
        y = x - e + 1.0f;
        if (k == 128)
            y = y * 2.0f * 0x1p127f;
        else
            y = y * twopk;
        return y - 1.0f;
    }
    u.i = (0x7f - k) << 23; /* 2^-k */
    if (k < 23)
        y = (x - e + (1 - u.f)) * twopk;
    else
        y = (x - (e + u.f) + 1) * twopk;
    return y;
}

static float rm_tanhf(float x) {
    union { float f; uint32_t i; } u = {.f = x};
    uint32_t w;
    int sign;
    float t;

    /* x = |x| */
    sign = u.i >> 31;
    u.i &= 0x7fffffff;
    x = u.f;
    w = u.i;

    if (w > 0x3f0c9f54) {
        /* |x| > log(3)/2 ~= 0.5493 or nan */
        if (w > 0x41200000) {
            /* |x| > 10 */
            t = 1 + 0 / x;
        } else {
            t = rm_expm1f(2 * x);
            t = 1 - 2 / (t + 2);
        }
    } else if (w > 0x3e82c578) {
        /* |x| > log(5/3)/2 ~= 0.2554 */
        t = rm_expm1f(2 * x);
        t = t / (t + 2);
    } else if (w >= 0x00800000) {
        /* |x| >= 0x1p-126 */
        t = rm_expm1f(-2 * x);
        t = -t / (t + 2);
    } else {
        /* |x| is subnormal */
        t = x;
    }
    return sign ? -t : t;
}

void rm_speakers_process(rm_speakers *s, float *l, float *r, int frames) {
    const float width = 0.35f, drive = 1.8f;
    for (int i = 0; i < frames; i++) {
        float mid = (l[i] + r[i]) * 0.5f;
        float side = (l[i] - r[i]) * 0.5f * width;
        float a = mid + side, b = mid - side;
        for (int k = 0; k < 6; k++) {
            a = biquad(&s->left[k], a);
            b = biquad(&s->right[k], b);
        }
        l[i] = rm_tanhf(a * drive) / drive;
        r[i] = rm_tanhf(b * drive) / drive;
    }
}
