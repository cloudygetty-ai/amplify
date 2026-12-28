import fs from 'node:fs';
import { gauss, voice, noiseSig } from './signals.mjs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(process.argv[2] || path.join(here, '..', 'index.html'), 'utf8');
const m = src.match(/function AMP_DSP_CORE\(\)\{[\s\S]*?\n\}\n?/);
if(!m) throw new Error('core not found');
const AMP_DSP_CORE = new Function(m[0] + '\nreturn AMP_DSP_CORE;')();
const { VoiceEngine, FFT } = AMP_DSP_CORE();
const SR = 48000;
let fails = 0;
const ok = (c, msg) => { console.log((c?'PASS':'FAIL')+'  '+msg); if(!c) fails++; };
const rms = (a, s=0, e=a.length) => { let t=0; for(let i=s;i<e;i++) t+=a[i]*a[i]; return Math.sqrt(t/Math.max(1,e-s)); };
const db = x => 20*Math.log10(Math.max(x,1e-12));
function runEngine(x, params, block=128){
  const e = new VoiceEngine(SR, params);
  const y = new Float32Array(x.length + e.latency);
  const xin = new Float32Array(x.length + e.latency); xin.set(x);
  for(let i=0;i<xin.length;i+=block){ const a = xin.subarray(i, Math.min(xin.length,i+block)); const o = new Float32Array(a.length); e.process(a,o); y.set(o,i); }
  return { y: y.subarray(e.latency), e };
}
// FFT check
{ const f = new FFT(16); const re=new Float64Array(16), im=new Float64Array(16); for(let i=0;i<16;i++) re[i]=Math.sin(i); const r0=Float64Array.from(re); f.run(re,im,-1); f.run(re,im,1); let err=0; for(let i=0;i<16;i++) err=Math.max(err,Math.abs(re[i]/16-r0[i])); ok(err<1e-12,'FFT round trip err='+err.toExponential(2)); }

// 1. transparency
{
  const n = SR*2, x = new Float32Array(n);
  for(let i=0;i<n;i++) x[i] = 0.3*Math.sin(2*Math.PI*440*i/SR) + 0.05*gauss();
  const { y } = runEngine(x, { denoise:false, gateMode:0, agc:false, compRatio:1, limiterCeilingDb:6 });
  let err=0; for(let i=SR/2;i<n-2048;i++) err=Math.max(err,Math.abs(y[i]-x[i]));
  ok(err < 1e-4, 'perfect reconstruction (all stages off) max err='+err.toExponential(2));
}

const n = SR*12;
const clean = voice(n, 0.05);           // ~ -26 dBFS
const nz = noiseSig(n, 0.025);          // ~ -32 dBFS → ~6 dB SNR (pink + fan hum)
const mix = new Float32Array(n); for(let i=0;i<n;i++) mix[i]=clean[i]+nz[i];

function segSnr(y, ref, from){ // SI-SDR: scale-invariant, so a level change isn't counted as noise
  let yc=0, cc=0; for(let i=from;i<y.length;i++){ yc+=y[i]*ref[i]; cc+=ref[i]*ref[i]; }
  const a=yc/cc; let num=0, den=0; for(let i=from;i<y.length;i++){ const s=a*ref[i]; num+=s*s; const d=y[i]-s; den+=d*d; } return 10*Math.log10(num/den);
}
// Noise-only windows: pauses (t%3 in [2.3,2.9))
function pauseRms(y){ let t=0,c=0; for(let i=SR*3;i<y.length;i++){ const tt=(i/SR)%3; if(tt>2.35&&tt<2.9){ t+=y[i]*y[i]; c++; } } return Math.sqrt(t/c); }
function speechRms(y){ let t=0,c=0; for(let i=SR*3;i<y.length;i++){ const tt=(i/SR)%3; if(tt>0.2&&tt<1.8){ t+=y[i]*y[i]; c++; } } return Math.sqrt(t/c); }

