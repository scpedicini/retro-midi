#pragma once
typedef struct { float x[2], y[2]; } rm_dc;
void rm_dc_filter(rm_dc *state, float *stereo, int frames);
