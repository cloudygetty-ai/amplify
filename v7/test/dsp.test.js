import test from 'node:test';
import assert from 'node:assert/strict';
import { VoiceEngine, FFT, detectPitch, toNote, encodeWav, profileNoise, db2lin, lin2db } from '../js/dsp.js';
import { SourceClassifier } from '../js/classifier.js';

const SR = 48000;
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
const rms = (a, s = 0, e = a.length) => { let p = 0; for (let i = s; i < e; i++) p += a[i] ** 2; return Math.sqrt(p / (e - s)); };

function run(engine, x) {
  const out = new Float32Array(x.length);
  for (let i = 0; i + 128 <= x.length; i += 128) engine.process(x.subarray(i, i + 128), out.subarray(i, i + 128));
  return out;
}
// Pulse-like harmonic tone in syllables: 0.35 s on, 0.15 s off, with pitch drift.
function voice(sec, level, startSec = 0) {
  const x = new Float32Array(sec * SR); let ph = 0;
  for (let i = startSec * SR; i < x.length; i++) {
    const t = i / SR, syl = (t % 0.5) / 0.35;
    ph += (2 * Math.PI * (110 + 12 * Math.sin(2 * Math.PI * 0.7 * t))) / SR;
    if (syl > 1) continue;
    let s = 0; for (let h = 1; h < 24; h++) s += Math.sin(h * ph) / h;
    x[i] = s * Math.sin(Math.PI * syl) * level;
  }
  return x;
}
const noise = (sec, level) => Float32Array.from({ length: sec * SR }, () => rnd() * level);
const mix = (a, b) => a.map((v, i) => v + b[i]);
const flat = { denoise: false, gate: false, leveler: false, howlGuard: false, ceiling: 0 };

test('FFT round-trips', () => {
  const f = new FFT(1024), re = noise(1, 1).slice(0, 1024), im = new Float32Array(1024), want = re.slice();
  f.forward(re, im); f.inverse(re, im);
  for (let i = 0; i < 1024; i++) assert.ok(Math.abs(re[i] - want[i]) < 1e-4);
});

test('all stages off: output equals input, delayed by the reported latency', () => {
  // The Wiener floor is 1 with denoise off, so this checks overlap-add and latency.
  const e = new VoiceEngine(SR, flat), x = voice(2, 0.1), y = run(e, x), L = e.latency;
  let err = 0;
  for (let i = 20000; i < 80000; i++) err = Math.max(err, Math.abs(y[i] - x[i - L]));
  assert.ok(err < 1e-3, `max error ${err}`);
});

test('removes steady noise without lifting it', () => {
  const x = noise(6, 0.02), y = run(new VoiceEngine(SR), x);
  const drop = lin2db(rms(y, 4 * SR) / rms(x, 4 * SR));
  assert.ok(drop < -20, `noise changed by ${drop.toFixed(1)} dB`);
});

test('lifts a quiet voice and improves its contrast with the noise', () => {
  const n = noise(10, 0.002), v = voice(10, 0.004, 2);
  const e = new VoiceEngine(SR), x = mix(v, n), y = run(e, x), L = e.latency;
  const on = [], off = [];
  for (let t = 5; t < 9.5; t += 0.5) { on.push([t + 0.1, t + 0.25]); off.push([t + 0.42, t + 0.48]); }
  const lvl = (a, segs, d) => segs.reduce((s, [p, q]) => s + rms(a, (p * SR + d) | 0, (q * SR + d) | 0), 0) / segs.length;
  const lift = lin2db(lvl(y, on, L) / lvl(x, on, 0));
  const contrast = lin2db(lvl(y, on, L) / lvl(y, off, L)) - lin2db(lvl(x, on, 0) / lvl(x, off, 0));
  assert.ok(lift > 12, `lift ${lift.toFixed(1)} dB`);
  assert.ok(contrast > 6, `contrast gain ${contrast.toFixed(1)} dB`);
});

