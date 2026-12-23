// The IBM PC's internal speaker playing a MIDI file.
//
// Three stages, each modelled on the real thing (docs/PLAN-pc-speaker.md has the sources):
//
// 1. The arranger turns the song into what a PC speaker music player sends the hardware: one
//    timer divisor (or "speaker off") per 120 Hz tick, as on Shiru's album System Beeps. One
//    line holds the speaker, other parts interrupt it briefly where their notes start, and
//    kick, snare and toms are short pitch slides that interrupt everything.
// 2. The 8253 timer, channel 2 in mode 3, counts its 1,193,182 Hz clock in integers. A new
//    divisor takes effect at the end of the current half-cycle, as the datasheet says.
// 3. The drive circuit and the speaker (pcspeaker_model.h): the 5150 board's driver switching
//    current through the voice coil, the cone as a mass on a spring, then the open back and the
//    cone's break-up. This runs at four times the output rate and is filtered down to 44.1 kHz.
//
// Everything is integer or double arithmetic with + - * / only, and the build turns off fused
// multiply-adds, so the Mac app and the WebAssembly build produce the same samples.
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "pcspeaker.h"
#include "pcspeaker_model.h"

#define PIT_HZ 1193182
#define RATE 44100
#define OVERSAMPLE 4
#define SUB_HZ (RATE * OVERSAMPLE)            // 176,400 Hz
#define TICK_HZ 120
#define SUBS_PER_TICK (SUB_HZ / TICK_HZ)      // 1,470
// Time is counted in units of 1/(PIT_HZ * SUB_HZ) s, so a timer clock and an output subsample
// are both whole numbers of units.
#define UNITS_PER_CLOCK ((int64_t)SUB_HZ)
#define UNITS_PER_SUB ((int64_t)PIT_HZ)

#define DRUM_CHANNEL 9
#define MAX_NOTES 64
// Notes are moved by octaves into this range. Below about D2 half a cycle outlasts a tick; above
// C7 the divisor is too coarse to stay in tune.
#define LOWEST_KEY 38
#define HIGHEST_KEY 96

// ---- The song ----

typedef struct {
    int32_t tick;          // 120 Hz ticks from the start
    uint8_t status, a, b;
} event;

typedef struct {
    uint8_t program, volume, expression, sustain, mod;
    uint8_t rpn_msb, rpn_lsb, bend_semitones, bend_cents;
    int16_t bend;          // -8192...8191
} channel;

typedef struct {
    uint8_t channel, key, velocity;
    uint8_t released;      // key up, held by the sustain pedal
    uint8_t ending;        // key up on the tick it went down: sounds for that one tick
    uint8_t announced;     // has had its attack
    int32_t on;            // the tick it started
} note;

struct rm_pcspk {
    event *events;
    int event_count;
    int32_t end_tick;          // the first tick after the song
    int64_t end_frame;         // the song's length in output frames
    int8_t shift[16];          // semitones each channel is moved to fit the speaker's range
    float salience[16];        // how likely each channel is to carry the melody, 0...1

    // Sequencer
    channel channels[16];
    note notes[MAX_NOTES];
    int note_count;
    int next_event;
    int32_t tick;              // the tick being played
    int sub_in_tick;           // subsamples of it already made
    int foreground;            // the channel that has the speaker (-1: none)
    int attack_ticks;          // ticks a new foreground note still has to itself
    int blip_ticks;            // ticks left of the note interrupting the foreground
    int blip_channel, blip_key;
    int strum_ticks;           // how long the current run of interruptions has taken
    int rest_ticks;            // ticks the foreground still has before the next one
    int silent_ticks;          // how long the foreground has had no note
    int drum[8];               // the drum hit being played: a divisor per tick
    int drum_length, drum_at;
    int32_t drum_tick;         // when the last hit started
    int32_t drum_gap;          // and how long after the one before
    int divisor;               // what this tick wrote to the timer (0: speaker off)

    // 8253 channel 2 and port 61h
    int gate;                  // speaker on
    int level;                 // OUT2
    int64_t remaining;         // units until OUT2 next changes
    int reload;                // the divisor counting now
    int pending;               // written, waiting for the half-cycle to end

    // Speaker
    rm_pcspk_cone cone;
    double fir[RM_PCSPK_TAPS];
    int fir_at;

    int64_t frame;             // output frames made since the start of the song
    int64_t tail;              // frames of ring-out left after the song
};

// ---- Reading the file ----

typedef struct {
    uint32_t tick, order;
    uint32_t tempo;            // microseconds per quarter note, for a tempo event
    uint8_t status, a, b;
} raw_event;

