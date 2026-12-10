// The engine calls the web player needs, with the same settings as Sources/RetroMIDI/Engines.swift.
#include <emscripten/emscripten.h>
#include <stdlib.h>
#include "adlmidi.h"
#include "fluidsynth.h"

// ---- libADLMIDI (Windows 3.1 and 95) ----

// profile 0 = Windows 3.1, 1 = Windows 95. Returns NULL on failure (see rm_adl_error).
EMSCRIPTEN_KEEPALIVE struct ADL_MIDIPlayer *rm_adl_new(int sample_rate, int profile) {
    struct ADL_MIDIPlayer *d = adl_init(sample_rate);
    if (!d) return NULL;
    static const int emu31[] = {ADLMIDI_EMU_MAME_OPL2, ADLMIDI_EMU_YMFM_OPL2, ADLMIDI_EMU_NUKED};
    static const int emu95[] = {ADLMIDI_EMU_NUKED, ADLMIDI_EMU_YMFM_OPL3, ADLMIDI_EMU_DOSBOX};
    const int *emus = profile == 0 ? emu31 : emu95;
    for (int i = 0; i < 3; i++) if (adl_switchEmulator(d, emus[i]) == 0) break;
    adl_setNumChips(d, 1);
    if (adl_setBank(d, profile == 0 ? 77 : 58) != 0) { adl_close(d); return NULL; }
    adl_setNumFourOpsChn(d, 0);
    adl_setVolumeRangeModel(d, profile == 0 ? ADLMIDI_VolumeModel_MS_ADLIB : ADLMIDI_VolumeModel_9X);
    adl_setSoftPanEnabled(d, 0);
    adl_setLoopEnabled(d, 0);
    return d;
}

EMSCRIPTEN_KEEPALIVE const char *rm_adl_emulator(struct ADL_MIDIPlayer *d) { return adl_chipEmulatorName(d); }

// Renders up to `frames` frames into separate float buffers. Returns frames produced.
EMSCRIPTEN_KEEPALIVE int rm_adl_render(struct ADL_MIDIPlayer *d, int frames, float *left, float *right) {
    struct ADLMIDI_AudioFormat f = {ADLMIDI_SampleType_F32, 4, 4};
    int samples = adl_playFormat(d, frames * 2, (ADL_UInt8 *)left, (ADL_UInt8 *)right, &f);
    return samples > 0 ? samples / 2 : 0;
}

// ---- FluidSynth (Windows 98) ----

static void quiet(int level, const char *msg, void *data) { (void)level; (void)msg; (void)data; }

EMSCRIPTEN_KEEPALIVE fluid_settings_t *rm_fluid_settings(double sample_rate) {
    fluid_set_log_function(FLUID_DBG, quiet, NULL);
    fluid_set_log_function(FLUID_INFO, quiet, NULL);
    fluid_set_log_function(FLUID_WARN, quiet, NULL);
    fluid_settings_t *s = new_fluid_settings();
    if (!s) return NULL;
    fluid_settings_setnum(s, "synth.sample-rate", sample_rate);
    fluid_settings_setnum(s, "synth.gain", 0.45);
    fluid_settings_setint(s, "synth.chorus.active", 0);
    fluid_settings_setint(s, "synth.reverb.active", 1);
    fluid_settings_setnum(s, "synth.reverb.room-size", 0.35);
    fluid_settings_setnum(s, "synth.reverb.damp", 0.4);
    fluid_settings_setnum(s, "synth.reverb.width", 0.6);
    fluid_settings_setnum(s, "synth.reverb.level", 0.3);
    fluid_settings_setstr(s, "player.timing-source", "sample");
    return s;
}

// Loads the sound font at `path` (in Emscripten's in-memory file system). NULL on failure.
EMSCRIPTEN_KEEPALIVE fluid_synth_t *rm_fluid_synth(fluid_settings_t *s, const char *path) {
    fluid_synth_t *sy = new_fluid_synth(s);
    if (!sy) return NULL;
    if (fluid_synth_sfload(sy, path, 1) == FLUID_FAILED) { delete_fluid_synth(sy); return NULL; }
    fluid_synth_set_interp_method(sy, -1, FLUID_INTERP_LINEAR);
    return sy;
}

EMSCRIPTEN_KEEPALIVE fluid_player_t *rm_fluid_player(fluid_synth_t *sy, const void *smf, int len) {
    fluid_player_t *p = new_fluid_player(sy);
    if (!p) return NULL;
    if (fluid_player_add_mem(p, smf, len) != FLUID_OK || fluid_player_play(p) != FLUID_OK) {
        delete_fluid_player(p);
        return NULL;
    }
    return p;
}

EMSCRIPTEN_KEEPALIVE void rm_fluid_player_free(fluid_player_t *p) { fluid_player_stop(p); delete_fluid_player(p); }
EMSCRIPTEN_KEEPALIVE int rm_fluid_player_done(fluid_player_t *p) { return fluid_player_get_status(p) == FLUID_PLAYER_DONE; }
EMSCRIPTEN_KEEPALIVE int rm_fluid_render(fluid_synth_t *sy, int frames, float *left, float *right) {
    return fluid_synth_write_float(sy, frames, left, 0, 1, right, 0, 1);
}

// FluidSynth links this in to raise its audio threads' priority. The web build starts no threads,
// and Emscripten only provides it in threaded builds, so refuse.
#include <errno.h>
#include <pthread.h>
int pthread_setschedparam(pthread_t t, int policy, const struct sched_param *p) {
    (void)t; (void)policy; (void)p;
    return ENOSYS;
}

// ---- Cheap speakers (Sources/CSpeakers, shared with the Mac app) ----
#include "speakers.h"

EMSCRIPTEN_KEEPALIVE rm_speakers *rm_speakers_new(void) {
    rm_speakers *s = malloc(sizeof *s);
    if (s) rm_speakers_init(s);
    return s;
}
EMSCRIPTEN_KEEPALIVE void rm_speakers_run(rm_speakers *s, float *left, float *right, int frames) {
    rm_speakers_process(s, left, right, frames);
}