test('output never passes the ceiling, even on a clap at full ULTRA gain', () => {
  const x = mix(voice(5, 0.003, 2), noise(5, 0.001));
  for (let i = 4 * SR; i < 4 * SR + 400; i++) x[i] = rnd();
  const y = run(new VoiceEngine(SR, { maxLift: 42, boost: 20, ceiling: -12 }), x);
  assert.ok(Math.max(...[0, 1, 2, 3, 4].map((s) => y.slice(s * SR, (s + 1) * SR).reduce((m, v) => Math.max(m, Math.abs(v)), 0))) <= db2lin(-12) + 1e-6);
});

test('adapts when the room gets louder', () => {
  const x = noise(16, 0.005); for (let i = 5 * SR; i < x.length; i++) x[i] *= 6;
  const e = new VoiceEngine(SR), y = run(e, x);
  assert.equal(e.speaking, false);
  assert.ok(lin2db(rms(y, 14 * SR) / rms(x, 14 * SR)) < -15);
});

test('howl guard fires on a sustained tone and not on speech', () => {
  const tone = Float32Array.from({ length: 4 * SR }, (_, i) => (i > 2 * SR ? 0.4 * Math.sin((2 * Math.PI * 2500 * i) / SR) : rnd() * 0.001));
  const a = new VoiceEngine(SR); run(a, tone); assert.ok(a.howls > 0);
  const b = new VoiceEngine(SR); run(b, mix(voice(8, 0.05, 2), noise(8, 0.001))); assert.equal(b.howls, 0);
});

test('bad samples do not poison the engine', () => {
  const x = noise(2, 0.01); x[30000] = NaN; x[30001] = Infinity;
  assert.ok(run(new VoiceEngine(SR), x).every(Number.isFinite));
});

test('pitch is right across the low-voice range', () => {
  for (const hz of [75, 98, 110, 146.8, 220, 330]) {
    const b = Float32Array.from({ length: 2048 }, (_, i) => { let s = 0; for (let h = 1; h < 9; h++) s += Math.sin((2 * Math.PI * hz * h * i) / SR) / h; return s * 0.1; });
    const r = detectPitch(b, SR);
    assert.ok(r && Math.abs(r.hz - hz) / hz < 0.01, `${hz} → ${r?.hz}`);
  }
  assert.equal(detectPitch(noise(1, 0.1).slice(0, 2048), SR), null);
  assert.deepEqual(toNote(110), { name: 'A2', cents: 0 });
});

test('noise profile ignores digital silence and short clips', () => {
  assert.equal(profileNoise(new Float32Array(SR)), null);
  assert.ok(profileNoise(noise(2, 0.01)).every((v) => v > 0));
});

test('WAV header is valid', () => {
  const b = Buffer.from(encodeWav(new Float32Array([0, 1, -1]), SR));
  assert.equal(b.toString('ascii', 0, 4), 'RIFF'); assert.equal(b.readUInt32LE(24), SR);
  assert.equal(b.length, 50); assert.equal(b.readInt16LE(46), 32767);
});

test('classifier separates gappy speech from flat bassy music, and reports quiet', () => {
  const feed = (fn) => { const c = new SourceClassifier(); let r; for (let i = 0; i < 300; i++) r = c.push(fn(i)); return r.state; };
  assert.equal(feed((i) => ({ rmsDb: i % 14 < 8 ? -30 - (i % 5) : -62, floorDb: -62, pitchHz: i % 14 < 8 ? 110 + 20 * Math.sin(i / 7) : null, bassRatio: 0.05 })), 'VOICE');
  assert.equal(feed((i) => ({ rmsDb: -20 + (i % 3), floorDb: -62, pitchHz: null, bassRatio: 0.5 })), 'MEDIA');
  assert.equal(feed(() => ({ rmsDb: -62, floorDb: -62, pitchHz: null, bassRatio: 0.2 })), 'QUIET');
});