typedef struct {
    raw_event *items;
    int count, capacity;
} raw_list;

static int raw_add(raw_list *list, raw_event e) {
    if (list->count == list->capacity) {
        int capacity = list->capacity ? list->capacity * 2 : 1024;
        raw_event *grown = realloc(list->items, (size_t)capacity * sizeof *grown);
        if (!grown) return 0;
        list->items = grown;
        list->capacity = capacity;
    }
    e.order = (uint32_t)list->count;
    list->items[list->count++] = e;
    return 1;
}

static int by_tick(const void *x, const void *y) {
    const raw_event *a = x, *b = y;
    if (a->tick != b->tick) return a->tick < b->tick ? -1 : 1;
    return a->order < b->order ? -1 : a->order > b->order;
}

static uint32_t be32(const unsigned char *d) {
    return (uint32_t)d[0] << 24 | (uint32_t)d[1] << 16 | (uint32_t)d[2] << 8 | d[3];
}

// Reads a variable-length number. Returns 0 at the end of the track.
static int read_vlq(const unsigned char *d, int *at, int end, uint32_t *value) {
    uint32_t v = 0;
    for (int i = 0; i < 4; i++) {
        if (*at >= end) return 0;
        unsigned char b = d[(*at)++];
        v = v << 7 | (b & 0x7f);
        if (b < 0x80) break;
    }
    *value = v;
    return 1;
}

// Channel messages and tempo changes from every track, with the same rules as MIDIFile.swift.
// Returns 0 if the file isn't MIDI or memory runs out.
static int read_tracks(const unsigned char *d, int length, raw_list *list, uint32_t *last_tick, int *division) {
    if (length < 14 || memcmp(d, "MThd", 4) != 0) return 0;
    int64_t at = 8 + (int64_t)be32(d + 4);
    int tracks = d[10] << 8 | d[11], found = 0;
    *division = d[12] << 8 | d[13];
    *last_tick = 0;
    while (at + 8 <= length && found < tracks) {
        int64_t size = be32(d + at + 4);
        int is_track = memcmp(d + at, "MTrk", 4) == 0;
        int q = (int)at + 8;
        int end = (int)(at + 8 + size < length ? at + 8 + size : length);
        at += 8 + size;
        if (!is_track) continue;
        found++;
        uint32_t tick = 0, delta, size_of;
        unsigned char running = 0;
        while (q < end) {
            if (!read_vlq(d, &q, end, &delta)) break;
            tick += delta;
            if (q >= end) break;
            unsigned char status = d[q];
            if (status == 0xff) {
                if (q + 1 >= end) break;
                unsigned char type = d[q + 1];
                q += 2;
                if (!read_vlq(d, &q, end, &size_of)) break;
                int stop = (int64_t)q + size_of < end ? q + (int)size_of : end;
                if (type == 0x51 && stop - q == 3) {
                    uint32_t us = (uint32_t)d[q] << 16 | (uint32_t)d[q + 1] << 8 | d[q + 2];
                    raw_event e = {tick, 0, us, 0xff, 0, 0};
                    if (us > 0 && !raw_add(list, e)) return 0;
                }
                q = stop;
                if (type == 0x2f) break;
            } else if (status == 0xf0 || status == 0xf7) {
                q++;
                if (!read_vlq(d, &q, end, &size_of)) break;
                q = (int64_t)q + size_of < end ? q + (int)size_of : end;
                running = 0;
            } else {
                if (status & 0x80) {
                    if (status >= 0xf0) break;
                    running = status;
                    q++;
                } else if (!running) break;
                int kind = running & 0xf0;
                int n = kind == 0xc0 || kind == 0xd0 ? 1 : 2;
                if (q + n > end) break;
                raw_event e = {tick, 0, 0, running, d[q], n == 2 ? d[q + 1] : 0};
                q += n;
                // Only what the speaker can act on: notes, controllers, programs and pitch bend.
                if (kind != 0xa0 && kind != 0xd0 && !raw_add(list, e)) return 0;
            }
        }
        if (tick > *last_tick) *last_tick = tick;
    }
    return found > 0;
}

// ---- Instruments ----

