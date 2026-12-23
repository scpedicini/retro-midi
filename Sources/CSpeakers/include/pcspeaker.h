// The IBM PC's internal speaker playing a MIDI file: one 8253 timer square wave, arranged the
// way PC speaker music was written (one line at a time, pitch-slide drums), through a model of the
// drive circuit and the 2.25-inch cone. Shared by the Mac app and the web version so both
// produce exactly the same samples. See pcspeaker.c and docs/PLAN-pc-speaker.md.
#ifndef RETROMIDI_PCSPEAKER_H
#define RETROMIDI_PCSPEAKER_H

typedef struct rm_pcspk rm_pcspk;

/// Reads a Standard MIDI File (plain SMF, not RIFF-wrapped). NULL if it can't be read or memory
/// runs out. The output is always 44.1 kHz.
rm_pcspk *rm_pcspk_new(const unsigned char *smf, int length);
void rm_pcspk_free(rm_pcspk *p);

/// Seconds: the file's length, and where playback is.
double rm_pcspk_duration(const rm_pcspk *p);
double rm_pcspk_position(const rm_pcspk *p);
void rm_pcspk_seek(rm_pcspk *p, double seconds);

/// Renders up to `frames` frames (the same mono signal in both buffers). Returns how many were
/// produced; 0 means the song and the cone's ring-out are over.
int rm_pcspk_render(rm_pcspk *p, float *left, float *right, int frames);

/// What the timer is doing on the current 120 Hz tick, for tests: the divisor written to the
/// 8253 (0 when the speaker is off).
int rm_pcspk_divisor(const rm_pcspk *p);

#endif
