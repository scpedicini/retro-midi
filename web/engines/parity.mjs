// Renders a MIDI file with the WASM engines and compares it with the Mac app's --render output.
// Usage: node web/engines/parity.mjs <31|95|98> in.mid mac.wav [gm.sf2]
// The Mac render must use --mapper all (the unmodified file). Only the song gain differs between
// the two, so it's fitted out before comparing. Exits 1 unless every frame is there and no sample
// is off by more than one 16-bit step. Fixtures: tests/fixtures/scale.mid, default-program.mid
// (its first note relies on the default instrument), and any real song.
import { readFileSync } from 'node:fs';
import createEngines from './dist/engines.mjs';

const [profile, midPath, wavPath, sfPath] = process.argv.slice(2);
const E = await createEngines({ wasmBinary: readFileSync(new URL('./dist/engines.wasm', import.meta.url)) });
const smf = readFileSync(midPath);
const rate = 44100, chunk = 4096;

// Mac WAV: 16-bit stereo PCM. Find the data chunk.
const wav = readFileSync(wavPath);
let off = 12, data;
while (off < wav.length) {
  const id = wav.toString('ascii', off, off + 4), len = wav.readUInt32LE(off + 4);
  if (id === 'data') { data = wav.subarray(off + 8, off + 8 + len); break; }
  off += 8 + len + (len & 1);
}
const macFrames = data.length / 4;
const mac = new Float32Array(macFrames * 2);
for (let i = 0; i < macFrames * 2; i++) mac[i] = data.readInt16LE(i * 2) / 32768;

const smfPtr = E._malloc(smf.length);
E.HEAPU8.set(smf, smfPtr);
const L = E._malloc(chunk * 4), R = E._malloc(chunk * 4);
const out = new Float32Array(macFrames * 2);
let n = 0, dev = 0;
const filter = profile === '31' ? E._rm_card_new(rate) : 0;
const t0 = performance.now();
if (profile === '98') {
  E.FS.writeFile('/gm.sf2', readFileSync(sfPath));
  const s = E._rm_fluid_settings(rate);
  const sy = E._rm_fluid_synth(s, E.stringToNewUTF8('/gm.sf2'));
  if (!sy) throw new Error('sound font failed to load');
  E._rm_fluid_player(sy, smfPtr, smf.length);
  while (n < macFrames) {
    E._rm_fluid_render(sy, chunk, L, R);
    copy(chunk);
  }
} else {
  dev = E._rm_adl_new(rate, profile === '31' ? 0 : 1);
  if (!dev || E._adl_openData(dev, smfPtr, smf.length) !== 0) throw new Error('libADLMIDI failed');
  console.log('emulator:', E.UTF8ToString(E._rm_adl_emulator(dev)));
  while (n < macFrames) {
    const got = E._rm_adl_render(dev, chunk, L, R, filter);
    if (got === 0) break;
    copy(got);
  }
}
const secs = (performance.now() - t0) / 1000;
// The FM engines end by themselves: once the Mac's frames are used up, the web render must be over
// too (a few frames of slack for the last block). Windows 98's end is decided by the Mac's tail
// logic, which the engine alone doesn't have, so its length is only checked from the Mac side.
let extra = 0;
if (profile !== '98') for (let got; (got = E._rm_adl_render(dev, chunk, L, R, filter)) > 0 && extra < rate;) extra += got;

function copy(frames) {
  const l = new Float32Array(E.HEAPF32.buffer, L, frames), r = new Float32Array(E.HEAPF32.buffer, R, frames);
  for (let i = 0; i < frames && n < macFrames; i++, n++) {
    let a = l[i], b = r[i];
    if (profile === '31') a = b = (a + b) / 2;   // Windows 3.1 mode is mono
    out[n * 2] = a; out[n * 2 + 1] = b;
  }
}

// Fit mac ≈ gain * web, then measure what's left.
let xy = 0, xx = 0, macPow = 0;
for (let i = 0; i < n * 2; i++) { xy += out[i] * mac[i]; xx += out[i] * out[i]; macPow += mac[i] * mac[i]; }
const gain = xy / xx;
let err = 0, maxErr = 0;
for (let i = 0; i < n * 2; i++) {
  const e = mac[i] - Math.max(-1, Math.min(1, gain * out[i]));
  err += e * e; maxErr = Math.max(maxErr, Math.abs(e));
}
const snr = 10 * Math.log10(macPow / err);
console.log(`profile ${profile}: ${n} of ${macFrames} frames, fitted gain ${gain.toFixed(4)}`);
console.log(`  difference: ${snr.toFixed(1)} dB below the signal, largest ${(maxErr * 32768).toFixed(1)} LSB (16-bit)`);
// The Mac applies a positive song gain no higher than the mode's maximum, and both must make sound.
const maxGain = { 31: 6.0, 95: 2.2, 98: 1.1 }[profile];
const ok = n === macFrames && extra < chunk && macPow > 0 && gain > 0 && gain <= maxGain * 1.001 &&
  maxErr * 32768 <= 1;
if (extra >= chunk) console.log(`  the web render runs ${extra} frames past the Mac's`);
console.log(ok ? '  PASS' : '  FAIL');
console.log(`  rendered ${(n / rate).toFixed(1)} s of audio in ${secs.toFixed(2)} s (${(n / rate / secs).toFixed(0)}x real time)`);
process.exit(ok ? 0 : 1);