// How long a General MIDI instrument's note lasts when held, in ticks. 0: as long as it's held.
// -1: a sound effect, which a square wave can't suggest. -2: a drum on a melody channel (woodblock,
// taiko, melodic tom, synth drum), played as a pitch slide like the drum kit's toms. A speaker
// has no volume, so a note that would have died away gives up its claim on it instead.
static int note_life(int program) {
    static const short family[16] = {
        180, 72,   // pianos; chromatic percussion
        0, 144,    // organs; guitars
        180, 0,    // basses; strings
        0, 0, 0, 0,   // ensembles, brass, reeds, pipes
        0, 0, 0,      // synth leads, pads, effects
        120, 48, -1,  // plucked ethnic; percussive; sound effects
    };
    switch (program) {
    case 29: case 30: case 31: return 0;   // overdriven and distortion guitar, harmonics
    case 45: return 36;                    // pizzicato strings
    case 46: return 144;                   // harp
    case 47: return 72;                    // timpani
    case 55: return 48;                    // orchestra hit
    case 109: case 110: case 111: return 0;   // bagpipe, fiddle, shanai
    case 115: case 116: case 117: case 118: return -2;
    case 119: return -1;                   // reverse cymbal
    }
    return family[program >> 3];
}

// How much an instrument sounds like a melody line rather than accompaniment, 0...1.
static float melodic(int program) {
    static const float family[16] = {
        0.9f, 0.9f, 0.8f, 0.9f, 0.15f, 0.8f, 0.45f, 1.0f, 1.0f, 1.0f, 1.0f, 0.4f, 0.4f, 0.8f, 0.5f, 0.0f,
    };
    if (program >= 44 && program <= 47) return 0.5f;   // tremolo, pizzicato, harp, timpani
    return family[program >> 3];
}

// ---- Pitch ----

// 2^(i/12).
static const double semitone[12] = {
    1.0, 1.0594630943592953, 1.122462048309373, 1.189207115002721, 1.2599210498948732,
    1.3348398541700344, 1.4142135623730951, 1.4983070768766815, 1.5874010519681994,
    1.681792830507429, 1.7817974362806785, 1.887748625363387,
};

// The timer divisor for a (fractional) MIDI key.
static int divisor_for(double key) {
    if (key < 0) key = 0;
    int whole = (int)key;
    double x = (key - whole) * 0.057762265046662105;   // ln(2)/12: under a semitone, as an exponent
    // e^x by its series; x is below 0.058, so five terms are exact to eleven places.
    double bend = 1 + x * (1 + x / 2 * (1 + x / 3 * (1 + x / 4 * (1 + x / 5))));
    double hz = 8.175798915643707 * semitone[whole % 12] * (double)(1 << (whole / 12)) * bend;
    int divisor = (int)(PIT_HZ / hz + 0.5);
    return divisor < 2 ? 2 : divisor > 65535 ? 65535 : divisor;
}

static int divisor_for_hz(double hz) { return (int)(PIT_HZ / hz + 0.5); }

// ---- Sequencer ----

static void reset_channels(rm_pcspk *p) {
    for (int i = 0; i < 16; i++) {
        channel c = {0, 100, 127, 0, 0, 127, 127, 2, 0, 0};
        p->channels[i] = c;
    }
    p->note_count = 0;
}

static void remove_note(rm_pcspk *p, int i) {
    p->notes[i] = p->notes[--p->note_count];
}

static void note_off(rm_pcspk *p, int ch, int key, int32_t tick) {
    for (int i = 0; i < p->note_count; i++) {
        note *n = &p->notes[i];
        if (n->channel != ch || n->key != key || n->released || n->ending) continue;
        if (p->channels[ch].sustain) n->released = 1;
        else if (n->on == tick) n->ending = 1;   // shorter than a tick: let it sound once
        else remove_note(p, i);
        return;
    }
}

static void note_on(rm_pcspk *p, int ch, int key, int velocity, int32_t tick) {
    for (int i = 0; i < p->note_count; i++) {
        if (p->notes[i].channel == ch && p->notes[i].key == key) { remove_note(p, i); break; }
    }
    if (p->note_count == MAX_NOTES) {
        int oldest = 0;
        for (int i = 1; i < MAX_NOTES; i++) if (p->notes[i].on < p->notes[oldest].on) oldest = i;
        remove_note(p, oldest);
    }
    note n = {(uint8_t)ch, (uint8_t)key, (uint8_t)velocity, 0, 0, 0, tick};
    p->notes[p->note_count++] = n;
}

static void silence_channel(rm_pcspk *p, int ch, int only_released) {
    for (int i = p->note_count - 1; i >= 0; i--) {
        if (p->notes[i].channel == ch && (!only_released || p->notes[i].released)) remove_note(p, i);
    }
}