// 2. denoise only (no gate/agc/comp)
{
  const { y } = runEngine(mix, { denoise:true, strength:0.7, gateMode:0, agc:false, compRatio:1, limiterCeilingDb:6 });
  const inSnr = segSnr(mix, clean, SR*3), outSnr = segSnr(y, clean, SR*3);
  const nIn = pauseRms(mix), nOut = pauseRms(y), sIn = speechRms(mix), sOut = speechRms(y);
  console.log(`   denoise: SNR in ${inSnr.toFixed(1)} dB → out ${outSnr.toFixed(1)} dB; noise in pauses ${db(nIn).toFixed(1)} → ${db(nOut).toFixed(1)} dBFS; speech ${db(sIn).toFixed(1)} → ${db(sOut).toFixed(1)} dBFS`);
  ok(outSnr - inSnr > 5, 'denoise improves SNR by >5 dB ('+(outSnr-inSnr).toFixed(1)+' dB)');
  ok(db(nIn)-db(nOut) > 15, 'noise in pauses drops >15 dB ('+(db(nIn)-db(nOut)).toFixed(1)+' dB)');
  ok(db(sIn)-db(sOut) < 4, 'speech level kept within 4 dB ('+(db(sIn)-db(sOut)).toFixed(1)+' dB)');
}
// 3. HARD gate: silence between words
{
  const { y, e } = runEngine(mix, { denoise:true, strength:0.7, gateMode:2, agc:false, compRatio:1, limiterCeilingDb:6, holdMs:150 });
  const nOut = pauseRms(y), sOut = speechRms(y);
  console.log(`   hard gate: pauses ${db(nOut).toFixed(1)} dBFS, speech ${db(sOut).toFixed(1)} dBFS`);
  ok(db(nOut) < -75, 'HARD gate silences pauses (< -75 dBFS)');
  ok(db(sOut) > -32, 'HARD gate passes speech');
}
// 4. AGC lifts a quiet voice; pure noise is not lifted
{
  const q = voice(n, 0.004); const qn = noiseSig(n, 0.0006); const qm = new Float32Array(n); for(let i=0;i<n;i++) qm[i]=q[i]+qn[i];  // ~ -48 dBFS voice
  const { y, e } = runEngine(qm, { denoise:true, strength:0.7, gateMode:1, agc:true, agcTargetDb:-20, agcMaxGainDb:34, gateThresholdDb:-78 });
  const sIn = speechRms(qm), sOut = speechRms(y.subarray(0)), nOut = pauseRms(y);
  console.log(`   AGC: speech ${db(sIn).toFixed(1)} → ${db(sOut).toFixed(1)} dBFS, pauses ${db(nOut).toFixed(1)} dBFS, agc ${e.m.agcDb.toFixed(1)} dB`);
  ok(db(sOut) - db(sIn) > 18, 'AGC lifts quiet voice >18 dB');
  ok(db(sOut) - db(nOut) > 25, 'voice sits >25 dB above the gaps');
  let pk=0; for(const v of y) pk=Math.max(pk,Math.abs(v));
  ok(pk <= Math.pow(10,-1/20)+1e-6, 'limiter holds -1 dBFS ceiling (peak '+db(pk).toFixed(2)+' dBFS)');
}
// 5. Loud hot input with big makeup: limiter
{
  const x = voice(SR*4, 0.5);
  const { y } = runEngine(x, { denoise:false, gateMode:0, agc:false, outputGainDb:18, compRatio:1 });
  let pk=0; for(const v of y) pk=Math.max(pk,Math.abs(v));
  ok(pk <= Math.pow(10,-1/20)+1e-6, 'limiter holds ceiling with +18 dB overdrive (peak '+db(pk).toFixed(2)+')');
}
// 6. stationary-noise-only input (no speech): gate stays shut, nothing lifted
{
  const x = noiseSig(SR*6, 0.02);
  const { y } = runEngine(x, { gateMode:2, agc:true, agcMaxGainDb:40 });
  ok(db(rms(y, SR*2)) < -80, 'pure fan noise → silence in HARD mode ('+db(rms(y,SR*2)).toFixed(1)+' dBFS)');
}
// 7. sample rates + block sizes
for(const sr of [44100, 48000, 96000]){
  const e = new VoiceEngine(sr, {}); const a = new Float32Array(1024); for(let i=0;i<a.length;i++) a[i]=0.1*gauss(); const o = new Float32Array(1024);
  for(let k=0;k<50;k++) e.process(a,o);
  ok(o.every(Number.isFinite), `finite output at ${sr} Hz (N=${e.N})`);
}
// 8. real-time factor
{
  const e = new VoiceEngine(48000, {}); const blk = new Float32Array(128); const o = new Float32Array(128);
  for(let i=0;i<128;i++) blk[i]=0.05*gauss();
  const secs = 20, blocks = secs*48000/128, t0 = performance.now();
  for(let b=0;b<blocks;b++) e.process(blk,o);
  const ms = performance.now()-t0;
  console.log(`   speed: ${secs}s of audio in ${ms.toFixed(0)} ms → ${(secs*1000/ms).toFixed(0)}× real time (one core)`);
  ok(secs*1000/ms > 20, 'faster than 20× real time');
}
// 9. calibrate + params at runtime
{
  const e = new VoiceEngine(48000, {}); e.calibrate(0.5); e.setParams({ strength:0.2, gateMode:0, holdMs:400 });
  const a = new Float32Array(48000); for(let i=0;i<a.length;i++) a[i]=0.01*gauss(); const o = new Float32Array(a.length); e.process(a,o);
  ok(!e.m.calibrating && o.every(Number.isFinite), 'calibrate() completes and params update live');
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails?1:0);
