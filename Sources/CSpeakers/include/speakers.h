// The "cheap speakers" filter, shared by the Mac app and the web version so both produce exactly
// the same samples. See speakers.c.
#ifndef RETROMIDI_SPEAKERS_H
#define RETROMIDI_SPEAKERS_H
#include "canvas.h"

typedef struct { float b0, b1, b2, a1, a2, z1, z2; } rm_biquad;
typedef struct { rm_biquad left[6], right[6]; } rm_speakers;

/// Sets up the filter for 44.1 kHz, the only rate either app uses.
void rm_speakers_init(rm_speakers *s);
/// Filters `frames` stereo frames in place.
void rm_speakers_process(rm_speakers *s, float *left, float *right, int frames);

#endif