// Starts a drum hit: a divisor per tick (0: silence). Hits that come thick and fast would leave
// no room for the music, so one that follows within a fifth of a second is cut to two ticks, and
// one that follows within a twentieth is left out.
static void start_hit(rm_pcspk *p, const int *divisors, int length, int minor) {
    int since = p->tick - p->drum_tick;
    // Hits on the same tick are one hit: a kick or snare keeps its place over a tom.
    if (since == 0 && minor) return;
    if (since == 0) since = p->drum_gap;
    if (since < 6) return;
    p->drum_gap = since;
    if (since < 24 && length > 2) {
        p->drum[0] = divisors[0];
        p->drum[1] = divisors[2];
        length = 2;
    } else {
        for (int i = 0; i < length; i++) p->drum[i] = divisors[i];
    }
    p->drum_length = length;
    p->drum_at = 0;
    p->drum_tick = p->tick;
}

// A tom: a slide down from a pitch, three semitones a tick.
static void start_tom(rm_pcspk *p, int key, int velocity, int length) {
    int divisors[8];
    if (velocity < 24) return;
    while (key < 48) key += 12;
    while (key > 72) key -= 12;
    for (int i = 0; i < length; i++) divisors[i] = divisor_for(key - 3 * i);
    start_hit(p, divisors, length, 1);
}

// Kick, snare and toms as System Beeps plays them: a few ticks of falling pitch. Hi-hats and
// cymbals are left out, as there; the timer can't make noise at this rate.
static void start_drum(rm_pcspk *p, int key, int velocity) {
    static const double kick[] = {329.63, 207.65, 130.81};
    static const double snare[] = {1046.5, 698.46, 466.16, 0, 311.13, 0};
    static const double stick[] = {1568.0, 1046.5};
    const double *hit = 0;
    int length = 0, divisors[8];
    if (velocity < 24) return;
    switch (key) {
    case 35: case 36: hit = kick; length = 3; break;
    case 38: case 39: case 40: hit = snare; length = 6; break;
    case 37: hit = stick; length = 2; break;
    case 41: case 43: case 45: case 47: case 48: case 50: {
        // Six toms from G3 to G4: a slower and longer slide than the kick's, from a higher note.
        static const int start[] = {55, 57, 60, 62, 65, 67};
        int which = key <= 41 ? 0 : key <= 43 ? 1 : key <= 45 ? 2 : key <= 47 ? 3 : key <= 48 ? 4 : 5;
        start_tom(p, start[which], velocity, 6);
        return;
    }
    default: return;
    }
    for (int i = 0; i < length; i++) divisors[i] = hit[i] > 0 ? divisor_for_hz(hit[i]) : 0;
    start_hit(p, divisors, length, 0);
}

// Applies one event. `live` is 0 while replaying up to a seek target, when drums stay quiet.
static void apply(rm_pcspk *p, const event *e, int live) {
    int ch = e->status & 15;
    channel *c = &p->channels[ch];
    switch (e->status & 0xf0) {
    case 0x80: case 0x90:
        if (ch == DRUM_CHANNEL) {
            if (e->status >= 0x90 && e->b > 0 && live && c->volume && c->expression) start_drum(p, e->a, e->b);
        } else if (note_life(c->program) == -2) {
            if (e->status >= 0x90 && e->b > 0 && live && c->volume && c->expression) start_tom(p, e->a, e->b, 4);
        } else if (e->status >= 0x90 && e->b > 0) {
            note_on(p, ch, e->a, e->b, e->tick);
        } else {
            note_off(p, ch, e->a, e->tick);   // a note-on with velocity 0 is a note-off too
        }
        break;
    case 0xb0:
        switch (e->a) {
        case 1: c->mod = e->b; break;
        case 7: c->volume = e->b; break;
        case 11: c->expression = e->b; break;
        case 64:
            c->sustain = e->b >= 64;
            if (!c->sustain) silence_channel(p, ch, 1);
            break;
        case 100: c->rpn_lsb = e->b; break;
        case 101: c->rpn_msb = e->b; break;
        case 98: case 99: c->rpn_lsb = c->rpn_msb = 127; break;   // an NRPN: data entry isn't for us
        case 6: if (c->rpn_msb == 0 && c->rpn_lsb == 0) c->bend_semitones = e->b > 24 ? 24 : e->b; break;
        case 38: if (c->rpn_msb == 0 && c->rpn_lsb == 0) c->bend_cents = e->b > 99 ? 99 : e->b; break;
        case 120: case 123: silence_channel(p, ch, 0); break;
        case 121:
            c->expression = 127; c->sustain = 0; c->mod = 0; c->bend = 0;
            c->rpn_lsb = c->rpn_msb = 127;
            silence_channel(p, ch, 1);
            break;
        }
        break;
    case 0xc0: c->program = e->a; break;
    case 0xe0: c->bend = (int16_t)((e->b << 7 | e->a) - 8192); break;
    }
}

