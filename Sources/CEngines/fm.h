// Shared by the Swift player and the WebAssembly shim. Keep playback, the level
// scan and WAV export on the same chip configuration and output filter.
#pragma once
#include "../../ThirdParty/libADLMIDI/include/adlmidi.h"
#include <math.h>
#include <stdlib.h>

static inline struct ADL_MIDIPlayer *rm_fm_new(int sample_rate, int win31) {
    struct ADL_MIDIPlayer *d = adl_init(sample_rate);
    if (!d) return NULL;
    // Never substitute an OPL3 if this build has no OPL2 emulator.
    if (win31) {
        if (adl_switchEmulator(d, ADLMIDI_EMU_MAME_OPL2) &&
            adl_switchEmulator(d, ADLMIDI_EMU_YMFM_OPL2)) goto fail;
    } else {
        if (adl_switchEmulator(d, ADLMIDI_EMU_NUKED) &&
            adl_switchEmulator(d, ADLMIDI_EMU_YMFM_OPL3) &&
            adl_switchEmulator(d, ADLMIDI_EMU_DOSBOX)) goto fail;
    }
    const int chips = win31 ? 4 : 1;
    if (adl_setNumChips(d, chips) || adl_setBank(d, win31 ? 77 : 58) ||
        adl_setNumFourOpsChn(d, 0) || adl_getNumChipsObtained(d) != chips) goto fail;
    adl_setVolumeRangeModel(d, win31 ? ADLMIDI_VolumeModel_MS_ADLIB : ADLMIDI_VolumeModel_9X);
    adl_setSoftPanEnabled(d, 0);
    adl_setLoopEnabled(d, 0);
    if (win31) {
        // Six melodic voices per OPL2. Reserve rhythm slots 18..22 on the
        // extra chips so all chokes and shared tom tuning stay on chip zero.
        for (int chip = 1; chip < chips; ++chip)
            if (adl_reserveChipChannels(d, chip, 31u << 18)) goto fail;
        // Keep MS-AdLib's default voice reuse. OffDelay lets long piano
        // releases pile up across chips, especially in Canyon's bass runs.
    }
    return d;
fail:
    adl_close(d);
    return NULL;
}

// First-order Sound Blaster 2.0 output model. Match the analog pole, DC gain
// and gain at Nyquist. Each player keeps its own history between render blocks.
typedef struct {
    float pole, direct, delayed;
    float left, right;
} RMCardFilter;

static inline RMCardFilter rm_card_filter(int sample_rate) {
    double ratio = 12000.0 / sample_rate;
    double pole = exp(-2.0 * 3.141592653589793 * ratio);
    double nyquist = 1.0 / sqrt(1.0 + (0.5 / ratio) * (0.5 / ratio));
    double direct = ((1.0 - pole) + nyquist * (1.0 + pole)) * 0.5;
    RMCardFilter filter = {(float)pole, (float)direct, (float)(1.0 - pole - direct), 0, 0};
    return filter;
}

static inline void rm_card_process(RMCardFilter *s, float *left, float *right, int frames) {
    // WebAssembly rounds each product before adding, even on a Mac with FMA.
    #pragma clang fp contract(off)
    for (int i = 0; i < frames; ++i) {
        float l = s->direct * left[i] + s->left;
        float r = s->direct * right[i] + s->right;
        s->left = s->delayed * left[i] + s->pole * l;
        s->right = s->delayed * right[i] + s->pole * r;
        left[i] = l;
        right[i] = r;
    }
}
