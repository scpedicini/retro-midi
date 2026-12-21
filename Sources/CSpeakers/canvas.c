#include "canvas.h"

// 5 Hz DC blocker at 44.1 kHz. Subtract the settled DAC offset before
// differencing so zero-initialized state is already primed.
void rm_dc_filter(rm_dc *state, float *stereo, int frames) {
    for (int i = 0; i < frames * 2; ++i) {
        int channel = i & 1;
        float sample = stereo[i] - 0.015625f;
        float filtered = sample - state->x[channel] + 0.99928787f * state->y[channel];
        state->x[channel] = sample;
        state->y[channel] = filtered;
        stereo[i] = filtered;
    }
}