// ---- Arranger ----
//
// One note has the speaker at a time: the top note of the foreground line. It sounds unbroken,
// so its pitch is plain to hear. Every other note is heard only where it starts: it interrupts
// for a few ticks, long enough for several cycles of its pitch, and the foreground carries on.
// A chord is therefore a quick roll up from its lowest note and then its top note alone, which
// is what a speaker with no volume has in place of notes dying away. Nothing switches faster
// than that, because a note that lasts one tick is heard as noise, not as a pitch.

#define ATTACK_TICKS 3        // a new foreground note has the speaker to itself this long
#define BLIP_TICKS 3          // an accompaniment note's interruption
#define LOW_BLIP_TICKS 5      // the same below G3, where a cycle takes longer
#define LOW_KEY 55
#define STRUM_TICKS 8         // the most that interruptions take before the foreground returns
#define PAUSE_TICKS 12        // a rest this long in the foreground lets a lesser part come forward
#define FRESH_TICKS 12        // a note that has waited longer than this has missed its turn

typedef struct {
    note *n;
    double key;      // where it sounds: moved into range, bent, with vibrato
    float weight;    // how loud it would be on a real instrument, 0...1
    float rank;      // its claim on the foreground
} voice;

// The vibrato the modulation wheel asks for, as a triangle from -1 to 1: 5.5 Hz, which is eleven
// cycles every 240 ticks.
static double vibrato(int32_t tick) {
    double x = (double)((int64_t)tick * 11 % 240) / 240.0;
    return x < 0.25 ? 4 * x : x < 0.75 ? 2 - 4 * x : 4 * x - 4;
}

static double sounding_key(const rm_pcspk *p, const note *n) {
    const channel *c = &p->channels[n->channel];
    int key = n->key + p->shift[n->channel];
    while (key < LOWEST_KEY) key += 12;
    while (key > HIGHEST_KEY) key -= 12;
    double range = c->bend_semitones + c->bend_cents / 100.0;
    double bent = key + c->bend / 8192.0 * range;
    if (c->mod) bent += c->mod / 127.0 * 0.4 * vibrato(p->tick);
    return bent;
}

static void quiet(rm_pcspk *p) {
    p->attack_ticks = p->blip_ticks = p->strum_ticks = p->rest_ticks = p->silent_ticks = 0;
    p->foreground = -1;
}

