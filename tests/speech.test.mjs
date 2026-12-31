// Synthesized speech (CMU Flite, "slt" voice) in room noise. Guards the case this app exists for: quiet
// voices close to the noise floor. A test tone or buzz is too easy to detect and hides a gate that cuts words.
import fs from 'node:fs';
import { noiseSig } from './signals.mjs';
const src = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const { VoiceEngine } = new Function(src.match(/function AMP_DSP_CORE\(\)\{[\s\S]*?\n\}\n/)[0] + 'return AMP_DSP_CORE;')()();
const SR = 48000, LEAD = 2 * SR, db = p => 10 * Math.log10(p + 1e-20);

const wav = fs.readFileSync(new URL('./voice.wav', import.meta.url)), at = wav.indexOf('data') + 8;
const v16 = new Int16Array(wav.buffer.slice(wav.byteOffset + at, wav.byteOffset + at + ((wav.length - at) & ~1)));
const sp = Float32Array.from({ length: (v16.length - 1) * 3 }, (_, i) => { const j = (i / 3) | 0, f = (i % 3) / 3; return (v16[j] * (1 - f) + v16[j + 1] * f) / 32768; });

const FR = 960, n = LEAD + sp.length + SR, active = [];
const peak = sp.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
let e = 0;
for(let i = 0; i + FR <= sp.length; i += FR){ let q = 0; for(let j = i; j < i + FR; j++) q += sp[j] ** 2; if(Math.sqrt(q / FR) > peak * 0.08){ active.push(LEAD + i); e += q; } }
const scale = 10 ** (-45 / 20) / Math.sqrt(e / (active.length * FR));   // a quiet voice: -45 dBFS

let fails = 0;
// The 0 dB row is a regression floor, not a goal: with voice and noise equally loud, about half the speech is caught.
for(const [snr, minHeard, minLift] of [[15, 0.97, 15], [10, 0.95, 15], [5, 0.9, 14], [0, 0.4, 8]]){
  const nz = noiseSig(n, 10 ** ((-45 - snr) / 20)), x = nz.map((v, i) => v + (sp[i - LEAD] || 0) * scale);
  const eng = new VoiceEngine(SR, {}), y = new Float32Array(n), L = eng.latency, open = new Uint8Array(n / 128 | 0);
  for(let i = 0; i + 128 <= n; i += 128){ eng.process(x.subarray(i, i + 128), y.subarray(i, i + 128)); open[i / 128] = eng.gateOpen; }
  const pow = (a, from, to) => { let q = 0; for(let i = from; i < to; i++) q += a[i] ** 2; return q / (to - from); };
  const heard = active.filter(i => open[(i + L + FR / 2) / 128 | 0]).length / active.length;
  const mean = (a, d) => active.reduce((s, i) => s + pow(a, i + d, i + d + FR), 0) / active.length;
  const lift = db(mean(y, L)) - db(mean(x, 0)), cut = db(pow(x, 1.2 * SR, LEAD - 4800)) - db(pow(y, 1.2 * SR, LEAD - 4800));
  const pass = heard >= minHeard && lift >= minLift && cut >= 15;
  if(!pass) fails++;
  console.log(`${pass ? 'PASS' : 'FAIL'}  voice ${snr} dB over noise: gate open for ${(heard * 100).toFixed(0)}% of speech, voice +${lift.toFixed(0)} dB, room -${cut.toFixed(0)} dB`);
}
process.exit(fails ? 1 : 0);