// Chooses what the timer plays for this tick. Returns the divisor, or 0 for silence.
static int arrange(rm_pcspk *p) {
    if (p->drum_length) {
        int divisor = p->drum[p->drum_at++];
        if (p->drum_at == p->drum_length) p->drum_length = 0;
        return divisor;
    }

    voice heard[MAX_NOTES];
    int count = 0, best = 0;
    for (int i = 0; i < p->note_count; i++) {
        note *n = &p->notes[i];
        const channel *c = &p->channels[n->channel];
        int age = p->tick - n->on;
        float weight = n->velocity * c->volume * c->expression / (127.0f * 127.0f * 127.0f);
        int life = note_life(c->program);
        if (weight < 0.02f || life < 0 || (life > 0 && age >= life)) continue;   // faded out
        if (life > 0) weight *= 0.3f + 0.7f * (float)(life - age) / (float)life;
        if (age > FRESH_TICKS) n->announced = 1;
        // The foreground goes to the channel most likely to carry the tune. A note loses half
        // its claim over two seconds, so a line that moves can take over from one that just
        // holds, and the line already in front keeps it unless clearly beaten.
        float recent = age >= 240 ? 0.5f : 1 - (float)age / 480;
        voice v = {n, sounding_key(p, n), weight, (0.05f + p->salience[n->channel]) * weight * recent};
        if (n->channel == p->foreground) v.rank *= 1.15f;
        if (count == 0 || v.rank > heard[best].rank) best = count;
        heard[count++] = v;
    }
    if (count == 0) {
        quiet(p);
        return 0;
    }
    // A rest in the foreground is a rest. A lesser part only comes forward once the line has
    // been silent a while; until then it is heard as interruptions, as usual.
    int front = heard[best].n->channel, resting = p->foreground >= 0;
    for (int i = 0; i < count; i++) if (heard[i].n->channel == p->foreground) resting = 0;
    if (resting && p->silent_ticks < PAUSE_TICKS && p->salience[front] < 0.5f * p->salience[p->foreground]) {
        p->silent_ticks++;
        front = p->foreground;
    } else {
        p->silent_ticks = 0;
        resting = 0;
    }
    p->foreground = front;

    // The foreground's top note is the one that holds. A new one starts with a few ticks to
    // itself. Repeating the pitch already sounding takes a tick of silence first, or it
    // wouldn't be heard as a new note.
    const voice *lead = 0;
    for (int i = 0; i < count && !resting; i++) {
        if (heard[i].n->channel == front && (!lead || heard[i].key > lead->key)) lead = &heard[i];
    }
    int top = lead ? divisor_for(lead->key) : 0;
    if (lead && !lead->n->announced) {
        if (top == p->divisor) return 0;
        lead->n->announced = 1;
        p->attack_ticks = ATTACK_TICKS;
    }
    if (p->attack_ticks > 0 && lead) {
        p->attack_ticks--;
        return top;
    }
    p->attack_ticks = 0;

    // An interruption under way.
    if (p->blip_ticks > 0) {
        for (int i = 0; i < count; i++) {
            if (heard[i].n->channel == p->blip_channel && heard[i].n->key == p->blip_key) {
                p->blip_ticks--;
                return divisor_for(heard[i].key);
            }
        }
        p->blip_ticks = 0;   // the note ended early
    }

    // The next interruption: the lowest note that has just started, so a bass note comes before
    // the chord above it, and a chord is rolled upwards. After a run of them the foreground gets
    // as long again before the next.
    if (p->rest_ticks == 0) {
        const voice *next = 0;
        for (int i = 0; i < count; i++) {
            if (heard[i].n->announced) continue;
            // Doubling the foreground's own pitch adds nothing.
            if (lead && divisor_for(heard[i].key) == top) heard[i].n->announced = 1;
            else if (!next || heard[i].key < next->key) next = &heard[i];
        }
        int length = next && next->key < LOW_KEY ? LOW_BLIP_TICKS : BLIP_TICKS;
        if (next && p->strum_ticks + length <= STRUM_TICKS) {
            next->n->announced = 1;
            p->blip_channel = next->n->channel;
            p->blip_key = next->n->key;
            p->blip_ticks = length - 1;
            p->strum_ticks += length;
            return divisor_for(next->key);
        }
        // What didn't fit is left out: the rest of a big chord, not a late echo of it.
        for (int i = 0; i < count && next; i++) heard[i].n->announced = 1;
        p->rest_ticks = p->strum_ticks;
        p->strum_ticks = 0;
    }
    if (p->rest_ticks > 0) p->rest_ticks--;
    return top;
}

// ---- 8253 timer, channel 2, mode 3 ----

// What the player's 120 Hz interrupt does: writes the divisor and sets bits 0 and 1 of port 61h
// (timer gate and speaker data), or clears them.
static void write_timer(rm_pcspk *p, int divisor) {
    if (divisor == 0) {
        // The gate stops the count, which also forces OUT2 high.
        p->gate = 0;
        p->level = 1;
        p->pending = 0;
        return;
    }
    if (!p->gate) {
        // The gate's rising edge loads the count and starts a cycle with OUT2 high.
        p->gate = 1;
        p->level = 1;
        p->reload = divisor;
        p->pending = 0;
        p->remaining = (int64_t)((divisor + 1) / 2) * UNITS_PER_CLOCK;
    } else if (divisor != p->reload) {
        p->pending = divisor;   // loaded when the current half-cycle ends
    } else {
        p->pending = 0;
    }
}

// The fraction of the next subsample for which current flows in the coil. On the 5150 board
// the speaker data bit and OUT2 meet in a NAND gate (74LS38) ahead of the inverting 75477
// driver, so the driver conducts unless both are high. An idle speaker carries steady current
// and a tone interrupts it.
static double timer_step(rm_pcspk *p) {
    if (!p->gate) return 1;
    int64_t left = UNITS_PER_SUB, high = 0;
    while (p->remaining <= left) {
        if (p->level) high += p->remaining;
        left -= p->remaining;
        p->level ^= 1;
        if (p->pending) {
            p->reload = p->pending;
            p->pending = 0;
        }
        // OUT2 is high for the larger half of an odd count.
        p->remaining = (int64_t)(p->level ? (p->reload + 1) / 2 : p->reload / 2) * UNITS_PER_CLOCK;
    }
    if (p->level) high += left;
    p->remaining -= left;
    return (double)(UNITS_PER_SUB - high) / (double)UNITS_PER_SUB;
}

// ---- Playback ----

static void start_tick(rm_pcspk *p) {
    while (p->next_event < p->event_count && p->events[p->next_event].tick <= p->tick) {
        apply(p, &p->events[p->next_event++], 1);
    }
    p->divisor = p->tick < p->end_tick ? arrange(p) : 0;
    write_timer(p, p->divisor);
    for (int i = p->note_count - 1; i >= 0; i--) if (p->notes[i].ending) remove_note(p, i);
}

static void rewind_to(rm_pcspk *p, int64_t frame) {
    if (frame < 0) frame = 0;
    if (frame > p->end_frame) frame = p->end_frame;
    // Start on a tick boundary, which is a whole number of frames every second tick.
    int32_t tick = (int32_t)(frame * TICK_HZ / RATE) & ~1;
    reset_channels(p);
    p->next_event = 0;
    while (p->next_event < p->event_count && p->events[p->next_event].tick < tick) {
        apply(p, &p->events[p->next_event++], 0);
    }
    // Notes already sounding don't get a second attack.
    for (int i = 0; i < p->note_count; i++) p->notes[i].announced = 1;
    p->tick = tick;
    p->sub_in_tick = 0;
    quiet(p);
    p->drum_length = 0;
    p->drum_tick = tick - 1000;
    p->drum_gap = 1000;
    p->divisor = 0;
    p->gate = p->pending = p->reload = 0;
    p->level = 1;
    p->remaining = 0;
    rm_pcspk_cone_reset(&p->cone, 1);
    memset(p->fir, 0, sizeof p->fir);
    p->fir_at = 0;
    p->frame = (int64_t)tick * RATE / TICK_HZ;
    p->tail = RM_PCSPK_TAIL_FRAMES;
    start_tick(p);
}

int rm_pcspk_render(rm_pcspk *p, float *left, float *right, int frames) {
    int made = 0;
    while (made < frames) {
        if (p->frame >= p->end_frame) {
            if (p->tail <= 0) break;
            p->tail--;
        }
        for (int i = 0; i < OVERSAMPLE; i++) {
            if (p->sub_in_tick == SUBS_PER_TICK) {
                p->sub_in_tick = 0;
                p->tick++;
                start_tick(p);
            }
            p->sub_in_tick++;
            p->fir[p->fir_at] = rm_pcspk_cone_step(&p->cone, timer_step(p));
            p->fir_at = (p->fir_at + 1) % RM_PCSPK_TAPS;
        }
        // Filter down to 44.1 kHz. fir_at is the oldest of the last RM_PCSPK_TAPS subsamples.
        double sum = 0;
        int at = p->fir_at;
        for (int i = 0; i < RM_PCSPK_TAPS; i++) {
            sum += rm_pcspk_fir[i] * p->fir[at];
            if (++at == RM_PCSPK_TAPS) at = 0;
        }
        float out = (float)sum;
        left[made] = out;
        right[made] = out;
        made++;
        p->frame++;
    }
    return made;
}

void rm_pcspk_seek(rm_pcspk *p, double seconds) {
    rewind_to(p, (int64_t)(seconds * RATE + 0.5));
}

double rm_pcspk_duration(const rm_pcspk *p) { return (double)p->end_frame / RATE; }

double rm_pcspk_position(const rm_pcspk *p) {
    return (double)(p->frame < p->end_frame ? p->frame : p->end_frame) / RATE;
}

int rm_pcspk_divisor(const rm_pcspk *p) { return p->divisor; }

void rm_pcspk_free(rm_pcspk *p) {
    if (!p) return;
    free(p->events);
    free(p);
}

// ---- Setting up ----

// Looks through the whole song once to decide, for each channel, how far to move it so its notes
// fit the speaker, and how likely it is to be the melody.
static void study(rm_pcspk *p) {
    int histogram[16][128];
    int notes[16] = {0}, overlapping[16] = {0}, sounding[16] = {0}, first[16] = {0}, last[16] = {0};
    double loud[16] = {0}, tune[16] = {0}, key_sum[16] = {0};
    memset(histogram, 0, sizeof histogram);
    reset_channels(p);
    for (int i = 0; i < p->event_count; i++) {
        const event *e = &p->events[i];
        int ch = e->status & 15, kind = e->status & 0xf0;
        if (ch != DRUM_CHANNEL && kind == 0x90 && e->b > 0) {
            const channel *c = &p->channels[ch];
            if (note_life(c->program) >= 0) {
                histogram[ch][e->a]++;
                if (notes[ch] == 0) first[ch] = e->tick;
                last[ch] = e->tick;
                notes[ch]++;
                if (sounding[ch] > 0) overlapping[ch]++;
                loud[ch] += e->b * c->volume * c->expression / (127.0 * 127.0 * 127.0);
                tune[ch] += melodic(c->program);
                key_sum[ch] += e->a;
            }
            sounding[ch]++;
        } else if (ch != DRUM_CHANNEL && (kind == 0x80 || kind == 0x90)) {
            if (sounding[ch] > 0) sounding[ch]--;
        } else if (kind == 0xb0 || kind == 0xc0) {
            apply(p, e, 0);
        }
    }
    p->note_count = 0;

    double best = 0, score[16] = {0};
    for (int ch = 0; ch < 16; ch++) {
        p->shift[ch] = 0;
        p->salience[ch] = 0;
        if (notes[ch] == 0) continue;
        // Move the channel by octaves until nearly all of it is in range. Stray notes outside
        // are moved one at a time when they play.
        int seen = 0, low = 0, high = 127;
        for (int k = 0; k < 128; k++) {
            seen += histogram[ch][k];
            if (seen * 10 >= notes[ch]) { low = k; break; }
        }
        seen = 0;
        for (int k = 127; k >= 0; k--) {
            seen += histogram[ch][k];
            if (seen * 10 >= notes[ch]) { high = k; break; }
        }
        int shift = 0;
        while (low + shift < LOWEST_KEY) shift += 12;
        while (high + shift > HIGHEST_KEY && low + shift - 12 >= LOWEST_KEY) shift -= 12;
        p->shift[ch] = (int8_t)shift;

        // A melody is loud, mostly one note at a time, busy, and sits around the octave above
        // middle C.
        double mean_key = key_sum[ch] / notes[ch];
        double off_centre = mean_key > 74 ? mean_key - 74 : 74 - mean_key;
        double place = 1 - 0.8 * (off_centre > 30 ? 1 : off_centre / 30);
        double alone = 1 - 0.6 * overlapping[ch] / notes[ch];
        // Busy while it plays; a solo that only has eight bars still counts.
        double playing = (double)(last[ch] - first[ch]) / TICK_HZ + 2;
        double rate = notes[ch] / playing / 1.5;
        double busy = 0.3 + 0.7 * (rate > 1 ? 1 : rate);
        score[ch] = loud[ch] / notes[ch] * (tune[ch] / notes[ch]) * place * alone * busy;
        if (score[ch] > best) best = score[ch];
    }
    for (int ch = 0; ch < 16; ch++) p->salience[ch] = best > 0 ? (float)(score[ch] / best) : 0;
}

rm_pcspk *rm_pcspk_new(const unsigned char *smf, int length) {
    raw_list list = {0, 0, 0};
    uint32_t last_tick = 0;
    int division = 0;
    rm_pcspk *p = 0;
    if (!smf || !read_tracks(smf, length, &list, &last_tick, &division)) goto fail;
    p = calloc(1, sizeof *p);
    if (!p) goto fail;
    p->events = malloc((size_t)(list.count ? list.count : 1) * sizeof *p->events);
    if (!p->events) goto fail;
    if (list.count) qsort(list.items, (size_t)list.count, sizeof *list.items, by_tick);

    // Ticks to seconds, the same walk as MIDIFile.seconds(atTick:).
    double per_tick = 0, quarter = (division & 0x7fff) > 0 ? (division & 0x7fff) : 1;
    if (division & 0x8000) {
        int fps = 256 - (division >> 8), per_frame = division & 0xff;
        per_tick = fps > 0 && per_frame > 0 ? 1.0 / (fps * per_frame) : 1.0 / 1000;
    }
    double seconds = 0, us = 500000;
    uint32_t at = 0;
    #define SECONDS_AT(t) (per_tick > 0 ? (double)(t) * per_tick \
        : seconds + (double)((t) - at) * us / 1e6 / quarter)
    for (int i = 0; i < list.count; i++) {
        const raw_event *r = &list.items[i];
        if (r->status == 0xff) {
            if (per_tick > 0) continue;
            seconds = SECONDS_AT(r->tick);
            at = r->tick;
            us = r->tempo;
            continue;
        }
        double when = SECONDS_AT(r->tick);
        if (when > 86400) when = 86400;   // keeps the tick count inside 32 bits
        event e = {(int32_t)(when * TICK_HZ + 0.5), r->status, r->a, r->b};
        p->events[p->event_count++] = e;
    }
    double total = SECONDS_AT(last_tick);
    #undef SECONDS_AT
    if (total > 86400) total = 86400;
    p->end_frame = (int64_t)(total * RATE + 0.5);
    p->end_tick = (int32_t)((p->end_frame * TICK_HZ + RATE - 1) / RATE);
    free(list.items);
    list.items = 0;

    study(p);
    rewind_to(p, 0);
    return p;
fail:
    free(list.items);
    if (p) free(p->events);
    free(p);
    return 0;
}
